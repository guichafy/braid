import type { FigNode } from "../types";
import { measureInBrowser, nativeLayout, savedTextLayout } from "../lib/textLayout.ts";

export type Device = Pick<FigNode, "width" | "height">;

/** The same limit as `MAX_DEVICE`, for the device saved in the page. */
export const MAX_DEVICE_SIDE = 16384;

/** A side typed by the person, or null outside the limits. */
export function deviceSide(text: string): number | null {
  const side = Number(text);
  return side >= 1 && side <= MAX_DEVICE_SIDE ? side : null;
}

export const turned = ({ width, height }: Device): Device => ({ width: height, height: width });

/** Device saved in the page. Its name comes from the Figma preset, such as `APPLE_IPHONE_11_PRO`. */
export function fileDevice(page: Pick<FigNode, "presentation"> | undefined) {
  const device = page?.presentation?.device;
  if (!device) return null;
  const name = device.preset?.toLowerCase().split("_").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ")
    .replace(/\bIp(?=hone|ad)/, "iP") ?? (device.type === "PRESENTATION" ? "Apresentação" : "Personalizado");
  // Nothing in the file tells whether the size was saved already turned. A phone or a tablet on its side is landscape either way.
  const { width, height } = device.rotation === "CCW_90" && device.height > device.width ? turned(device) : device;
  return { id: "file", label: `Do arquivo · ${name}`, width, height };
}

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
function resizeScreen(screen: FigNode, device: Device | null, changed: boolean, viewport: boolean, boxes?: PresentationBox[]) {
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
      height = viewport ? device.height : Math.max(height, device.height);
      if (autoLayout) {
        const vertical = autoLayout.mode === "VERTICAL";
        autoLayout = { ...autoLayout };
        if (!vertical || viewport) autoLayout.primarySizing = "FIXED";
        if (vertical || viewport) autoLayout.counterSizing = "FIXED";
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
  // A screen that scrolls its own overflow is the viewport. The device scrolls any other taller one.
  // Less than a pixel is only rounding.
  const viewport = (screen.scrollDirection === "VERTICAL" || screen.scrollDirection === "BOTH")
    && screen.children.some((child) => child.visible && child.y + child.height - screen.height >= 1);
  if (!device && !changed) return { screen, layers: [], error: null, viewport };
  return { ...resizeScreen(screen, device, changed, viewport), viewport };
}

/** Whether the boxes of a screen fit another copy of it, which can differ in anything but its visible layers. */
export function sameLayers(a: FigNode, b: FigNode): boolean {
  return a.id === b.id && a.visible === b.visible
    && (!a.visible || (a.children.length === b.children.length && a.children.every((child, i) => sameLayers(child, b.children[i]))));
}

/** The IPC returns boxes in the same visible preorder, including swapped instances. */
export function applyPresentationBoxes(screen: FigNode, boxes: PresentationBox[], device: Device | null, viewport: boolean) {
  return resizeScreen(screen, device, false, viewport, boxes).screen;
}
