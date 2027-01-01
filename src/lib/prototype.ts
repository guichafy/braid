import { answersDrag, supportsEasing, supportsTransition, usesSmartAnimate } from "../prototype/motion.ts";
import { applyLocalState, boundVariants, executeActions, followsVariables, hasStateActions, reachableActions, stateWarnings, swapsBound, unmatchedVariants, withMode, withValue, type Gestures, type LocalState } from "./prototypeState.ts";
import { displacement, layerTrail, materialize, screenDisplacement, successor, swapHost, type Components, type Variants } from "./interactive.ts";
import type { FigNode, ParsedFigDocument, PrototypeLink } from "../types";

type Pages = Pick<ParsedFigDocument, "pages">;

export const NAVIGATE = "NAVIGATE";
export const BACK = "BACK";
export const SWAP = "SWAP_STATE";
export const OVERLAY = "OVERLAY";
export const SWAP_OVERLAY = "SWAP";
export const CLOSE = "CLOSE";
export const SCROLL_TO = "SCROLL_TO";
/** The player only shows the address. Opening it is up to the person. */
const OPEN_URL = "URL";
export const SCREEN_ACTIONS = [NAVIGATE, OVERLAY, SWAP_OVERLAY];
const NAVIGATIONS = [...SCREEN_ACTIONS, BACK, CLOSE, SCROLL_TO];
/** Triggers that end with the gesture. Figma goes back when the pointer leaves or is released. */
export const TEMPORARY = ["ON_HOVER", "ON_PRESS"];
const KEY_DOWN = "ON_KEY_DOWN";
const TRIGGERS = [...TEMPORARY, KEY_DOWN, "ON_CLICK", "MOUSE_ENTER", "MOUSE_LEAVE", "MOUSE_DOWN", "MOUSE_UP", "DRAG", "AFTER_TIMEOUT"];
/** Figma waits 800 ms by default. The minimum keeps variants without a wait from freezing the app. */
export const DEFAULT_WAIT = 800;
const MINIMUM_WAIT = 50;
/** `setTimeout` ends at once above this. */
const MAXIMUM_WAIT = 2 ** 31 - 1;

export function newLink(destinationId: string | null): PrototypeLink {
  return {
    id: "", trigger: "ON_CLICK", action: NAVIGATE, destinationId,
    transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC",
  };
}

export function framesIn(parent: FigNode, visibleOnly = false): FigNode[] {
  return parent.children.flatMap((node) => {
    if (visibleOnly && !node.visible) return [];
    if (node.nodeType === "SECTION") return framesIn(node, visibleOnly);
    return ["FRAME", "SYMBOL", "INSTANCE"].includes(node.nodeType) ? [node] : [];
  });
}

/** Top-level frames, including the ones organized in sections. Mirrors `prototype::screens`. */
export function screensOf(doc: Pages): FigNode[] {
  return doc.pages.flatMap((page) => framesIn(page));
}

function contains(node: FigNode, id: string): boolean {
  return node.id === id || node.children.some((child) => contains(child, id));
}

export function screenOf(doc: Pages, nodeId: string): FigNode | null {
  return screensOf(doc).find((screen) => contains(screen, nodeId)) ?? null;
}

/** Figma only connects screens of the same page. */
export function targetsOf(doc: Pages, screenId: string): FigNode[] {
  for (const page of doc.pages) {
    const screens = framesIn(page);
    if (screens.some((item) => item.id === screenId)) return screens.filter((item) => item.id !== screenId);
  }
  return [];
}

/** Rust refuses the layers that an instance only takes from its component (`is_instance_layer`). */
export function scrollTargets(screen: FigNode): FigNode[] {
  return screen.children.flatMap((layer) => (layer.id.startsWith("20000000:") ? [] : [layer, ...scrollTargets(layer)]));
}

export interface Flow {
  screenId: string;
  name: string;
  description?: string;
}

export function flowsOf(doc: Pages): Flow[] {
  return doc.pages.flatMap((page) =>
    framesIn(page)
      .filter((screen) => screen.flowStart)
      .sort((a, b) => {
        const [x, y] = [a.flowStart!.position ?? "", b.flowStart!.position ?? ""];
        return x < y ? -1 : x > y ? 1 : 0;
      })
      .map((screen) => ({ screenId: screen.id, name: screen.flowStart!.name || screen.name, description: screen.flowStart!.description }))
  );
}

/** The flows of the file. Older files have none and keep one starting screen in each page. */
export function startsOf(doc: Pages): Flow[] {
  const flows = flowsOf(doc);
  if (flows.length) return flows;
  return doc.pages.flatMap((page) => framesIn(page)
    .filter((screen) => screen.id === page.presentation?.startScreenId)
    .map((screen) => ({ screenId: screen.id, name: screen.name })));
}

/** The start of the selected screen, then the first start, then the selected screen itself. */
export function startingScreen(doc: Pages, selectedId: string | null): string | null {
  const selected = selectedId ? screenOf(doc, selectedId) : null;
  const starts = startsOf(doc);
  if (selected && starts.some((item) => item.screenId === selected.id)) return selected.id;
  return starts[0]?.screenId ?? selected?.id ?? screensOf(doc)[0]?.id ?? null;
}

/** Links the editor can change and the player can run. A list can also have other Figma actions, which are only preserved. */
export function isEditable(link: PrototypeLink): boolean {
  if (link.trigger === KEY_DOWN) return false;
  if (link.action === SWAP) return TRIGGERS.includes(link.trigger);
  return (NAVIGATIONS.includes(link.action) || hasStateActions(link)) && TRIGGERS.includes(link.trigger) && !TEMPORARY.includes(link.trigger);
}

