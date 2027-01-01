import { isSolid, paintStrokeOutline, visiblePaints } from "../lib/figmaGeometry.ts";
import type { Motion } from "../lib/prototype.ts";
import type { FigNode } from "../types";
import { directionalFrames } from "./motion.ts";

type Layer = HTMLElement | SVGElement;

function layersOf(container: HTMLElement) {
  const layers = new Map<string, Layer>();
  for (const layer of container.querySelectorAll<Layer>("[data-fig-layer]")) {
    layers.set(layer.dataset.figLayer!, layer);
  }
  return layers;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

const isVector = (node: FigNode) => node.nodeType === "VECTOR" || node.nodeType === "BOOLEAN_OPERATION";
/** DomSvgRenderer draws these as SVG shapes. The others are boxes. */
const isShape = (node: FigNode) => node.nodeType === "LINE" || !!node.arc || (isVector(node) && !!node.vectorPaths?.length);

function compatible(a: FigNode, b: FigNode) {
  if (a.nodeType !== b.nodeType || !same(a.text, b.text) || !same(a.arc, b.arc)) return false;
  const vector = isVector(a);
  if (vector && !same(a.vectorPaths, b.vectorPaths)) return false;
  if (a.text && !a.text.autoWidth && a.width !== b.width) return false;
  const [before, after] = [paintStrokeOutline(a).fills, paintStrokeOutline(b).fills];
  if (before === after) return true;
  const from = visiblePaints(before);
  const to = visiblePaints(after);
  if ((vector || a.arc) && from.length !== to.length) return false;
  return (from.every(isSolid) && to.every(isSolid)) || same(from, to);
}

/** As in Figma, a border that only one side has keeps its width and fades. */
const faded = (border: string, other: string) => (border.startsWith("0px ") ? other.replace(/ .*/, " solid transparent") : border);

const key = (node: FigNode) => `${node.nodeType}:${node.name}`;
const properties = [
  ["width", "0px"], ["height", "0px"], ["opacity", "1"],
  ["transform", "none"], ["borderRadius", "0px"], ["backgroundColor", "transparent"],
  ["boxShadow", "none"], ["filter", "none"], ["backdropFilter", "none"],
] as const;

/** The two renderer trees can contain the same IDs. Only the destination receives input. */
export function smartAnimate(
  before: FigNode, after: FigNode, leaving: HTMLElement, entering: HTMLElement,
  timing: { duration: number; easing: string; fill: "both" },
  motion?: Motion,
  /** Where `before` starts and how far layers travel, in design units, when the screen sizes differ. */
  area: { x: number; y: number; width: number; height: number } = { x: 0, y: 0, width: after.width, height: after.height },
): Animation[] {
  leaving.inert = true;
  if (timing.duration <= 0) return [];
  const oldLayers = layersOf(leaving);
  const newLayers = layersOf(entering);
  const animations: Animation[] = [];
  function animate(target: Element, start: Keyframe, end: Keyframe) {
    animations.push(target.animate([start, end], timing));
  }
  function animateChanges(target: Element, start: Keyframe, end: Keyframe) {
    if (!same(start, end)) animate(target, start, end);
  }

  if (!oldLayers.has(before.id) || !newLayers.has(after.id)) {
    animate(leaving, { opacity: 1 }, { opacity: 0 });
    animate(entering, { opacity: 0 }, { opacity: 1 });
    return animations;
  }

  const frames = motion && directionalFrames(motion.link, motion.reverse, area);
  const exit = frames?.leave.map(frame => ({ ...frame, visibility: "visible" }));
  const additive = { ...timing, composite: "add" as const };
  // Only outgoing subtrees override inherited visibility. Keep the foreground screen on top.
  const hidden = { visibility: "hidden", zIndex: frames?.enterOnTop ? 0 : 2 };
  animate(leaving, hidden, hidden);

  function visit(a?: FigNode, b?: FigNode) {
    const from = a && oldLayers.get(a.id);
    const to = b && newLayers.get(b.id);
    if (frames) {
      const fixed = a?.scrollBehavior === "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" ||
        b?.scrollBehavior === "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME";
      if (fixed && from && to) return;
      if (!fixed && (!from || !to)) {
        if (from && exit) animations.push(from.animate(exit, additive));
        if (to) animations.push(to.animate(frames.enter, additive));
        return;
      }
    }
    if (!a || !b || !from || !to || !compatible(a, b)) {
      if (from) animate(from, { visibility: "visible", opacity: a.opacity }, { visibility: "visible", opacity: 0 });
      if (to) animate(to, { opacity: 0 }, { opacity: b.opacity });
      return;
    }

    const start: Keyframe = {};
    const end: Keyframe = {};
    // The renderer puts the root at (0,0). Children already inherit their parent's movement.
    // The outermost layers that move also cross the distance between the two centered screens.
    const outermost = frames ? before.children.includes(a) : a === before;
    const dx = (a === before ? 0 : a.x - b.x) + (outermost ? area.x : 0);
    const dy = (a === before ? 0 : a.y - b.y) + (outermost ? area.y : 0);
    if (dx || dy) {
      const move = [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }];
      // A fixed or sticky layer already uses `translate` to follow the scroll, so the movement adds to it.
      if (to.style.translate) animations.push(to.animate(move, additive));
      else {
        Object.assign(start, move[0]);
        Object.assign(end, move[1]);
      }
    }
    for (const [prop, fallback] of properties) {
      const [old, next] = [from.style[prop], to.style[prop]];
      if (old === next) continue;
      start[prop] = old || fallback;
      end[prop] = next || fallback;
    }
    if (Object.keys(start).length) animate(to, start, end);

    // DomSvgRenderer paints text, shapes and borders inside the positioned layer.
    if (a.text) {
      const oldText = from.querySelector<HTMLElement>(":scope > div.h-full.w-full");
      const newText = to.querySelector<HTMLElement>(":scope > div.h-full.w-full");
      if (oldText && newText && oldText.style.color !== newText.style.color) {
        animate(newText, { color: oldText.style.color }, { color: newText.style.color });
      }
    }
    if (isShape(a)) {
      const animateShapes = (selector: string, read: (shape: Element, other: Element) => Keyframe) => {
        const old = from.querySelectorAll(selector);
        to.querySelectorAll(selector).forEach((shape, index) => {
          if (old[index]) animateChanges(shape, read(old[index], shape), read(shape, old[index]));
        });
      };
      if (!same(paintStrokeOutline(a).fills, paintStrokeOutline(b).fills)) {
        animateShapes(':scope > path[fill]:not([fill="none"])', (path) => ({ fill: path.getAttribute("fill") }));
      }
      animateShapes(":scope > [stroke]", (shape, other) => ({
        stroke: shape.getAttribute("stroke"), strokeWidth: (shape.getAttribute("stroke-width") === "0" ? other : shape).getAttribute("stroke-width"),
      }));
    } else if (!same(a.strokes, b.strokes) || a.strokeWeight !== b.strokeWeight) {
      // A live control has the border on the layer itself.
      const [old, next] = [from, to].map((layer) => layer.querySelector<HTMLElement>(":scope > [data-fig-stroke]") ?? layer);
      const [start, end] = [old, next].map((layer) => layer.style.border || "0px solid transparent");
      animateChanges(next, { border: faded(start, end) }, { border: faded(end, start) });
    }

    visitChildren(a, b);
  }

  // Each parent owns its sibling order, even when names repeat or contain slashes.
  function visitChildren(a: FigNode, b: FigNode) {
    if (!a.children.length && !b.children.length) return;
    const siblings = new Map<string, FigNode[]>();
    for (let i = a.children.length - 1; i >= 0; i--) {
      const child = a.children[i];
      const group = siblings.get(key(child)) ?? [];
      group.push(child);
      siblings.set(key(child), group);
    }
    for (const child of b.children) visit(siblings.get(key(child))?.pop(), child);
    for (const group of siblings.values()) for (const child of group) visit(child);
  }

  if (frames) {
    // The frame fill stays behind both sets of layers, even as the incoming cards move over the old ones.
    const root = newLayers.get(after.id)!;
    const background = root.style.backgroundColor || root.style.backgroundImage;
    if (frames.enterOnTop && background) {
      animate(leaving.parentElement!.parentElement!, { background }, { background });
      animate(root, { background: "transparent" }, { background: "transparent" });
    }
    visitChildren(before, after);
  } else {
    visit(before, after);
  }
  return animations;
}
