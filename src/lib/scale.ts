import type { FigNode } from "../types";

/** How much an instance enlarges what comes from its component, after the scale tool of Figma. */
export const scaleOf = (node: FigNode): number => (node.nodeType === "INSTANCE" && node.instanceRef?.scaleFactor) || 1;

/** A layer of a component and the ones inside it, as an instance with this scale shows them. `src-tauri/src/figma/scale.rs` does the same. */
export function enlarged(node: FigNode, scale: number): FigNode {
  if (scale === 1) return node;
  const all = <T extends object>(values: T, keys: (keyof T)[]): T =>
    ({ ...values, ...Object.fromEntries(keys.map((key) => [key, (values[key] as number) * scale])) });
  const { cornerRadii, autoLayout, grid, text } = node;
  const fontSize = (text?.fontSize ?? 0) * scale;
  const pixels = (value: number | null, ratio?: number) => (ratio == null ? value && value * scale : Math.round(ratio * fontSize * 100) / 100);
  const tracks = (list: NonNullable<FigNode["grid"]>["columns"]) => list.map((track) => (track.kind === "FIXED" ? all(track, ["value"]) : track));
  return {
    ...all(node, ["x", "y", "width", "height", "cornerRadius", "strokeWeight"]),
    cornerRadii: cornerRadii && (cornerRadii.map((value) => value * scale) as [number, number, number, number]),
    effects: node.effects.map((effect) => all(effect, ["radius", "offsetX", "offsetY", "spread"])),
    autoLayout: autoLayout && all(autoLayout, ["spacing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"]),
    grid: grid && { ...all(grid, ["columnGap", "rowGap"]), columns: tracks(grid.columns), rows: tracks(grid.rows) },
    text: text && {
      ...text, fontSize, lineHeight: pixels(text.lineHeight, text.lineHeightRatio), letterSpacing: pixels(text.letterSpacing, text.letterSpacingRatio),
      styledSegments: text.styledSegments?.map((part) => ({ ...part, fontSize: part.fontSize && part.fontSize * scale })),
    },
    vectorPaths: node.vectorPaths?.map((path) => ({ ...path, data: path.data.replace(/-?\d*\.?\d+/g, (number) => String(Math.round(Number(number) * scale * 1e3) / 1e3)) })),
    children: node.children.map((child) => enlarged(child, scale)),
  };
}
