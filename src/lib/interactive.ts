import type { FigNode, ParsedFigDocument, PrototypeLink } from "../types";
import { enlarged, scaleOf } from "./scale.ts";

/**
 * Component variants swapped while a prototype plays. Everything here returns copies: the document,
 * its history and the `.fig` never change. The layers of a swapped instance get the ID
 * `<instance>/<layer of the variant>`, so the same variant always produces the same IDs.
 */
export type Components = Pick<ParsedFigDocument, "pages" | "internalSets"> & Partial<Pick<ParsedFigDocument, "id" | "variables" | "variableCollections">>;
/** Instance ID -> ID of the variant on screen. */
export type Variants = Readonly<Record<string, string>>;

interface Master {
  node: FigNode;
  set: FigNode | null;
  /** The modes of its layers, with the ones of what is around it. */
  modes: Record<string, string>;
}

const cache = new WeakMap<FigNode[], Map<string, Master>>();

function mastersOf(doc: Components): Map<string, Master> {
  const known = cache.get(doc.pages);
  if (known) return known;
  const masters = new Map<string, Master>();
  const visit = (node: FigNode, parent: FigNode | null, around: Record<string, string>) => {
    const modes = node.activeModes ? { ...around, ...node.activeModes } : around;
    if (node.nodeType === "SYMBOL") masters.set(node.id, { node, set: parent?.isComponentSet ? parent : null, modes });
    node.children.forEach((child) => visit(child, node, modes));
  };
  [...doc.pages, ...(doc.internalSets ?? [])].forEach((root) => visit(root, null, {}));
  cache.set(doc.pages, masters);
  return masters;
}

export const modesOf = (doc: Components, symbolId: string | null | undefined) => mastersOf(doc).get(symbolId ?? "")?.modes ?? {};

