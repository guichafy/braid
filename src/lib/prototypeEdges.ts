/** The links of a page as lines between boxes, which the Canvas draws in **Protótipo**. */
import type { FigNode, PrototypeLink } from "../types";
import type { FrameGeometryIndex, NodeBounds } from "./figmaGeometry.ts";
import { layerTrail, variantsFor, type Components } from "./interactive.ts";
import { NAVIGATE, SCREEN_ACTIONS, SCROLL_TO, SWAP, framesIn, newLink, scrollTargets, targetsOf } from "./prototype.ts";
import { withActions, withNavigation } from "./prototypeActions.ts";
import { hasStateActions, list, object, reachableActions, type Kiwi } from "./prototypeState.ts";

export type Box = Pick<NodeBounds, "x" | "y" | "right" | "bottom">;
export interface Point { x: number; y: number }

export interface Edge {
  key: string;
  screen: FigNode;
  layer: FigNode;
  link: PrototypeLink;
  /** What leads to the destination: `link` itself or one action of its list, in any branch. */
  action: PrototypeLink;
  from: NodeBounds;
  /** `null` when the destination does not exist. */
  to: NodeBounds | null;
  broken: boolean;
  /** How many edges before this one have the same two ends. */
  lane: number;
}

/** `index` covers the whole page, so it has the place of every visible layer. */
export function edgesOf(page: FigNode, index: FrameGeometryIndex): Edge[] {
  const screens = new Set(framesIn(page).map((screen) => screen.id));
  const lanes = new Map<string, number>();
  return index.orderedNodes.filter(({ node }) => node.interactions?.length).flatMap((from) => {
    const layer = from.node;
    const screen = index.pathById.get(from.id)!.find((item) => screens.has(item.id));
    if (!screen) return [];
    const found = (action: string, id: string) => {
      if (action === SCROLL_TO) return layerTrail(screen, id).length > 1;
      return screens.has(id) && (action === NAVIGATE || id !== screen.id);
    };
    return layer.interactions!.flatMap((link, at) => reachableActions(link).flatMap((action, step): Edge[] => {
      const id = action.destinationId ?? "";
      const to = index.boundsById.get(id) ?? null;
      const swaps = action.action === SWAP;
      if (!swaps && action.action !== SCROLL_TO && !SCREEN_ACTIONS.includes(action.action)) return [];
      // An instance changes in place, so its inherited swaps would only repeat the lines of the component.
      if (swaps && (link.inherited || !to)) return [];
      const broken = !swaps && !found(action.action, id);
      if (!broken && !to) return [];
      const ends = `${from.id} ${broken ? "" : id}`;
      const lane = lanes.get(ends) ?? 0;
      lanes.set(ends, lane + 1);
      return [{ key: `${from.id} ${at} ${step}`, screen, layer, link, action, from, to: broken ? null : to, broken, lane }];
    }));
  });
}

/** Where the end of an edge can go, as the panel offers. */
export function endsFor(doc: Components, { screen, layer, action: { action } }: Pick<Edge, "screen" | "layer" | "action">): FigNode[] {
  if (action === SCROLL_TO) return scrollTargets(screen);
  if (action !== SWAP) return targetsOf(doc, screen.id);
  const inPlace = new Set(layerTrail(screen, layer.id).flatMap((item) => [item.id, item.instanceRef?.symbolId]));
  return variantsFor(doc, layer.id).filter((item) => !inPlace.has(item.id));
}

/** The size of the handles, so that they do not cover each other. */
const LANE = 20;
const STUB = 48;
const BEND = 120;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** The four points of the Bézier curve, in pixels of the screen. A broken edge is a short line beside its layer. */
export function curveOf(from: Box, to: Box | null, lane = 0): [Point, Point, Point, Point] {
  const sideOf = (box: Box, [x, y]: number[]): Point => ({
    x: x ? (x > 0 ? box.right : box.x) : (box.x + box.right) / 2,
    y: y ? (y > 0 ? box.bottom : box.y) : (box.y + box.bottom) / 2,
  });
  if (!to) {
    const start = sideOf(from, SIDES[0]);
    const end = { x: start.x + STUB, y: start.y + lane * LANE };
    return [start, start, end, end];
  }
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  const options = SIDES.flatMap((out) => SIDES.map((into) => {
    const start = sideOf(from, out);
    const side = sideOf(to, into);
    const end = into[0] ? { x: side.x, y: clamp(start.y, to.y, to.bottom) } : { x: clamp(start.x, to.x, to.right), y: side.y };
    // A screen that leads to itself has sides in common.
    return { start, end, out, into, distance: Math.hypot(end.x - start.x, end.y - start.y) || Infinity };
  }));
  const { start, end, out, into, distance } = options.reduce((best, item) => (item.distance < best.distance ? item : best));
  const shift = (value: number, min: number, max: number) => clamp(value + (value > (min + max) / 2 ? -lane : lane) * LANE, min, max);
  if (into[0]) end.y = shift(end.y, to.y, to.bottom);
  else end.x = shift(end.x, to.x, to.right);
  const bend = Math.min(distance / 2, BEND);
  return [start, { x: start.x + out[0] * bend, y: start.y + out[1] * bend },
    { x: end.x + into[0] * bend, y: end.y + into[1] * bend }, end];
}

/** The links of a layer after a connection is dropped. Inherited links become its own, as in the panel. */
export function connect(layer: FigNode, destinationId: string, edge?: Edge): PrototypeLink[] {
  const links = layer.interactions ?? [];
  const next = edge ? links.map((link) => (link === edge.link ? { ...link, ...redirect(edge, destinationId) } : link))
    : [...links, newLink(destinationId)];
  return next.map((link) => ({ ...link, inherited: false }));
}

/** Rust writes the destination of a simple link in `source`. In a list, only the action of the edge changes. */
function redirect({ link, action }: Edge, destinationId: string): Partial<PrototypeLink> {
  if (!hasStateActions(link)) return { destinationId };
  const [saved] = list(object(action.source).actions);
  const replaced = withNavigation(object(saved), { action: action.action, destinationId });
  const visit = (value: unknown): unknown => value === saved ? replaced : Array.isArray(value) ? value.map(visit)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)])) : value;
  return withActions(link, visit(list(object(link.source).actions)) as Kiwi[]);
}
