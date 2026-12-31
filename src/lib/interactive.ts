import type { FigNode, ParsedFigDocument, PrototypeLink } from "../types";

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
}

const cache = new WeakMap<FigNode[], Map<string, Master>>();

function mastersOf(doc: Components): Map<string, Master> {
  const known = cache.get(doc.pages);
  if (known) return known;
  const masters = new Map<string, Master>();
  const visit = (node: FigNode, parent: FigNode | null) => {
    if (node.nodeType === "SYMBOL") masters.set(node.id, { node, set: parent?.isComponentSet ? parent : null });
    node.children.forEach((child) => visit(child, node));
  };
  [...doc.pages, ...(doc.internalSets ?? [])].forEach((root) => visit(root, null));
  cache.set(doc.pages, masters);
  return masters;
}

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
  links.map((link) => [link.trigger, link.action, link.destinationId, link.transition, link.durationMs, link.easing, link.timeoutMs]);

/** Figma finds the changes of an instance in another variant by the layer names of the component. */
function matching(from: FigNode, index: number, to: FigNode): number {
  const { name } = from.children[index];
  const occurrence = from.children.slice(0, index).filter((child) => child.name === name).length;
  return to.children.findIndex((child, at) =>
    child.name === name && to.children.slice(0, at).filter((other) => other.name === name).length === occurrence);
}

const LOOK = ["visible", "opacity", "rotation", "blendMode", "cornerRadius", "cornerRadii", "fills", "strokes", "strokeWeight", "effects", "clipsContent", "arc", "mirror"] as const;

/** A value by a name that comes from the file, which can be the name of a member that every object has. */
export const own = <T>(values: Record<string, T> | undefined, name: string): T | undefined =>
  (values && Object.hasOwn(values, name) ? values[name] : undefined);

/** The IDs bound to a field: its own or, in `fills` and `strokes`, one for each paint. */
const idsOf = ({ variableBindings = {} }: FigNode, field: string) =>
  Object.fromEntries(Object.entries(variableBindings).filter(([key]) => key.split("/")[0] === field));

/** Names repeat, so the name and the ID of a binding always come from the same layer. */
function carryBindings(layer: FigNode, base: FigNode, next: FigNode, out: FigNode) {
  out.boundVariables = { ...next.boundVariables };
  out.variableBindings = { ...next.variableBindings };
  const bound = [...Object.keys(layer.boundVariables ?? {}), ...Object.keys(layer.variableBindings ?? {}).map((key) => key.split("/")[0])];
  for (const field of new Set(["fills", "strokes", ...bound])) {
    const paints = field === "fills" || field === "strokes";
    const [name, before] = [layer, base].map((node) => (paints ? node[field] : own(node.boundVariables, field)));
    const ids = idsOf(layer, field);
    // A layer without an ID may just not repeat the one of its component.
    if (same(name, before) && (!Object.keys(ids).length || same(ids, idsOf(base, field)))) continue;
    for (const key of Object.keys(idsOf(next, field))) delete out.variableBindings[key];
    Object.assign(out.variableBindings, ids);
    if (paints) out[field] = layer[field];
    else if (typeof name === "string") out.boundVariables[field] = name;
  }
}

/** `next` with what `layer` changed in relation to `base`, its layer in the component. */
function withChanges(layer: FigNode, base: FigNode, next: FigNode): FigNode {
  const out: FigNode = { ...next };
  for (const field of LOOK) if (!same(layer[field], base[field])) Object.assign(out, { [field]: layer[field] });
  if (layer.text && base.text && next.text) {
    const text = { ...next.text };
    for (const key of Object.keys(layer.text) as (keyof typeof text)[]) {
      if (!same(layer.text[key], base.text[key])) Object.assign(text, { [key]: layer.text[key] });
    }
    out.text = text;
  }
  // The difference also covers what the layout moved, such as a label centered in a wider button.
  out.width = Math.max(0, next.width + layer.width - base.width);
  out.height = Math.max(0, next.height + layer.height - base.height);
  if (same(base.vectorPaths, next.vectorPaths)) out.vectorPaths = layer.vectorPaths;
  if (!same(linkKeys(layer.interactions), linkKeys(base.interactions))) out.interactions = layer.interactions;
  carryBindings(layer, base, next, out);
  return out;
}