/** The layers from the root to `id`, or an empty list. */
export function layerTrail(root: FigNode, id: string): FigNode[] {
  if (root.id === id) return [root];
  for (const child of root.children) {
    const trail = layerTrail(child, id);
    if (trail.length) return [root, ...trail];
  }
  return [];
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Links without the fields that change when a component link is shown in an instance. */
const linkKeys = (links: PrototypeLink[] = []) =>
  links.map((link) => [link.trigger, link.action, link.destinationId, link.transition, link.durationMs, link.easing, link.timeoutMs, link.keyCodes,
    (link.source as { actions?: unknown } | null | undefined)?.actions]);

/** Figma finds the changes of an instance in another variant by the layer names of the component. */
function matching(from: FigNode, index: number, to: FigNode): number {
  const { name } = from.children[index];
  const occurrence = from.children.slice(0, index).filter((child) => child.name === name).length;
  return to.children.findIndex((child, at) =>
    child.name === name && to.children.slice(0, at).filter((other) => other.name === name).length === occurrence);
}

/** A change in these stays only where the two variants had the same value, as Figma documents. Each group is one property. */
const LOOK = [["visible"], ["opacity"], ["rotation"], ["blendMode"], ["cornerRadius", "cornerRadii"], ["fills", "fillStyle"], ["strokes", "strokeStyle"],
  ["strokeWeight"], ["effects"], ["clipsContent"], ["arc"], ["mirror"], ["vectorPaths"]];
/** Figma does not say what it does with these, so that a change in them always stays is a choice of Braid. */
const PLACE = ["layoutPositioning", "constraints", "isMask", "maskType", "liveControl", "activeModes"] as const;
const CELL = ["columnAnchor", "rowAnchor", "columnSpan", "rowSpan"] as const;
/** An instance does not say that it leaves these to its component, so only another value is a change. */
const SETTINGS = ["scrollDirection", "scrollBehavior", "scrollOffset", "overlayPositionType", "overlayBackgroundInteraction", "overlayBackgroundAppearance"] as const;
/** The multiple of the font size decides the pixels when there is one. */
const MEASURES = [["lineHeight", "lineHeightRatio"], ["letterSpacing", "letterSpacingRatio"]] as const;

/** A value by a name that comes from the file, which can be the name of a member that every object has. */
export const own = <T>(values: Record<string, T> | undefined, name: string): T | undefined =>
  (values && Object.hasOwn(values, name) ? values[name] : undefined);

const PROPERTIES: Record<string, string> = { fill: "fills", stroke: "strokes", characters: "textdata", text: "textdata", itemspacing: "spacing" };

/** The property a variable sets. Figma and the editor write the same one in different ways, and the four corners are one property. */
function propertyOf(field: string): string {
  const name = field.split("/")[0].replace(/_/g, "").toLowerCase();
  return name.endsWith("cornerradius") ? "cornerradius" : own(PROPERTIES, name) ?? name;
}

/** The name and the IDs of the variables of each property, by the field they are saved in. */
function variablesOf({ boundVariables, variableBindings }: FigNode) {
  const out = new Map<string, { names: Record<string, unknown>; ids: Record<string, unknown> }>();
  for (const [kind, values] of [["names", boundVariables], ["ids", variableBindings]] as const) {
    for (const field of Object.keys(values ?? {}).sort()) {
      const property = propertyOf(field);
      if (!out.has(property)) out.set(property, { names: {}, ids: {} });
      out.get(property)![kind][field] = values![field];
    }
  }
  return out;
}

function takeVariables(node: FigNode, from: FigNode, property: string) {
  for (const field of ["boundVariables", "variableBindings"] as const) {
    const [others, taken] = [node, from].map((item) => Object.entries(item[field] ?? {}).filter(([key]) => (propertyOf(key) === property) === (item === from)));
    Object.assign(node, { [field]: Object.fromEntries([...others, ...taken]) });
  }
}

/** Whether a layer has another width or height than in the component and, if so, whether it keeps it in the variant. */
type Resized = Partial<Record<"width" | "height", boolean>>;

/** One measure of a layer in the variant. What the layout or the words added to a `derived` one goes along. */
const along = (before: number, after: number, mine: number, around?: boolean, derived = false) =>
  around === false ? after : before === after ? mine : around || derived ? after + (mine - before) : after;

const hugs = ({ autoLayout: flow }: FigNode) => {
  const [primary, counter] = [flow?.primarySizing === "AUTO", flow?.counterSizing === "AUTO"];
  return flow?.mode === "VERTICAL" ? { width: counter, height: primary } : { width: primary, height: counter };
};

/**
 * `next` with what `layer` changed in relation to `base`, its layer in the component. `carry_changes` in
 * `src-tauri/src/editor/components.rs` has the same rule for the file. Both read `tests/variant-cases.json`.
 */
function withChanges(layer: FigNode, base: FigNode, next: FigNode, around: Resized = {}): FigNode {
  const [mine, was, is] = [layer, base, next].map(variablesOf);
  const sameVariables = (property: string) => same(was.get(property), is.get(property));
  const ownVariables = (property: string) => {
    const [now, before] = [mine, was].map((variables) => variables.get(property) ?? { names: {}, ids: {} });
    // Without an ID, a layer may just not repeat the one of its component.
    return !same(now.names, before.names) || !!Object.keys(now.ids).length && !same(now.ids, before.ids);
  };
  const stays = new Map<string, boolean>();
  /** `after` with the fields of `from` where the two variants agree, also in the variable: a value never ends with the one of another layer. */
  const settle = <T extends object>(from: T, before: T, after: T, groups: string[][]): T => {
    const out = { ...after };
    for (const fields of groups as (keyof T & string)[][]) {
      const property = propertyOf(fields[0]);
      const kept = sameVariables(property) && fields.every((field) => same(before[field], after[field]));
      stays.set(property, kept);
      if (kept) for (const field of fields) out[field] = from[field];
    }
    return out;
  };
  const each = (...parts: object[]) => [...new Set(parts.flatMap(Object.keys))].map((field) => [field]);

  const out = settle(layer, base, next, LOOK);
  for (const field of PLACE) if (!same(layer[field], base[field])) Object.assign(out, { [field]: layer[field] });
  for (const field of SETTINGS) if (layer[field] != null && !same(layer[field], base[field])) Object.assign(out, { [field]: layer[field] });
  if (layer.grid) {
    const cell = CELL.filter((field) => !same(layer.grid![field], base.grid?.[field])).map((field) => [field, layer.grid![field]]);
    const tracks = base.grid && next.grid ? settle(layer.grid, base.grid, next.grid, [["columns"], ["rows"], ["columnGap"], ["rowGap"]]) : next.grid;
    if (tracks || cell.length) out.grid = { columns: [], rows: [], columnGap: 0, rowGap: 0, columnSpan: 1, rowSpan: 1, ...tracks, ...Object.fromEntries(cell) };
  }
  if (layer.autoLayout && base.autoLayout && next.autoLayout) {
    out.autoLayout = settle(layer.autoLayout, base.autoLayout, next.autoLayout, each(layer.autoLayout, base.autoLayout, next.autoLayout));
  } else if (same(base.autoLayout, next.autoLayout)) out.autoLayout = layer.autoLayout;
  let typed = false;
  if (layer.text && base.text && next.text) {
    const [own, before, after] = [layer.text, base.text, next.text];
    const text = out.text = settle(own, before, after, each(own, before, after));
    for (const [pixels, ratio] of MEASURES) {
      const kept = sameVariables(propertyOf(pixels)) && same(before[ratio], after[ratio]) && (before[ratio] != null || same(before[pixels], after[pixels]));
      const from = kept ? own : after;
      stays.set(propertyOf(pixels), kept);
      text[ratio] = from[ratio];
      text[pixels] = from[ratio] == null ? from[pixels] : Math.round(from[ratio] * text.fontSize * 100) / 100;
    }
    typed = own.characters !== before.characters || ownVariables("textdata");
    // The styles of a part describe the words they came with.
    const kept = typed || before.characters === after.characters && same(before.styledSegments ?? [], after.styledSegments ?? []) && sameVariables("textdata");
    const { characters, styledSegments = [] } = kept ? own : after;
    Object.assign(text, { characters, styledSegments });
    stays.set("textdata", kept);
  }
  const [inLayer, inVariant] = [hugs(layer), hugs(out)];
  for (const side of ["width", "height"] as const) {
    const derived = typed || inLayer[side] && inVariant[side];
    out[side] = sameVariables(side) ? Math.max(0, along(base[side], next[side], layer[side], around[side], derived)) : next[side];
    stays.set(side, sameVariables(side) && (base[side] === next[side] || out[side] !== next[side]));
  }
  if (!same(linkKeys(layer.interactions), linkKeys(base.interactions))) out.interactions = layer.interactions;
  for (const property of new Set([...mine.keys(), ...is.keys()])) {
    if ((stays.get(property) ?? sameVariables(property)) && (!sameVariables(property) || ownVariables(property))) takeVariables(out, layer, property);
  }
  return out;
}

const symbolOf = (node: FigNode) => node.instanceRef?.symbolId;

function carry(layer: FigNode | null, base: FigNode | null, next: FigNode, hostId: string, around: Resized = {}): FigNode {
  const id = `${hostId}/${next.id}`;
  const fresh = () => next.children.map((child) => carry(null, null, child, hostId));
  if (!layer || !base || layer.nodeType !== base.nodeType || layer.nodeType !== next.nodeType) return { ...next, id, children: fresh() };
  const changed = {
    ...withChanges(layer, base, next, around), name: layer.name,
    x: along(base.x, next.x, layer.x, around.width), y: along(base.y, next.y, layer.y, around.height),
  };
  if (symbolOf(layer) === symbolOf(base)) return { ...changed, id, children: carryChildren(layer, base, next, changed, hostId) };
  if (symbolOf(base) !== symbolOf(next)) return { ...changed, id, children: fresh() };
  // The person chose another component for this inner instance.
  const { instanceRef, componentKey, variantProperties, children } = layer;
  return { ...changed, id: layer.id, instanceRef, componentKey, variantProperties, children };
}

function carryChildren(layer: FigNode, base: FigNode, next: FigNode, shown: FigNode, hostId: string): FigNode[] {
  const places = new Map<string, number[]>();
  if (layer.children.length === base.children.length) {
    base.children.forEach(({ name }, index) => places.set(name, places.get(name) ?? []).get(name)!.push(index));
  }
  places.forEach((indexes) => indexes.reverse());
  const resized = (side: "width" | "height") => (layer[side] === base[side] ? undefined : shown[side] !== next[side]);
  const around = { width: resized("width"), height: resized("height") };
  return next.children.map((child) => {
    const index = places.get(child.name)?.pop();
    return index === undefined ? carry(null, null, child, hostId) : carry(layer.children[index], base.children[index], child, hostId, around);
  });
}

/** Words whose layer has no counterpart in the same place go to the text layer with the same name, when each variant has only one. */
function placeWords(host: FigNode, current: FigNode, variant: FigNode, children: FigNode[]) {
  const count = (root: FigNode, texts = new Map<string, number>()) => {
    if (root.text) texts.set(root.name, (texts.get(root.name) ?? 0) + 1);
    root.children.forEach((child) => count(child, texts));
    return texts;
  };
  const [before, after] = [count(current), count(variant)];
  const words = new Map<string, { layer: FigNode; base: FigNode }>();
  const collect = (layers: FigNode[], bases: FigNode[]) => layers.length === bases.length && bases.forEach((base, index) => {
    const layer = layers[index];
    const typed = layer.text && base.text && layer.text.characters !== base.text.characters;
    if (typed && before.get(base.name) === 1 && after.get(base.name) === 1) words.set(base.name, { layer, base });
    if (symbolOf(layer) === symbolOf(base)) collect(layer.children, base.children);
  });
  collect(host.children, current.children);
  const place = (next: FigNode, node: FigNode) => {
    const { layer, base } = words.get(next.name) ?? {};
    if (layer?.text && base && node.text && node.text.characters !== layer.text.characters) {
      const { characters, styledSegments = [] } = layer.text;
      node.text = { ...node.text, characters, styledSegments };
      node.width = Math.max(0, node.width + layer.width - base.width);
      node.height = Math.max(0, node.height + layer.height - base.height);
      takeVariables(node, layer, "textdata");
    }
    if (symbolOf(next) === symbolOf(node)) next.children.forEach((child, index) => place(child, node.children[index]));
  };
  if (words.size) variant.children.forEach((child, index) => place(child, children[index]));
}

function swapped(host: FigNode, variant: FigNode, current: FigNode | null): FigNode {
  const look = current ? withChanges(host, current, variant) : variant;
  const children = current ? carryChildren(host, current, variant, look, host.id) : variant.children.map((child) => carry(null, null, child, host.id));
  if (current) placeWords(host, current, variant, children);
  const { columnAnchor, rowAnchor, columnSpan = 1, rowSpan = 1 } = host.grid ?? {};
  return {
    ...look,
    id: host.id, docId: host.docId, name: host.name, nodeType: "INSTANCE", flowStart: host.flowStart,
    // As in Figma, the instance grows from this corner, whatever its constraints.
    x: host.x, y: host.y,
    constraints: host.constraints, layoutPositioning: host.layoutPositioning, isMask: host.isMask, maskType: host.maskType,
    scrollBehavior: host.scrollBehavior,
    liveControl: host.liveControl,
    grid: !host.grid ? look.grid : { columns: [], rows: [], columnGap: 0, rowGap: 0, ...look.grid, columnAnchor, rowAnchor, columnSpan, rowSpan },
    instanceRef: { ...host.instanceRef!, symbolId: variant.id, componentName: variant.name, componentKey: variant.componentKey ?? host.instanceRef!.componentKey },
    children,
  };
}

/** The screen with the variants of each instance. Layers without a swap are the original objects. */
export function materialize(screen: FigNode, doc: Components, variants: Variants): FigNode {
  if (!Object.keys(variants).length) return screen;
  const masters = mastersOf(doc);
  const visit = (node: FigNode, around: number): FigNode => {
    const scale = around * scaleOf(node);
    const symbolId = node.instanceRef?.symbolId;
    const chosen = symbolId && variants[node.id] !== symbolId ? masters.get(variants[node.id]) : undefined;
    const current = masters.get(symbolId ?? "")?.node;
    const shown = chosen ? swapped(node, enlarged(chosen.node, scale), current ? enlarged(current, scale) : null) : node;
    const children = shown.children.map((child) => visit(child, scale));
    return children.every((child, index) => child === shown.children[index]) ? shown : { ...shown, children };
  };
  return visit(screen, 1);
}

/** The name of a property that comes by name or by ID, when a variant of the set has it. */
export function variantProperty(doc: Components, symbolId: string | undefined, key: string): string | undefined {
  const set = mastersOf(doc).get(symbolId ?? "")?.set;
  const name = set?.componentPropDefs?.find((def) => def.id === key)?.name ?? key;
  return set?.children.some((variant) => own(variant.variantProperties, name) !== undefined) ? name : undefined;
}

/** Whether two variants of a set differ in one of the properties in `keys`. */
export function variantsDiffer(doc: Components, from: string, to: string, keys: string[]): boolean {
  const [before, after] = [from, to].map((id) => mastersOf(doc).get(id)?.node.variantProperties);
  return keys.some((key) => {
    const name = variantProperty(doc, from, key);
    return name !== undefined && own(before, name) !== own(after, name);
  });
}

/** The variant with the properties of `symbolId`, after changing the `wanted` ones. Like Figma, it ignores the case, and a boolean is only True or False. */
export function variantWith(doc: Components, symbolId: string | undefined, wanted: (readonly [string, unknown])[]): string | undefined {
  const { node, set } = mastersOf(doc).get(symbolId ?? "") ?? {};
  const properties = new Map<string | undefined, unknown>(Object.entries(node?.variantProperties ?? {}));
  for (const [key, value] of wanted) properties.set(variantProperty(doc, symbolId, key), value);
  const matches = (read: (value: string) => string) => set?.children.find((variant) => variant.nodeType === "SYMBOL" && [...properties].every(([name, value]) => {
    const found = name === undefined ? name : own(variant.variantProperties, name);
    return found !== undefined && read(found) === read(String(value));
  }))?.id;
  return matches(String) ?? matches((value) => value.toLowerCase());
}

/** `symbolId` with the properties in `keys` of another variant, when the set has this combination. */
export function variantLike(doc: Components, symbolId: string, other: string, keys: string[]): string | undefined {
  const properties = mastersOf(doc).get(other)?.node.variantProperties;
  return variantWith(doc, symbolId, keys.map((key) => [key, own(properties, variantProperty(doc, symbolId, key) ?? key)]));
}

/** The instance a swap changes: the layer itself or the closest one around it that has the variant. */
export function swapHost(screen: FigNode, layerId: string, destinationId: string, doc: Components): string | null {
  const masters = mastersOf(doc);
  const set = masters.get(destinationId)?.set;
  if (!set) return null;
  return layerTrail(screen, layerId).reverse().find((node) => masters.get(node.instanceRef?.symbolId ?? "")?.set?.id === set.id)?.id ?? null;
}

/** The layer of another variant that corresponds to a layer of the instance on screen. */
export function counterpart(screen: FigNode, hostId: string, layerId: string, destinationId: string, doc: Components): FigNode | null {
  return counterpartTrail(screen, hostId, layerId, destinationId, doc).at(-1) ?? null;
}

function counterpartTrail(screen: FigNode, hostId: string, layerId: string, destinationId: string, doc: Components): FigNode[] {
  const masters = mastersOf(doc);
  const trail = layerTrail(screen, layerId);
  const start = trail.findIndex((node) => node.id === hostId);
  let base = masters.get(trail[start]?.instanceRef?.symbolId ?? "")?.node;
  let next = masters.get(destinationId)?.node;
  if (!base || !next) return [];
  const found = [next];
  for (let at = start; at + 1 < trail.length; at++) {
    const index = trail[at].children.indexOf(trail[at + 1]);
    next = base.children[index] && next.children[matching(base, index, next)];
    if (!next) return [];
    base = base.children[index];
    found.push(next);
  }
  return found;
}

/** ID, in the screen after a swap, of the layer that takes the place of `layerId`. */
export function successor(before: FigNode, after: FigNode, hostId: string, layerId: string, destinationId: string, doc: Components): string | null {
  const trail = counterpartTrail(before, hostId, layerId, destinationId, doc);
  let shown = layerTrail(after, hostId).at(-1);
  for (let at = 0; shown && at + 1 < trail.length; at++) shown = shown.children[trail[at].children.indexOf(trail[at + 1])];
  return trail.length ? shown?.id ?? null : null;
}

const center = (trail: FigNode[]) => {
  const last = trail.at(-1)!;
  return {
    x: trail.reduce((sum, node) => sum + node.x, 0) + last.width / 2,
    y: trail.reduce((sum, node) => sum + node.y, 0) + last.height / 2,
  };
};

/** Follow the same named path in the destination, excluding the frames' Canvas positions. */
export function screenDisplacement(trail: FigNode[], destination: FigNode) {
  const target = [destination];
  for (let i = 1; i < trail.length; i++) {
    const parent = trail[i - 1];
    const index = matching(parent, parent.children.indexOf(trail[i]), target[i - 1]);
    const child = target[i - 1].children[index];
    if (!child?.visible || child.nodeType !== trail[i].nodeType) return;
    target.push(child);
  }
  if (trail.length < 2) return;
  const from = center(trail.slice(1)), to = center(target.slice(1));
  return { x: to.x - from.x, y: to.y - from.y };
}

/** Movement counts as a flick only within this window before the release, in milliseconds. */
export const FLICK_WINDOW = 100;
/** Pixels per millisecond toward the destination. */
const FLICK_SPEED = 0.5;

/** Whether releasing a drag goes on to its destination. `distance` is signed, like the pointer positions. */
export function completesDrag(progress: number, distance: number, moves: { at: number; time: number }[], releasedAt: number): boolean {
  if (progress >= 0.5) return true;
  const recent = moves.filter((move) => releasedAt - move.time <= FLICK_WINDOW);
  if (!recent.length) return false;
  const travel = (recent.at(-1)!.at - recent[0].at) * Math.sign(distance);
  return travel / Math.max(1, releasedAt - recent[0].time) >= FLICK_SPEED;
}

/** How far a layer of the instance moves when the instance changes to another variant. */
export function displacement(screen: FigNode, hostId: string, layerId: string, destinationId: string, doc: Components): { x: number; y: number } {
  const next = counterpartTrail(screen, hostId, layerId, destinationId, doc);
  const trail = layerTrail(screen, layerId);
  const inside = trail.slice(trail.findIndex((node) => node.id === hostId) + 1);
  if (next.length < 2 || !inside.length) return { x: 0, y: 0 };
  const scale = trail.slice(0, -inside.length).reduce((all, node) => all * scaleOf(node), 1);
  const [from, to] = [center(inside), center(next.slice(1))];
  return { x: to.x * scale - from.x, y: to.y * scale - from.y };
}

/** Variants a layer can swap to, from the closest component to the outermost one. */
export function variantsFor(doc: Components, layerId: string): FigNode[] {
  const masters = mastersOf(doc);
  const trail = [...doc.pages, ...(doc.internalSets ?? [])].reduce<FigNode[]>(
    (found, root) => (found.length ? found : layerTrail(root, layerId)), []);
  const sets = trail.map((node) => masters.get(node.nodeType === "SYMBOL" ? node.id : node.instanceRef?.symbolId ?? "")?.set);
  const unique = [...new Set(sets.filter((set) => !!set))];
  return unique.reverse().flatMap((set) => set.children.filter((child) => child.nodeType === "SYMBOL"));
}