/** Triggers offered for a link. Figma only starts an interval in a screen or in a variant. */
export function triggersFor(action: string, node: FigNode, isScreen: boolean): string[] {
  return [
    "ON_CLICK", ...(action === SWAP ? TEMPORARY : []), "DRAG",
    ...(isScreen || node.nodeType === "SYMBOL" ? ["AFTER_TIMEOUT"] : []),
  ];
}

interface LinkOptions {
  overlayRelativePosition?: { x: number; y: number };
  extraScrollOffset?: { x: number; y: number };
  transitionPreserveScroll?: boolean;
  transitionResetScrollPosition?: boolean;
}

/** As in the links made in Figma since May 2023, each screen keeps its scroll and shares it, and its variants, with what matches it. */
export function keepsState({ source }: PrototypeLink): boolean {
  // The editor gives this version to a link without data of the file.
  return !source || Number((source as { stateManagementVersion?: number }).stateManagementVersion) >= 1;
}

/** Screens match with the same name, or with the same start of it before a slash. */
export const groupOf = (name: string) => name.split("/")[0].trim();

const namesakes = (parent: FigNode, name: string) => parent.children.filter((child) => child.name === name);

/** Layers of two screens match with the same names from the screen down. The ones with the same name match in order. */
export function matchKey(screen: FigNode, layerId: string): string {
  const trail = layerTrail(screen, layerId);
  return JSON.stringify(trail.slice(1).map((node, i) => [node.name, namesakes(trail[i], node.name).indexOf(node)]));
}

const matchOf = (screen: FigNode, key: string) => (JSON.parse(key) as [string, number][])
  .reduce<FigNode | undefined>((node, [name, index]) => node && namesakes(node, name)[index], screen);

/** Options that a link only has in its Kiwi action. */
export function optionsOf({ source }: PrototypeLink): LinkOptions {
  return (source as { actions?: LinkOptions[] } | null | undefined)?.actions?.[0] ?? {};
}

/** Every other field stays. A flag that is off is only written over a saved one, because older files have no place for all of them. */
export function withOptions(link: PrototypeLink, change: LinkOptions): Pick<PrototypeLink, "source"> {
  const options = optionsOf(link);
  const fields = Object.entries(change).filter(([key, value]) => value !== false || key in options);
  return { source: { ...(link.source as object), actions: [{ ...options, ...Object.fromEntries(fields) }] } };
}

/** The layer of each link that opens a screen as an overlay, in any branch. All of them share the settings of the screen. */
export function overlayOpeners(doc: Pages, screenId: string): FigNode[] {
  const opens = ({ action, destinationId }: PrototypeLink) => (action === OVERLAY || action === SWAP_OVERLAY) && destinationId === screenId;
  return screensOf(doc).flatMap(linkedLayers)
    .flatMap((layer) => layer.interactions!.filter((link) => reachableActions(link).some(opens)).map(() => layer));
}

export function linkedLayers(node: FigNode): FigNode[] {
  return [...(node.interactions?.length ? [node] : []), ...node.children.flatMap(linkedLayers)];
}

export function hasPrototype(doc: Pages): boolean {
  return startsOf(doc).length > 0 || doc.pages.some((page) => linkedLayers(page).length > 0);
}

const FIGMA_ACTIONS: Record<string, string> = {
  NAVIGATE: "Ir para uma tela",
  BACK: "Voltar",
  OVERLAY: "Abrir overlay",
  SWAP: "Trocar overlay",
  SWAP_STATE: "Trocar variante",
  SCROLL_TO: "Rolar até",
  CLOSE: "Fechar overlay",
  URL: "Abrir link",
  SET_VARIABLE: "Definir variável",
  SET_VARIABLE_MODE: "Trocar modo",
  CONDITIONAL: "Condição",
  MULTIPLE: "Várias ações",
};

export function actionName(action: string): string {
  return Object.hasOwn(FIGMA_ACTIONS, action) ? FIGMA_ACTIONS[action] : "Outra ação";
}

function resolveAction(screen: FigNode, layerId: string, link: PrototypeLink, doc: Components): Action | string {
  const { action, destinationId } = link;
  let hostId = null;
  if (SCREEN_ACTIONS.includes(action)) {
    const self = action === NAVIGATE && destinationId === screen.id;
    if (!self && !targetsOf(doc, screen.id).some((item) => item.id === destinationId))
      return "A tela de destino não foi encontrada nesta página.";
  } else if (action === SCROLL_TO) {
    if (!destinationId || destinationId === screen.id || !contains(screen, destinationId))
      return `A camada de destino não foi encontrada na tela “${screen.name}”.`;
  } else if (action === SWAP) {
    hostId = swapHost(screen, layerId, destinationId ?? "", doc);
    if (!hostId) return "A variante de destino não está neste componente.";
  } else if (action !== BACK && action !== CLOSE && action !== OPEN_URL && !hasStateActions(link)) {
    return `A ação “${actionName(action)}” ainda não é reproduzida aqui.`;
  }
  return { layerId, link, hostId };
}

