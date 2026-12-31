import type { CSSProperties } from "react";
import type { FigNode } from "../types";

/** Where a layer sits inside its scrolling frame. */
export interface ScrollArea {
  /** Origin of the layer's parent in the scrolled content. */
  x: number;
  y: number;
  horizontal: boolean;
  vertical: boolean;
  /** Size of the parent when it is not the scrolling frame itself. Sticky layers stop at its end. */
  width?: number;
  height?: number;
}

export function scrolls(node: FigNode): boolean {
  return !!node.scrollDirection && node.scrollDirection !== "NONE";
}

/** Fixed and sticky layers that follow this frame's scroll, not that of a scrolling frame inside it. */
export function hasPinnedLayers(node: FigNode): boolean {
  return node.children.some((child) => (!!child.scrollBehavior && child.scrollBehavior !== "SCROLLS")
    || (!scrolls(child) && hasPinnedLayers(child)));
}

/** PrototypeScroll updates the variables, so scrolling does not render the scene again. */
export function pinnedStyle(node: FigNode, area: ScrollArea | undefined): CSSProperties | undefined {
  if (!area) return;
  if (node.scrollBehavior === "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME") return { translate: "var(--scroll-x) var(--scroll-y)", zIndex: 2 };
  if (node.scrollBehavior !== "STICKY_SCROLLS") return;
  const axis = (active: boolean, variable: string, start: number, room?: number) => {
    if (!active) return "0px";
    const travel = `calc(var(${variable}) - ${start}px)`;
    return room === undefined ? `max(0px, ${travel})` : `clamp(0px, ${travel}, ${Math.max(0, room)}px)`;
  };
  const x = axis(area.horizontal, "--scroll-x", area.x + node.x, area.width === undefined ? undefined : area.width - node.x - node.width);
  const y = axis(area.vertical, "--scroll-y", area.y + node.y, area.height === undefined ? undefined : area.height - node.y - node.height);
  return { translate: `${x} ${y}`, zIndex: 1 };
}
