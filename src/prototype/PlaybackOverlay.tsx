import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { rgbaToCss } from "../canvas/DomSvgRenderer";
import type { FigNode } from "../types";
import type { Playback } from "../lib/prototype";
import { overlayFrames, overlayPosition } from "./overlay";

type Overlay = Playback["overlays"][number];

export function PlaybackOverlay({ entry, screen, viewport, scale, active, dismiss, children, closing, bindDragAnimations }: {
  entry: Overlay;
  screen: FigNode;
  viewport: { width: number; height: number };
  scale: number;
  active: boolean;
  dismiss: () => void;
  children: ReactNode;
  closing?: () => void;
  bindDragAnimations: (animations: Animation[]) => void;
}) {
  const backdrop = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const color = screen.overlayBackgroundAppearance;
  const position = overlayPosition(screen, viewport, anchor, entry.link);
  const done = useRef(closing);
  done.current = closing;
  useLayoutEffect(() => {
    const root = backdrop.current!;
    if (screen.overlayPositionType === "MANUAL") {
      const source = root.previousElementSibling?.querySelector(`[data-fig-layer="${CSS.escape(entry.layerId)}"]`);
      if (source) {
        const rect = source.getBoundingClientRect();
        const origin = root.getBoundingClientRect();
        setAnchor({ x: (rect.left - origin.left) / scale, y: (rect.top - origin.top) / scale });
      }
    }
  }, [entry, scale, screen.overlayPositionType]);

  useLayoutEffect(() => {
    const motion = overlayFrames(entry.link, !!done.current);
    if (!motion || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      done.current?.();
      return;
    }
    const animation = backdrop.current!.animate(motion.frames, {
      duration: motion.duration, easing: motion.easing, fill: done.current ? "both" : "none",
    });
    animation.onfinish = () => done.current?.();
    bindDragAnimations([animation]);
    return () => animation.cancel();
  }, [entry, !!closing]);

  return (
    <div ref={backdrop} data-overlay-backdrop="" inert={!active}
      className="absolute inset-0 z-10 m-auto overflow-hidden overscroll-contain"
      style={{ width: viewport.width * scale, height: viewport.height * scale,
        backgroundColor: color?.backgroundType === "SOLID_COLOR" && color.backgroundColor
          ? rgbaToCss(color.backgroundColor) : undefined }}
      onClick={(event) => {
        if (event.target === event.currentTarget && screen.overlayBackgroundInteraction === "CLOSE_ON_CLICK_OUTSIDE") dismiss();
      }}>
      <div role="dialog" aria-label={screen.name} tabIndex={-1}
        className="absolute overflow-hidden outline-none" style={{
          left: position.x * scale, top: position.y * scale, width: screen.width * scale, height: screen.height * scale,
        }}>
        {children}
      </div>
    </div>
  );
}
