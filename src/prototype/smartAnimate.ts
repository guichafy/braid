import { isSolid, visiblePaints } from "../lib/figmaGeometry.ts";
import type { FigNode } from "../types";

type Layer = HTMLElement | SVGElement;

function layersOf(container: HTMLElement) {
  const layers = new Map<string, Layer>();
  for (const layer of container.querySelectorAll<Layer>("[data-fig-layer]")) {
    layers.set(layer.dataset.figLayer!, layer);
  }
  return layers;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function compatible(a: FigNode, b: FigNode) {
  if (a.nodeType !== b.nodeType || !same(a.text, b.text) || !same(a.vectorPaths, b.vectorPaths) || !same(a.arc, b.arc)) return false;
  if (a.text && !a.text.autoWidth && a.width !== b.width) return false;
  if (a.fills === b.fills) return true;
  const from = visiblePaints(a.fills);
  const to = visiblePaints(b.fills);
  if ((a.vectorPaths?.length || a.arc) && from.length !== to.length) return false;
  return (from.length <= 1 && to.length <= 1 && from.every(isSolid) && to.every(isSolid)) || same(from, to);
}

const key = (node: FigNode) => `${node.nodeType}:${node.name}`;
const properties = [
  ["width", "0px"], ["height", "0px"], ["opacity", "1"],
  ["transform", "none"], ["borderRadius", "0px"], ["backgroundColor", "transparent"],
] as const;

/** The two renderer trees can contain the same IDs. Only the destination receives input. */
export function smartAnimate(
  before: FigNode, after: FigNode, leaving: HTMLElement, entering: HTMLElement,
  timing: { duration: number; easing: string; fill: "both" },
): Animation[] {
  leaving.inert = true;
  if (timing.duration <= 0) return [];
  const oldLayers = layersOf(leaving);
  const newLayers = layersOf(entering);
  const animations: Animation[] = [];
  function animate(target: Element, start: Keyframe, end: Keyframe) {
    animations.push(target.animate([start, end], timing));
  }

  if (!oldLayers.has(before.id) || !newLayers.has(after.id)) {
    animate(leaving, { opacity: 1 }, { opacity: 0 });
    animate(entering, { opacity: 0 }, { opacity: 1 });
    return animations;
  }

  // Bring only outgoing subtrees above the new background by overriding inherited visibility.
  const hidden = { visibility: "hidden", zIndex: 2 };
  animate(leaving, hidden, hidden);

  function visit(a?: FigNode, b?: FigNode) {
    const from = a && oldLayers.get(a.id);
    const to = b && newLayers.get(b.id);
    if (!a || !b || !from || !to || !compatible(a, b)) {
      if (from) animate(from, { visibility: "visible", opacity: a.opacity }, { visibility: "visible", opacity: 0 });
      if (to) animate(to, { opacity: 0 }, { opacity: b.opacity });
      return;
    }

    const start: Keyframe = {};
    const end: Keyframe = {};
    // The renderer puts the root at (0,0). Children already inherit their parent's movement.
    if (a !== before && (a.x !== b.x || a.y !== b.y)) {
      start.translate = `${a.x - b.x}px ${a.y - b.y}px`;
      end.translate = "0px 0px";
    }
    for (const [prop, fallback] of properties) {
      if (from.style[prop] === to.style[prop]) continue;
      start[prop] = from.style[prop] || fallback;
      end[prop] = to.style[prop] || fallback;
    }
    if (Object.keys(start).length) animate(to, start, end);

    // DomSvgRenderer paints text and paths inside the positioned layer.
    if (a.text) {
      const oldText = from.querySelector<HTMLElement>(":scope > div.h-full.w-full");
      const newText = to.querySelector<HTMLElement>(":scope > div.h-full.w-full");
      if (oldText && newText && oldText.style.color !== newText.style.color) {
        animate(newText, { color: oldText.style.color }, { color: newText.style.color });
      }
    } else if ((a.vectorPaths?.length || a.arc) && !same(a.fills, b.fills)) {
      const selector = ':scope > path[fill]:not([fill="none"])';
      const oldPaths = from.querySelectorAll(selector);
      to.querySelectorAll(selector).forEach((path, index) => {
        const fill = oldPaths[index]?.getAttribute("fill");
        const next = path.getAttribute("fill");
        if (fill && next && fill !== next) animate(path, { fill }, { fill: next });
      });
    }

    // Each parent owns its sibling order, even when names repeat or contain slashes.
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

  visit(before, after);
  return animations;
}
