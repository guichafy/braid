import { transitionFrames } from "../lib/prototype.ts";
import { directionalFrames } from "./motion.ts";
import type { FigNode, PrototypeLink } from "../types";

type Point = { x: number; y: number };

export function overlayPosition(frame: FigNode, viewport: Pick<FigNode, "width" | "height">,
  anchor: Point | null, link: PrototypeLink): Point {
  const position = frame.overlayPositionType ?? "CENTER";
  if (position === "MANUAL") {
    const source = link.source as { actions?: { overlayRelativePosition?: Point }[] } | undefined;
    const { x, y } = source?.actions?.[0]?.overlayRelativePosition ?? { x: 0, y: 0 };
    return {
      x: (anchor?.x ?? 0) + (Number.isFinite(x) ? x : 0),
      y: (anchor?.y ?? 0) + (Number.isFinite(y) ? y : 0),
    };
  }
  const right = viewport.width - frame.width;
  const bottom = viewport.height - frame.height;
  return {
    x: position.endsWith("LEFT") ? 0 : position.endsWith("RIGHT") ? right : right / 2,
    y: position.startsWith("TOP") ? 0 : position.startsWith("BOTTOM") ? bottom : bottom / 2,
  };
}

/** Motion of the dialog alone. It crosses the viewport, in rendered pixels, instead of its own size. */
export function overlayFrames(link: PrototypeLink, closing: boolean, viewport: Pick<FigNode, "width" | "height">) {
  const transition = link.transition.replace(/^(MOVE|SLIDE)_OUT_TO_/, "$1_FROM_");
  const motion = transitionFrames({ ...link, transition }, false);
  if (!motion) return null;
  const enter = directionalFrames({ ...link, transition }, false, viewport)?.enter ?? motion.enter;
  return { frames: closing ? enter.reverse() : enter, duration: motion.duration, easing: motion.easing };
}
