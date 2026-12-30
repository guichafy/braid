import type { FigNode } from "../types";
import { measureInBrowser, nativeLayout, savedTextLayout } from "../lib/textLayout.ts";

export type Device = Pick<FigNode, "width" | "height">;
export type PresentationBox = [x: number, y: number, width: number, height: number];
export type PresentationLayer = Pick<FigNode, "x" | "y" | "width" | "height" | "autoLayout" | "grid"> & {
  depth: number;
  absolute: boolean;
};

function constrain(rule: string | undefined, start: number, size: number, before: number, after: number) {
  const delta = after - before;
  if (!delta) return [start, size];
  switch (rule) {
    case "MAX": return [start + delta, size];
    case "CENTER": return [start + delta / 2, size];
    case "STRETCH": return [start, Math.max(1, size + delta)];
    case "SCALE": if (before > 0) return [start * after / before, size * after / before];
  }
  return [start, size];
}

/** Apply constraints both on device resize and when Taffy changes a parent (e.g. FILL). */
function resizeScreen(screen: FigNode, device: Device | null, changed: boolean, boxes?: PresentationBox[]) {
  const layers: PresentationLayer[] = [];
  let index = 0;
  let tooLarge = false;
  function visit(node: FigNode, depth: number, parent?: FigNode, resized?: Device): FigNode {
    if (!node.visible || tooLarge) return node;
    // Match the IPC budget before measuring text or serializing the tree.
    if (depth > 32 || layers.length >= 4096) {
      tooLarge = true;
      return node;
    }
    let { x, y, width, height, autoLayout } = node;
    if (boxes) [x, y, width, height] = boxes[index++];
    const absolute = node.layoutPositioning === "ABSOLUTE";
    if (!parent && device) {
      width = device.width;
      height = Math.max(height, screen.height, device.height);
      if (autoLayout) {
        const axis = autoLayout.mode === "VERTICAL" ? "counterSizing" : "primarySizing";
        autoLayout = { ...autoLayout, [axis]: "FIXED" };
      }
    } else if (parent && resized && (!parent.autoLayout || absolute)) {
      [x, width] = constrain(node.constraints?.horizontal, x, width, parent.width, resized.width);
      [y, height] = constrain(node.constraints?.vertical, y, height, parent.height, resized.height);
    }
    const text = node.text;
    // shortcut: long text keeps its box without cached metrics, use native batches if needed.
    if (text && (changed || width !== node.width) && (text.characters.length <= 4096 || nativeLayout(text, width))) {
      const lines = savedTextLayout(text, width, measureInBrowser);
      if (text.autoWidth) width = lines.reduce((max, line) => Math.max(max, line.width), 1);
      const rows = Math.min(lines.length, text.maxLines ?? Infinity);
      height = Math.max(height, rows * (text.lineHeight ?? text.fontSize * 1.21));
    }
    const size = { width, height };
    if (!boxes) layers.push({ depth, x, y, width, height, autoLayout, grid: node.grid, absolute });
    const children = node.children.map((child) => visit(child, depth + 1, node, size));
    if (x === node.x && y === node.y && width === node.width && height === node.height &&
        children.every((child, i) => child === node.children[i])) return node;
    return { ...node, x, y, width, height, children };
  }
  const prepared = visit(screen, 0);
  if (tooLarge) return { screen, layers: [], error: "A tela é grande demais para recalcular o layout." };
  return { screen: prepared, layers: layers.some((layer) => layer.autoLayout) ? layers : [], error: null };
}

export function preparePresentation(screen: FigNode, device: Device | null, changed: boolean) {
  if (!device && !changed) return { screen, layers: [], error: null };
  return resizeScreen(screen, device, changed);
}

/** The IPC returns boxes in the same visible preorder, including swapped instances. */
export function applyPresentationBoxes(screen: FigNode, boxes: PresentationBox[], device: Device | null) {
  return resizeScreen(screen, device, false, boxes).screen;
}