function carry(layer: FigNode | null, base: FigNode | null, next: FigNode, hostId: string): FigNode {
  const id = `${hostId}/${next.id}`;
  if (!layer || !base || layer.nodeType !== base.nodeType || layer.nodeType !== next.nodeType) {
    return { ...next, id, children: next.children.map((child) => carry(null, null, child, hostId)) };
  }
  const position = { x: next.x + layer.x - base.x, y: next.y + layer.y - base.y };
  // The person chose another component for this inner instance.
  if (layer.instanceRef?.symbolId !== base.instanceRef?.symbolId) return { ...layer, ...position };
  return { ...withChanges(layer, base, next), ...position, id, name: layer.name, children: carryChildren(layer, base, next, hostId) };
}

function carryChildren(layer: FigNode, base: FigNode, next: FigNode, hostId: string): FigNode[] {
  const sources = new Map<number, number>();
  if (layer.children.length === base.children.length) {
    base.children.forEach((_, index) => sources.set(matching(base, index, next), index));
  }
  return next.children.map((child, at) => {
    const index = sources.get(at);
    return index === undefined ? carry(null, null, child, hostId) : carry(layer.children[index], base.children[index], child, hostId);
  });
}

/** Without Auto Layout in the player, the constraint says which side of the instance stays in place. */
const shift = (constraint: string | undefined, growth: number) =>
  constraint === "CENTER" ? -growth / 2 : constraint === "MAX" ? -growth : 0;

function swapped(host: FigNode, variant: FigNode, current: FigNode | null): FigNode {
  const look = current ? withChanges(host, current, variant) : variant;
  return {
    ...look,
    id: host.id, docId: host.docId, name: host.name, nodeType: "INSTANCE", flowStart: host.flowStart,
    x: host.x + shift(host.constraints?.horizontal, look.width - host.width),
    y: host.y + shift(host.constraints?.vertical, look.height - host.height),
    constraints: host.constraints, layoutPositioning: host.layoutPositioning, isMask: host.isMask, maskType: host.maskType,
    scrollBehavior: host.scrollBehavior,
    liveControl: host.liveControl,
    instanceRef: { ...host.instanceRef!, symbolId: variant.id, componentName: variant.name, componentKey: variant.componentKey ?? host.instanceRef!.componentKey },
    children: current ? carryChildren(host, current, variant, host.id) : variant.children.map((child) => carry(null, null, child, host.id)),
  };
}

/** The screen with the variants of each instance. Layers without a swap are the original objects. */
export function materialize(screen: FigNode, doc: Components, variants: Variants): FigNode {
  if (!Object.keys(variants).length) return screen;
  const masters = mastersOf(doc);
  const visit = (node: FigNode): FigNode => {
    const symbolId = node.instanceRef?.symbolId;
    const chosen = symbolId && variants[node.id] !== symbolId ? masters.get(variants[node.id]) : undefined;
    const shown = chosen ? swapped(node, chosen.node, masters.get(symbolId!)?.node ?? null) : node;
    const children = shown.children.map(visit);
    return children.every((child, index) => child === shown.children[index]) ? shown : { ...shown, children };
  };
  return visit(screen);
}

/** Figma treats these pairs as a switch, which a boolean variable can control. */
const SWITCH = { true: ["true", "yes", "on"], false: ["false", "no", "off"] };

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

/** The variant with the properties of `symbolId`, after changing the `wanted` ones. */
export function variantWith(doc: Components, symbolId: string | undefined, wanted: (readonly [string, unknown])[]): string | undefined {
  const { node, set } = mastersOf(doc).get(symbolId ?? "") ?? {};
  const properties = new Map<string | undefined, unknown>(Object.entries(node?.variantProperties ?? {}));
  for (const [key, value] of wanted) properties.set(variantProperty(doc, symbolId, key), value);
  return set?.children.find((variant) => variant.nodeType === "SYMBOL" && [...properties].every(([name, value]) => {
    const found = name === undefined ? name : own(variant.variantProperties, name);
    return found !== undefined && (typeof value === "boolean" ? SWITCH[`${value}`].includes(found.toLowerCase()) : found === String(value));
  }))?.id;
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
  const [from, to] = [center(inside), center(next.slice(1))];
  return { x: to.x - from.x, y: to.y - from.y };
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
