import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Motion, Playback } from "../lib/prototype";
import type { PrototypeLink } from "../types";

type Position = { left: number; top: number };
type Visit = { page: Position; stage?: Position; frames: Map<string, Position> };

function actionOf(link: PrototypeLink) {
  const source = link.source as { actions?: {
    transitionPreserveScroll?: boolean;
    transitionResetScrollPosition?: boolean;
    extraScrollOffset?: { x: number; y: number };
  }[] } | null;
  return source?.actions?.[0];
}

export function transitionScroll(motion: Motion | null) {
  if (!motion) return "reset";
  const action = actionOf(motion.link);
  if (action?.transitionResetScrollPosition === true) return "reset";
  if (motion.reverse) return "restore";
  return action?.transitionPreserveScroll === true ? "preserve" : "reset";
}

// Inner frames scroll in design units. The device and stage scroll in screen pixels.
export function scrollDelta(layer: Position, viewport: Position, link: PrototypeLink, scale: number, inner: boolean) {
  const { x, y } = actionOf(link)?.extraScrollOffset ?? { x: 0, y: 0 };
  const unit = inner ? scale : 1;
  return {
    left: (layer.left - viewport.left + (Number.isFinite(x) ? x * scale : 0)) / unit,
    top: (layer.top - viewport.top + (Number.isFinite(y) ? y * scale : 0)) / unit,
  };
}

// Only the innermost scroller aligns the layer. Ancestors just reveal it.
function reveal(start: number, size: number, viewport: number) {
  return start < 0 ? start : Math.max(0, start + Math.min(size, viewport) - viewport);
}

function scrollToLayer(stage: HTMLElement, request: NonNullable<Playback["scrollTo"]>, scale: number) {
  const active = stage.querySelector<HTMLElement>("[data-playing]");
  const target = active?.querySelector<HTMLElement>(`[data-fig-layer="${CSS.escape(request.layerId)}"]`);
  if (!active || !target) return;
  const { link } = request;
  const animate = link.durationMs > 0 && link.transition !== "INSTANT_TRANSITION" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const layer = target.getBoundingClientRect();
  let { left, top } = layer;
  let alignX = true, alignY = true;
  for (let area = target.parentElement; area; area = area.parentElement) {
    const inner = area.hasAttribute("data-prototype-scroll");
    if (area.hasAttribute("data-overlay-backdrop")) break;
    if (!inner && area !== stage && !area.hasAttribute("data-device-scroll")) continue;
    const rect = area.getBoundingClientRect();
    const offset = scrollDelta(layer, rect, link, scale, inner);
    const unit = inner ? scale : 1;
    const style = getComputedStyle(area);
    // Predict the clamped position because smooth scrolling finishes asynchronously.
    let dx = 0, dy = 0;
    if (style.overflowX !== "hidden" && area.scrollWidth > area.clientWidth) {
      const delta = alignX ? offset.left : reveal(left - rect.left, layer.width, rect.width) / unit;
      dx = Math.max(-area.scrollLeft, Math.min(delta, area.scrollWidth - area.clientWidth - area.scrollLeft));
      left -= dx * unit;
      alignX = false;
    }
    if (style.overflowY !== "hidden" && area.scrollHeight > area.clientHeight) {
      const delta = alignY ? offset.top : reveal(top - rect.top, layer.height, rect.height) / unit;
      dy = Math.max(-area.scrollTop, Math.min(delta, area.scrollHeight - area.clientHeight - area.scrollTop));
      top -= dy * unit;
      alignY = false;
    }
    if (dx || dy) area.scrollBy({ left: dx, top: dy, behavior: animate ? "smooth" : "instant" });
    if (area === stage) break;
  }
}

const position = (area: HTMLElement, scale = 1): Position =>
  ({ left: area.scrollLeft / scale, top: area.scrollTop / scale });

export function usePlaybackScroll(stage: RefObject<HTMLDivElement | null>, state: Playback, scale: number) {
  const visits = useRef<Visit[]>([]);
  // Only a cancelled drag reuses the exact history array from before the gesture.
  const departures = useRef(new WeakMap<Playback["history"], Visit>());
  const shown = useRef({ step: -1, scale: 1, request: undefined as Playback["scrollTo"] });

  useLayoutEffect(() => {
    const area = stage.current;
    const base = area?.querySelector<HTMLElement>("[data-playing-base]");
    if (!area || !base || !scale) return;
    const page = base.closest<HTMLElement>("[data-device-scroll]") ?? area;
    const last = shown.current;
    const cancelled = last.step !== state.step && state.motion?.reverse ? departures.current.get(state.history) : undefined;
    if (last.step !== state.step) {
      const mode = transitionScroll(state.motion);
      const depth = state.history.length;
      const visit = mode === "reset" ? undefined : cancelled ?? visits.current[mode === "restore" ? depth : depth - 1];
      visits.current.length = depth;
      if (page !== area) area.scrollTo((visit?.stage?.left ?? 0) * scale, (visit?.stage?.top ?? 0) * scale);
      const left = visit?.page.left ?? (Number(base.dataset.scrollX) || 0);
      const top = visit?.page.top ?? (Number(base.dataset.scrollY) || 0);
      page.scrollTo(left * scale, top * scale);
      if (visit) for (const frame of base.querySelectorAll<HTMLElement>("[data-prototype-scroll]")) {
        const saved = visit.frames.get(frame.dataset.prototypeScroll!);
        if (saved) frame.scrollTo(saved.left, saved.top);
      }
    } else if (last.scale !== scale) {
      const ratio = scale / last.scale;
      page.scrollTo(page.scrollLeft * ratio, page.scrollTop * ratio);
    }
    if (!cancelled && state.scrollTo && last.request !== state.scrollTo) scrollToLayer(area, state.scrollTo, scale);
    shown.current = { step: state.step, scale, request: state.scrollTo };
  }, [stage, state.step, state.scrollTo, scale]);

  // Capture before React unmounts the old frame, including its nested scrollers.
  return (old: Playback) => {
    const area = stage.current;
    const base = area?.querySelector<HTMLElement>("[data-playing-base]");
    if (!area || !base || shown.current.step !== old.step) return;
    const device = base.closest<HTMLElement>("[data-device-scroll]");
    const frames = new Map<string, Position>();
    for (const frame of base.querySelectorAll<HTMLElement>("[data-prototype-scroll]")) {
      frames.set(frame.dataset.prototypeScroll!, position(frame));
    }
    visits.current[old.history.length] = {
      page: position(device ?? area, shown.current.scale),
      stage: device ? position(area, shown.current.scale) : undefined,
      frames,
    };
    departures.current.set(old.history, visits.current[old.history.length]);
  };
}