/** The file is not trusted, so only a plain web address is accepted. */
export function addressOf({ source }: PrototypeLink): string | null {
  const text = (source as { actions?: { connectionURL?: unknown }[] } | null)?.actions?.[0]?.connectionURL;
  if (typeof text !== "string" || !/^\s*https?:\/\//i.test(text)) return null;
  try {
    const { href, username, password } = new URL(text);
    return username || password ? null : href;
  } catch {
    return null;
  }
}

/** Figma stores `KeyboardEvent.keyCode` values, with the modifiers in the same list. */
const MODIFIERS = { 16: "shiftKey", 17: "ctrlKey", 18: "altKey", 91: "metaKey" } as const;
const ESCAPE = 27;
export type KeyPress = Record<typeof MODIFIERS[keyof typeof MODIFIERS], boolean> & { keyCode: number };

const KEY_NAMES: Record<number, string> = {
  8: "Backspace", 9: "Tab", 13: "Enter", 16: "Shift", 17: "Ctrl", 18: "Alt", [ESCAPE]: "Esc", 32: "Espaço", 33: "Page Up", 34: "Page Down",
  35: "End", 36: "Home", 37: "←", 38: "↑", 39: "→", 40: "↓", 46: "Delete", 91: "⌘",
};

/** Other codes, such as punctuation, depend on the keyboard layout and stay as numbers. */
export function keyName({ keyCodes = [] }: PrototypeLink): string {
  const name = (code: number) => KEY_NAMES[code]
    ?? (code >= 112 && code <= 123 ? `F${code - 111}` : /[0-9A-Z]/.test(String.fromCharCode(code)) ? String.fromCharCode(code) : `código ${code}`);
  const first = [17, 18, 16, 91].filter((code) => keyCodes.includes(code));
  return [...first, ...keyCodes.filter((code) => !first.includes(code))].map(name).join(" + ");
}

function keyWarning({ trigger, keyCodes = [] }: PrototypeLink): string {
  if (trigger !== KEY_DOWN) return "";
  if (keyCodes.includes(ESCAPE)) return "A tecla Esc fica reservada à reprodução e não aciona ligações.";
  // Besides the modifiers, one event brings a single key. Game controllers bring none.
  return keyCodes.length && keyCodes.filter((code) => !(code in MODIFIERS)).length <= 1
    ? "" : "A tecla desta ligação não é reconhecida durante a reprodução.";
}

function answersTo(link: PrototypeLink, key: KeyPress): boolean {
  if (link.trigger !== KEY_DOWN || keyWarning(link)) return false;
  const pressed = new Set([key.keyCode, ...Object.entries(MODIFIERS).flatMap(([code, flag]) => (key[flag] ? [Number(code)] : []))]);
  return pressed.size === new Set(link.keyCodes).size && link.keyCodes!.every((code) => pressed.has(code));
}

/**
 * The player gives its `playback`, because the screens and overlays already open decide where a sequence leads.
 * `frames` keeps the screens found by the other links of the same analysis.
 */
export function linkWarning(screen: FigNode, layer: FigNode, link: PrototypeLink, doc: Components, playback = start(screen.id),
  frames = new Map<string, FigNode | null>()): string {
  if (!TRIGGERS.includes(link.trigger) || (TEMPORARY.includes(link.trigger) && link.action !== SWAP))
    return "Este gatilho não funciona com a ação durante a reprodução.";
  const unknownKey = keyWarning(link);
  if (unknownKey) return unknownKey;
  const inspect = (item: PrototypeLink, state?: Playback) => {
    const key = state && JSON.stringify([state.overlays.at(-1)?.screenId ?? state.current, state.variants]);
    if (key && !frames.has(key)) frames.set(key, shownScreen(doc, state));
    const resolved = resolveAction((key && frames.get(key)) || screen, layer.id, item, doc);
    if (typeof resolved === "string") return resolved;
    const { action, transition, durationMs } = item;
    if (action === OPEN_URL) return addressOf(item) ? "" : "O endereço deste link não pode ser aberto. Use http ou https, sem usuário e senha.";
    if (action === BACK || action === SCROLL_TO) return "";
    if (transition === "INSTANT_TRANSITION" || durationMs <= 0) return "";
    if (!supportsTransition(item)) return "Esta transição usa Dissolver.";
    return supportsEasing(item) ? "" : "Esta curva usa Desacelerar.";
  };
  return hasStateActions(link) ? stateWarnings(doc, link, playback, (state, next) => follow(state, next, doc), inspect) : inspect(link);
}

export function prototypeWarnings(screen: FigNode, doc: Components, playback?: Playback): string[] {
  const frames = new Map<string, FigNode | null>();
  return visibleLayers(screen).flatMap((layer) => (layer.interactions ?? []).flatMap((link, index) => {
    const warning = linkWarning(screen, layer, link, doc, playback, frames);
    return warning ? [`${layer.name} · Ligação ${index + 1}. ${warning}`] : [];
  }));
}

export interface Hotspot {
  label: string;
  link: PrototypeLink;
}

/** A link that can run now, and the instance it changes when it swaps a variant. */
interface Action {
  layerId: string;
  link: PrototypeLink;
  hostId: string | null;
}

function actionsAt(screen: FigNode, node: FigNode, trigger: string, doc: Components): Action[] {
  return (node.interactions ?? []).filter((link) => link.trigger === trigger && !keyWarning(link)).flatMap((link): Action[] => {
    if (TEMPORARY.includes(trigger) && link.action !== SWAP) return [];
    const action = resolveAction(screen, node.id, link, doc);
    return typeof action === "string" ? [] : [action];
  });
}

export function visibleLayers(node: FigNode): FigNode[] {
  return node.visible ? [node, ...node.children.flatMap(visibleLayers)] : [];
}

export function hotspotsOf(screen: FigNode, screens: FigNode[], doc: Components = { pages: [{ ...screen, children: screens }] }): Map<string, Hotspot> {
  const spots = new Map<string, Hotspot>();
  for (const node of visibleLayers(screen)) {
    const action = node.interactions?.length && actionsAt(screen, node, "ON_CLICK", doc)[0];
    if (!action) continue;
    const { link } = action;
    let target = actionName(link.action);
    if (hasStateActions(link)) target = "Executar ação do protótipo";
    else if (link.action === SWAP) target = `Trocar para ${nameOf(doc, link.destinationId!)}`;
    else if (link.action === SCROLL_TO) target += ` ${layerTrail(screen, link.destinationId!).at(-1)!.name}`;
    else if (SCREEN_ACTIONS.includes(link.action)) {
      const name = screens.find((item) => item.id === link.destinationId)?.name ?? nameOf(doc, link.destinationId!);
      target = link.action === NAVIGATE ? `Ir para ${name}` : `${target} ${name}`;
    }
    spots.set(node.id, { link, label: `${node.name}. ${target}` });
  }
  return spots;
}

function nameOf(doc: Components, id: string): string {
  const roots = [...doc.pages, ...(doc.internalSets ?? [])];
  return roots.reduce((name, root) => name || (layerTrail(root, id).at(-1)?.name ?? ""), "");
}

/** Whether the player runs this link. It can run and still have a warning about its transition. */
export function linkPlays(screen: FigNode, layer: FigNode, link: PrototypeLink, doc: Components): boolean {
  return TRIGGERS.includes(link.trigger) && (link.action !== OPEN_URL || !!addressOf(link))
    && actionsAt(screen, { ...layer, interactions: [link] }, link.trigger, doc).length > 0;
}

/** Whether the player can run any link of the screen. */
export function canPlay(screen: FigNode, doc: Components): boolean {
  return visibleLayers(screen).some((node) =>
    !!node.interactions?.length && TRIGGERS.some((trigger) => actionsAt(screen, node, trigger, doc).length > 0));
}

export interface Motion {
  from: string;
  link: PrototypeLink;
  reverse: boolean;
  /** The link that came back, when there was one. As in Figma, it has its own rule for what each screen keeps. */
  by?: PrototypeLink;
}

/** A variant shown while the pointer is over a layer or pressing it. */
interface Held {
  layerId: string;
  link: PrototypeLink;
  hostId: string;
  from: string | undefined;
  /** The variant on screen before the gesture, also when it is not in `variants`. */
  below: string;
  /** Empty when the gesture has nothing to undo anymore: a variable wrote over what had replaced it or under it, or a swap that stays chose its variant. */
  to: string;
  /** The gesture changed what a variable chooses, so its variant stays until it ends. The others follow the variable. */
  chose: boolean;
  /** Only while `releaseHeld` runs, because each release replaces the other entries of the list. */
  ends?: boolean;
}

/** An action that ran, or the reason why it was cancelled. */
export interface PlaybackEntry {
  layer: string;
  action: string;
  reason?: string;
}

interface OpenOverlay {
  screenId: string;
  link: PrototypeLink;
  layerId: string;
  /** The overlay that was there before the swaps. As in Figma, its place, background and outside click stay. */
  opened?: OpenOverlay;
}

/** Playback lives only in memory. Reproducing a prototype never edits the document. */
export interface Playback {
  local?: LocalState;
  /** Hears about each action. It is not part of the result, because a cancelled action has to leave the playback as it was. */
  record?: (entry: PlaybackEntry) => void;
  current: string;
  history: { screenId: string; link: PrototypeLink }[];
  overlays: OpenOverlay[];
  overlayStep: number;
  overlayExit?: PrototypeLink;
  scrollTo?: { layerId: string; link: PrototypeLink };
  /** Last "open link" action, until the person dismisses it or changes screens. */
  url?: PrototypeLink;
  motion: Motion | null;
  /** Changes on every navigation, even when a screen links to itself. */
  step: number;
  variants: Variants;
  /** Instances in `variants` whose bound property was last chosen by a swap that stays, and not by their variables. */
  chosen: string[];
  /** The frames that share variants, from the one that was open first to the last one. */
  seen: string[];
  held: Held[];
  /** The variants on screen before the last swap, which fade out over the new ones. */
  fade: { variants: Variants; link: PrototypeLink; hostId: string } | null;
  /** Changes on every swap. */
  swaps: number;
}

export function start(screenId: string): Playback {
  return { current: screenId, history: [], overlays: [], overlayStep: 0, motion: null, step: 0, variants: {}, chosen: [], seen: [], held: [], fade: null, swaps: 0 };
}

/** Another screen comes in. The variants held by the pointer go back before the screen leaves, and take the ones inside them. */
function leave(state: Playback, doc: Components): Playback {
  const { variants } = beneath(state);
  const before = state.held.length ? shownScreen(doc, state) : null;
  const gone = before && goneFrom(before, shownFrame(doc, { ...state, variants }, before.id)!);
  return { ...state, variants: gone ? without(variants, gone) : variants, held: [], fade: null, scrollTo: undefined, overlayExit: undefined };
}

/** The layers of a screen that are not in it anymore. */
function goneFrom(before: FigNode, after: FigNode): Set<string> {
  const left = new Set(layerIds(after));
  return new Set(layerIds(before).filter((id) => !left.has(id)));
}

const without = (variants: Variants, gone: Set<string>): Record<string, string> =>
  Object.fromEntries(Object.entries(variants).filter(([id]) => !gone.has(id)));

function restore(variants: Record<string, string>, held: Held) {
  if (held.from === undefined) delete variants[held.hostId];
  else variants[held.hostId] = held.from;
}

export function back(state: Playback, doc: Components, by?: PrototypeLink): Playback {
  const top = state.overlays.at(-1);
  // As in Figma, a link that goes back leaves the screen below the overlay as well.
  if (top && by?.action !== BACK) {
    const below = state.overlays.at(-2)?.screenId ?? state.current;
    return { ...shareVariants(leave(state, doc), doc, below, by ?? top.link), overlays: state.overlays.slice(0, -1) };
  }
  const previous = state.history.at(-1);
  if (!previous) return state;
  return {
    ...shareVariants(leave(state, doc), doc, previous.screenId, by ?? previous.link),
    current: previous.screenId,
    overlays: [],
    history: state.history.slice(0, -1),
    motion: { from: state.current, link: previous.link, reverse: true, by },
    step: state.step + 1,
  };
}

/**
 * The variants that the person left in a frame also count for the instances that match them in the next one, even with other
 * frames in between. The last frame has the last word, and the next one already has what came before it was open.
 */
function shareVariants(state: Playback, doc: Components, nextId: string, link: PrototypeLink): Playback {
  if (!keepsState(link)) return { ...state, seen: [] };
  // Only the highest frame can have changed since the last time.
  const below = [state.current, ...state.overlays.map((item) => item.screenId)];
  const top = below.pop()!;
  const seen = [...new Set([...state.seen, ...below])].filter((id) => id !== top).concat(top);
  return { ...seen.slice(seen.indexOf(nextId) + 1).reduce((playback, id) => shareFrom(playback, doc, id, nextId), state), seen };
}

function shareFrom(state: Playback, doc: Components, fromId: string, nextId: string): Playback {
  const from = Object.keys(state.variants).length ? shownFrame(doc, state, fromId) : null;
  if (!from) return state;
  const variants = { ...state.variants };
  const chosen = new Set(state.chosen);
  // What a variable chose stays with the instance that follows it.
  let pending = layersOf(from).slice(1).filter((node) => Object.hasOwn(variants, node.id) && (chosen.has(node.id) || !followsVariables(node)));
  while (pending.length) {
    const next = shownFrame(doc, { ...state, variants }, nextId);
    if (!next) break;
    // The instances inside another one only exist in the next screen after it has its variant.
    const inside = new Set(pending.flatMap((node) => layerIds(node).slice(1)));
    for (const { id } of pending.filter((node) => !inside.has(node.id))) {
      const match = matchOf(next, matchKey(from, id));
      const variant = state.variants[id];
      if (!match || match.id === id || swapHost(next, match.id, variant, doc) !== match.id) continue;
      variants[match.id] = variant;
      chosen.delete(match.id);
      if (state.chosen.includes(id) || swapsBound(doc, match, match.instanceRef!.symbolId!, variant)) chosen.add(match.id);
    }
    pending = pending.filter((node) => inside.has(node.id));
  }
  return { ...state, variants, chosen: [...chosen] };
}

/** Free navigation. No link leads to the screen, so there is no transition and nothing to go back to. */
export function stepTo(state: Playback, screenId: string, doc: Components): Playback {
  return { ...leave(state, doc), current: screenId, overlays: [], seen: [], motion: null, step: state.step + 1 };
}

export function follow(state: Playback, link: PrototypeLink, doc: Components, layerId = state.overlays.at(-1)?.screenId ?? state.current): Playback {
  if (link.action === BACK) return back(state, doc, link);
  if (link.action === CLOSE) return state.overlays.length ? { ...back(state, doc, link), overlayExit: link } : state;
  if (link.action === OPEN_URL) return { ...state, url: link };
  if (!link.destinationId) return state;
  if (link.action === SCROLL_TO) return { ...state, scrollTo: { layerId: link.destinationId, link } };
  if (!SCREEN_ACTIONS.includes(link.action)) return state;
  if (link.action === OVERLAY || (link.action === SWAP_OVERLAY && state.overlays.length)) {
    const stack = link.action === OVERLAY ? state.overlays : state.overlays.slice(0, -1);
    // A timeout cycle must not grow an unlimited stack of the same screens.
    if (link.destinationId === state.current || stack.some((item) => item.screenId === link.destinationId)) return state;
    const entry: OpenOverlay = { screenId: link.destinationId, link, layerId };
    const replaced = link.action === SWAP_OVERLAY && state.overlays.at(-1);
    if (replaced) entry.opened = replaced.opened ?? replaced;
    return { ...shareVariants(leave(state, doc), doc, link.destinationId, link), overlayStep: state.overlayStep + 1, overlays: [...stack, entry] };
  }
  return {
    ...shareVariants(leave(state, doc), doc, link.destinationId, link),
    current: link.destinationId,
    overlays: [],
    history: [...state.history, { screenId: state.current, link }],
    motion: { from: state.current, link, reverse: false },
    step: state.step + 1,
  };
}

/** A link can ask the instances of the screen it opens to go back to the variants of the document. */
function resetVariants(doc: Components, before: Playback, after: Playback, link: PrototypeLink): Playback {
  const source = link.source as { actions?: { transitionResetInteractiveComponents?: boolean }[] } | null | undefined;
  // Closing an overlay opens no screen.
  const opened = after.step !== before.step || after.overlayStep !== before.overlayStep;
  if (!opened || source?.actions?.[0]?.transitionResetInteractiveComponents !== true) return after;
  const screen = screensOf(doc).find((item) => item.id === (after.overlays.at(-1)?.screenId ?? after.current));
  const saved = new Map(screen ? layersOf(screen).map((node) => [node.id, node]) : []);
  const variants: Record<string, string> = {};
  for (const [id, variant] of Object.entries(after.variants)) {
    // The layers of a swapped variant are `<instance>/<layer>`.
    if (!saved.has(id.split("/")[0])) variants[id] = variant;
    const layer = saved.get(id);
    // As in Figma, the original also goes along to the next screens, unless the person only came back.
    if (layer?.instanceRef?.symbolId && !followsVariables(layer) && link.action !== BACK) variants[id] = layer.instanceRef.symbolId;
  }
  return { ...after, variants, chosen: after.chosen.filter((id) => !saved.has(id)), seen: link.action === BACK ? [] : after.seen };
}

/** A frame in the stack with the variants and local bindings chosen so far. */
export function shownFrame(doc: Components, state: Playback, screenId: string): FigNode | null {
  const screen = screensOf(doc).find((item) => item.id === screenId);
  return screen ? applyLocalState(materialize(screen, doc, state.variants), doc, state.local, state.variants) : null;
}

export function shownScreen(doc: Components, state: Playback): FigNode | null {
  return shownFrame(doc, state, state.overlays.at(-1)?.screenId ?? state.current);
}

function show(state: Playback, doc: Components, before: FigNode, variants: Record<string, string>, held: Held[], hostId: string, link: PrototypeLink): Playback {
  const after = shownFrame(doc, { ...state, variants }, before.id)!;
  // The layers inside the replaced variant are gone, and with them the variants of its instances.
  const gone = goneFrom(before, after);
  // The editor may have deleted or detached the instance while its variant was on screen.
  const variant = layerTrail(after, hostId).at(-1)?.instanceRef?.symbolId;
  // The swap may replace the very layer under the pointer. The gesture then belongs to the one in its place.
  const inPlace = (item: Held): Held => (gone.has(item.layerId)
    ? { ...item, layerId: (variant && successor(before, after, hostId, item.layerId, variant, doc)) || item.hostId } : item);
  return {
    ...state,
    variants: without(variants, gone),
    held: held.filter((item) => !gone.has(item.hostId)).map(inPlace),
    fade: { variants: state.variants, link, hostId }, swaps: state.swaps + 1,
  };
}

/** The variants under the gestures that are on screen, and what these gestures chose. */
function beneath(state: Playback) {
  const variants = { ...state.variants };
  const gestures: Gestures = new Map();
  const active = new Set<Held>();
  for (const item of [...state.held].reverse()) {
    if (variants[item.hostId] !== item.to) continue;
    restore(variants, item);
    gestures.set(item.hostId, { below: item.below, chose: item.chose || !!gestures.get(item.hostId)?.chose });
    active.add(item);
  }
  // A swap is over when its variant leaves, and the variables can write in the same instance later.
  const swapped = new Set(state.chosen.filter((id) => Object.hasOwn(variants, id)));
  return { variants, gestures, active, swapped };
}

/** The variant that the document has in an instance of `shown`, inside the variants that are around it now. */
function savedVariant(screen: FigNode, shown: FigNode, doc: Components, hostId: string): string | undefined {
  const around = layerTrail(shown, hostId).slice(0, -1).flatMap(({ id, instanceRef }) => (instanceRef?.symbolId ? [[id, instanceRef.symbolId]] : []));
  return layerTrail(materialize(screen, doc, Object.fromEntries(around)), hostId).at(-1)?.instanceRef?.symbolId ?? undefined;
}

/**
 * The variables write in `variants` as a swap does, below the gestures that are still held, so the last one to write wins.
 * When the person restores them, the variants that they wrote go away instead.
 * The layers that leave with a variant take their variants and their gestures with them.
 */
function withLocal(state: Playback, doc: Components, local: LocalState, restoring = false): Playback {
  const { variants, gestures, active, swapped } = beneath(state);
  // A screen that is not open only matters when it has a variant to update.
  const open = [state.current, ...state.overlays.map((item) => item.screenId)];
  const changed = new Set(Object.keys(variants).map((id) => id.split("/")[0]));
  const screens = screensOf(doc).filter((screen) => open.includes(screen.id) || (changed.size && layerIds(screen).some((id) => changed.has(id))));
  const frames = (playback: Playback) => screens.map((screen) => shownFrame(doc, playback, screen.id)!);
  const before = frames(state);
  const bound = new Map(before.flatMap((frame, i) => boundVariants(frame, doc, state.local, local, gestures, restoring
    ? (hostId) => (swapped.has(hostId) ? undefined : savedVariant(screens[i], frame, doc, hostId)) : undefined)).map((item) => [item.hostId, item]));
  for (const { hostId, next, saved } of bound.values()) {
    if (next && next === saved) delete variants[hostId];
    else if (next) variants[hostId] = next;
  }
  const chosen = new Set<string>();
  const values = Object.keys({ ...local.values, ...local.modes }).length ? local : undefined;
  const kept = [...swapped].filter((id) => !bound.get(id)?.next || !bound.get(id)!.found);
  const followed = new Set<string>();
  const held = state.held.map((item) => {
    const change = bound.get(item.hostId);
    if (!active.has(item)) return change?.next ? { ...item, to: "" } : item;
    const from = variants[item.hostId];
    // A gesture also keeps what the ones below it chose.
    if (item.chose) chosen.add(item.hostId);
    const to = variants[item.hostId] = (!chosen.has(item.hostId) && change?.follow(item.to)) || item.to;
    if (to !== item.to) followed.add(`${item.hostId} ${to}`);
    return { ...item, from, below: from ?? change?.next ?? item.below, to };
  });
  // A replaced gesture would look active again when one that is active follows its variable to the same variant.
  const next: Playback = { ...state, local: values, variants, chosen: kept, held: held.map((item, i) =>
    (!active.has(state.held[i]) && followed.has(`${item.hostId} ${item.to}`) ? { ...item, to: "" } : item)) };
  const left = new Set(frames(next).flatMap(layerIds));
  const gone = new Set(before.flatMap(layerIds).filter((id) => !left.has(id)));
  if (!gone.size) return next;
  return {
    ...next,
    variants: without(variants, gone),
    held: next.held.filter((item) => !gone.has(item.hostId))
      .map((item) => (gone.has(item.layerId) ? { ...item, layerId: item.hostId } : item)),
    // There is no transition, but the player still has to move the focus out of a layer that is gone.
    fade: null, swaps: state.swaps + 1,
  };
}

function layersOf(node: FigNode): FigNode[] {
  return [node, ...node.children.flatMap(layersOf)];
}

function layerIds(node: FigNode): string[] {
  return [node.id, ...node.children.flatMap(layerIds)];
}

/** What the person chose for a variable on a layer with these modes, or `undefined` to give it back its initial value. */
export function setVariable(state: Playback, doc: Components, id: string, value: unknown, modes?: Record<string, string>): Playback {
  const local = withValue(doc, state.local, id, value, modes);
  return local ? withLocal(state, doc, local, value === undefined) : state;
}

export function setMode(state: Playback, doc: Components, collection: string, mode: string): Playback {
  const local = withMode(doc, state.local, collection, mode);
  return local ? withLocal(state, doc, local) : state;
}

/** The variables and the modes go back to the ones of the document. The screens, the overlays and the swaps stay. */
export function restoreValues(state: Playback, doc: Components): Playback {
  return state.local ? withLocal(state, doc, { values: {}, modes: {} }, true) : state;
}

export interface InspectedVariant {
  id: string;
  name: string;
  variant: string;
  /** Why the variables do not lead to a variant. The instance then keeps this one. */
  problem?: string;
}

/** Instances of the open screens that do not show the variant of the document, or that cannot follow their variables. */
export function inspectVariants(doc: Components, state: Playback): InspectedVariant[] {
  return [state.current, ...state.overlays.map((item) => item.screenId)].flatMap((screenId) => {
    const authored = screensOf(doc).find((item) => item.id === screenId);
    const shown = shownFrame(doc, state, screenId);
    if (!authored || !shown) return [];
    const saved = new Map(layersOf(authored).map((node) => [node.id, node.instanceRef?.symbolId]));
    const problems = unmatchedVariants(shown, doc, state.local);
    return layersOf(shown).flatMap((node) => {
      const swapped = saved.has(node.id) ? saved.get(node.id) !== node.instanceRef?.symbolId : Object.hasOwn(state.variants, node.id);
      return node.instanceRef && (swapped || problems.has(node.id))
        ? [{ id: node.id, name: node.name, variant: node.instanceRef.componentName ?? "", problem: problems.get(node.id) }] : [];
    });
  });
}

function run(state: Playback, doc: Components, screen: FigNode, action: Action): Playback {
  let reason: string | undefined;
  const next = perform(state, doc, screen, action, (problem) => { reason = problem; });
  if (reason || next !== state) state.record?.({ layer: layerTrail(screen, action.layerId).at(-1)!.name, action: actionName(action.link.action), reason });
  return next;
}

function perform(state: Playback, doc: Components, screen: FigNode, { layerId, link, hostId }: Action, onCancel: (reason: string) => void): Playback {
  if (hasStateActions(link)) {
    const modes = Object.assign({}, ...layerTrail(screen, layerId).map((node) => node.activeModes));
    const result = executeActions(doc, link, state.local, modes, onCancel);
    if (!result) return state;
    let next = !result.state || result.state === state.local ? state : withLocal(state, doc, result.state);
    for (const nav of result.navigations) {
      const active = shownScreen(doc, next);
      if (!active) {
        onCancel("A tela aberta pela sequência não foi encontrada.");
        return state;
      }
      // The variant that had the layer may be gone, and its instance answers in its place.
      const source = layerTrail(screen, layerId).reverse().find((layer) => contains(active, layer.id));
      const action = resolveAction(active, source?.id ?? layerId, nav, doc);
      if (typeof action === "string") {
        onCancel(action);
        return state;
      }
      next = perform(next, doc, active, action, onCancel);
    }
    return next;
  }
  if (!hostId) return resetVariants(doc, state, follow(state, link, doc, layerId), link);
  const to = link.destinationId!;
  const host = layerTrail(screen, hostId).at(-1)!;
  const below = host.instanceRef!.symbolId!;
  if (below === to) return state;
  const chose = swapsBound(doc, host, below, to);
  const variants = { ...state.variants, [hostId]: to };
  if (TEMPORARY.includes(link.trigger)) {
    return show(state, doc, screen, variants, [...state.held, { layerId, link, hostId, from: state.variants[hostId], below, to, chose }], hostId, link);
  }
  // What a gesture under it chose stays with the swap.
  const { gestures, active, swapped } = beneath(state);
  const held = state.held.map((item) => (active.has(item) && item.hostId === hostId && item.to === to ? { ...item, to: "" } : item));
  const others = state.chosen.filter((id) => id !== hostId);
  return { ...show(state, doc, screen, variants, held, hostId, link),
    chosen: chose || gestures.get(hostId)?.chose || swapped.has(hostId) ? [...others, hostId] : others };
}

/** After a swap, the layer that took the place of a replaced one, so that the keyboard focus can follow it. */
export function afterSwap(state: Playback, doc: Components, layerId: string): string | null {
  if (!state.fade) return null;
  const { variants, hostId } = state.fade;
  const before = shownScreen(doc, { ...state, variants });
  const after = shownScreen(doc, state);
  const variant = after && layerTrail(after, hostId).at(-1)?.instanceRef?.symbolId;
  return before && variant ? successor(before, after, hostId, layerId, variant, doc) : null;
}

/** Runs the link of one layer. Hover and intervals do not reach the layers around it. */
export function fireAt(state: Playback, doc: Components, layerId: string, trigger: string): Playback {
  const screen = shownScreen(doc, state);
  const node = screen && layerTrail(screen, layerId).at(-1);
  const action = node && actionsAt(screen, node, trigger, doc)[0];
  return action ? run(state, doc, screen, action) : state;
}

/** Runs the link of the active screen that answers to the key, or returns null when the key is free. As in Figma, the layer on top wins. */
export function fireKey(state: Playback, doc: Components, key: KeyPress): Playback | null {
  const screen = shownScreen(doc, state);
  const found = screen ? visibleLayers(screen).reverse().flatMap((node) =>
    (node.interactions ?? []).filter((link) => answersTo(link, key)).map((link) => resolveAction(screen, node.id, link, doc))) : [];
  if (!found.length) return null;
  const action = found.find((item) => typeof item !== "string");
  return action ? run(state, doc, screen!, action) : state;
}

/** Actions of the highest layer that has the trigger. `path` has the layers under the pointer, from the screen to the one on top. */
function closest(screen: FigNode, doc: Components, path: string[], trigger: string): Action[] {
  for (const id of [...path].reverse()) {
    const node = layerTrail(screen, id).at(-1);
    const actions = node ? actionsAt(screen, node, trigger, doc) : [];
    if (actions.length) return actions;
  }
  return [];
}

export function fire(state: Playback, doc: Components, path: string[], trigger: string): Playback {
  const screen = shownScreen(doc, state);
  const [action] = screen ? closest(screen, doc, path, trigger) : [];
  return action ? run(state, doc, screen!, action) : state;
}

/** Figma saves no direction in a drag. The first link that the gesture can follow wins. */
export function dragFrom(state: Playback, doc: Components, path: string[], gesture: { x: number; y: number }): Playback {
  const screen = shownScreen(doc, state);
  const action = screen && closest(screen, doc, path, "DRAG").find(({ link }) => answersDrag(link, gesture));
  if (!action) return state;
  const { hostId, layerId, link } = action;
  if (usesSmartAnimate(link)) {
    // Smart Animate moves the dragged layer with the gesture, so a drag away from where the layer goes does nothing.
    const destination = shownScreen(doc, follow(state, link, doc, layerId));
    const move = hostId ? displacement(screen, hostId, layerId, link.destinationId!, doc)
      : destination && screenDisplacement(layerTrail(screen, layerId), destination);
    if (move && move.x * gesture.x + move.y * gesture.y < 0) return state;
  }
  return run(state, doc, screen, action);
}

const HOVER = ["ON_HOVER", "MOUSE_ENTER", "MOUSE_LEAVE"];

/** The layers that the pointer is over, of the ones under it. The highest that answers to it covers the others, except the ones around it. */
export function hoveredOf(state: Playback, doc: Components, layers: string[]): string[] {
  const screen = layers.length ? shownScreen(doc, state) : null;
  for (const id of screen ? [...layers].reverse() : []) {
    const trail = layerTrail(screen!, id);
    // The variant of a hover can have no link for it.
    if (state.held.some((item) => item.link.trigger === "ON_HOVER" && item.layerId === id) || trail.at(-1)?.interactions?.some((link) => HOVER.includes(link.trigger))) return trail.map((node) => node.id);
  }
  return layers;
}

/** Ends the hover or the press of the layers that are not in `path` anymore. */
export function releaseHeld(state: Playback, doc: Components, trigger: string, path: string[] = []): Playback {
  const ends = (item: Held) => item.link.trigger === trigger && !path.includes(item.layerId);
  if (!state.held.some(ends)) return state;
  let next: Playback = { ...state, held: state.held.map((item) => (ends(item) ? { ...item, ends: true } : item)) };
  for (let ended; (ended = next.held.find((item) => item.ends)); ) next = release(next, doc, ended);
  return next;
}

function release(current: Playback, doc: Components, ended: Held): Playback {
  const rest = current.held.filter((item) => item !== ended);
  const screen = shownScreen(doc, current);
  const shown = current.variants[ended.hostId];
  const over = rest.filter((item) => item.hostId === ended.hostId && item.from === ended.to);
  // A gesture can follow its variable to the same variant that a later one chose.
  const covered = current.held.slice(current.held.indexOf(ended) + 1).some((item) => over.includes(item) && item.to === shown);
  if (shown !== ended.to || covered || !screen) {
    // Another gesture started over this one. It goes back to what was there before both.
    return { ...current, held: rest.map((item) => (over.includes(item) ? { ...item, from: ended.from, below: ended.below } : item)) };
  }
  const variants = { ...current.variants };
  restore(variants, ended);
  return show(current, doc, screen, variants, rest, ended.hostId, ended.link);
}

export interface Timer {
  /** Unrelated edits in a pinned preview keep the same link, variant and visit. */
  key: string;
  layerId: string;
  delay: number;
}

export function timersOf(state: Playback, doc: Components): Timer[] {
  const screen = shownScreen(doc, state);
  if (!screen) return [];
  return visibleLayers(screen).flatMap((node) => {
    const [action] = node.interactions?.length ? actionsAt(screen, node, "AFTER_TIMEOUT", doc) : [];
    if (!action) return [];
    const variant = action.hostId && layerTrail(screen, action.hostId).at(-1)!.instanceRef!.symbolId;
    return [{
      key: JSON.stringify([state.step, state.overlays.length ? state.overlayStep : 0, node.id, action.link, variant]),
      layerId: node.id,
      delay: Math.min(Math.max(action.link.timeoutMs ?? DEFAULT_WAIT, MINIMUM_WAIT), MAXIMUM_WAIT),
    }];
  });
}

export { transitionFrames, type TransitionFrames } from "../prototype/motion.ts";

const SCREEN_GAP = 80;

/** The page or section that holds a screen. */
export function screenParent(doc: Pages, screenId: string): FigNode | null {
  const find = (node: FigNode): FigNode | null =>
    node.children.some((child) => child.id === screenId)
      ? node
      : node.children.reduce<FigNode | null>((hit, child) => hit ?? find(child), null);
  return doc.pages.reduce<FigNode | null>((hit, page) => hit ?? find(page), null);
}

export function nextScreenX(doc: Pages, screenId: string): number {
  const siblings = screenParent(doc, screenId)?.children ?? [];
  return Math.max(...siblings.map((item) => item.x + item.width), 0) + SCREEN_GAP;
}
