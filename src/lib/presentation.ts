import type { FigNode, ParsedFigDocument } from "../types";
import { framesIn, SCREEN_ACTIONS } from "./prototype.ts";
import { reachableActions } from "./prototypeState.ts";

/** Swapping a variant, scrolling or going back does not guide anyone through the screens. */
function movesOn(node: FigNode): boolean {
  return node.visible && (!!node.interactions?.some((link) => reachableActions(link).some(({ action }) => SCREEN_ACTIONS.includes(action)))
    || node.children.some(movesOn));
}

/** The visible screens of a page, in order. A component set is a sheet of variants, not a screen. */
export function pageScreens(page: FigNode): FigNode[] {
  return framesIn(page, true).filter((screen) => !screen.isComponentSet);
}

/** Stepping through every frame of a guided page could bypass a condition or reveal a draft. */
export function presentationScreens(doc: Pick<ParsedFigDocument, "pages">, currentId: string): FigNode[] {
  for (const page of doc.pages) {
    const screens = pageScreens(page);
    if (screens.some((screen) => screen.id === currentId)) return screens.some((screen) => screen.flowStart || movesOn(screen)) ? [] : screens;
  }
  return [];
}

type Size = Pick<FigNode, "width" | "height">;
export type PresentationScale = "auto" | "actual" | "width" | "fit";

export function presentationScale(screen: Size, stage: Size, mode: PresentationScale): number {
  if (mode === "actual") return 1;
  const width = stage.width / Math.max(screen.width, 1);
  if (mode === "width") return width;
  if (mode === "auto" && screen.height > screen.width * 2.4) return Math.min(1, width);
  return Math.min(1, width, stage.height / Math.max(screen.height, 1));
}

/**
 * Area that shows both screens of a transition, relative to the destination. The stage centers each
 * screen, so (x, y) is where the origin was. The area never grows past the stage, which would scroll.
 */
export function transitionArea(stage: Size, from: Size, to: Size) {
  const axis = (space: number, before: number, after: number) => {
    const destination = Math.max(0, (space - after) / 2);
    const offset = Math.max(0, (space - before) / 2) - destination;
    const start = Math.min(0, offset);
    return { offset, start, size: Math.max(after, Math.min(offset + before, space - destination)) - start };
  };
  const x = axis(stage.width, from.width, to.width);
  const y = axis(stage.height, from.height, to.height);
  return { left: x.start, top: y.start, width: x.size, height: y.size, x: x.offset, y: y.offset };
}
