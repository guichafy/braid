import { useLayoutEffect, useRef, type RefObject } from "react";
import { groupOf, keepsState, matchKey, optionsOf, type Motion, type Playback } from "../lib/prototype.ts";
import type { FigNode, PrototypeLink } from "../types";

type Position = { left: number; top: number };
/** The scroll of the page, of the device around it and of each frame, which has its `matchKey`. */
type Visit = Map<string, Position>;

/** Where the next screen opens: at the place it was left, at the place of this one or at the top. */
export function transitionScroll(motion: Motion | null): "last" | "keep" | "top" {
  if (!motion) return "top";
  const { link, by = link, reverse } = motion;
  // The option of the link that left is only for the way there.
  const reset = optionsOf(by).transitionResetScrollPosition === true && !(reverse && by === link);
  if (keepsState(by)) return reset ? "top" : "last";
  return keepsPlace(link) && !reset ? "keep" : "top";
}

/** The rule from before May 2023, where the link that opens a screen also decides the way back. */
export function keepsPlace(link: PrototypeLink): boolean {
  const { transitionPreserveScroll: keep, transitionResetScrollPosition: reset } = optionsOf(link);
  return keep === true && reset !== true;
}

// Inner frames scroll in design units. The device and stage scroll in screen pixels.
export function scrollDelta(layer: Position, viewport: Position, link: PrototypeLink, scale: number, inner: boolean) {
  const { x, y } = optionsOf(link).extraScrollOffset ?? { x: 0, y: 0 };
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

function visitOf(area: HTMLElement, base: HTMLElement, screen: FigNode, scale: number): Visit {
  const device = base.closest<HTMLElement>("[data-device-scroll]");
  return new Map([
    ["page", position(device ?? area, scale)], ...(device ? [["stage", position(area, scale)] as const] : []),
    ...[...base.querySelectorAll<HTMLElement>("[data-prototype-scroll]")].map((frame) => [matchKey(screen, frame.dataset.prototypeScroll!), position(frame)] as const),
  ]);
}

/** Only screens with a matching name share what is of the whole screen. The frames inside them match by themselves. */
const placeIn = (key: string, { name }: FigNode) => (["page", "stage", "[]"].includes(key) ? `${key} ${groupOf(name)}` : key);

export function usePlaybackScroll(stage: RefObject<HTMLDivElement | null>, state: Playback, screen: FigNode | null, scale: number) {
  // The last place of everything that the person scrolled.
  const places = useRef<Visit>(new Map());
  const left = useRef<Visit>(new Map());
  // Only a cancelled drag reuses the exact history array from before the gesture.
  const departures = useRef(new WeakMap<Playback["history"], Visit>());
  const shown = useRef({ step: -1, scale: 1, request: undefined as Playback["scrollTo"], opened: new Map() as Visit });
  // A swap or a new layout changes the layers without opening another screen.
  const drawn = useRef(screen);
  useLayoutEffect(() => { drawn.current = screen; }, [screen]);

  useLayoutEffect(() => {
    const area = stage.current;
    const base = area?.querySelector<HTMLElement>("[data-playing-base]");
    if (!area || !base || !screen || !scale) return;
    const page = base.closest<HTMLElement>("[data-device-scroll]") ?? area;
    const last = shown.current;
    const cancelled = last.step !== state.step && state.motion?.reverse ? departures.current.get(state.history) : undefined;
    let { opened } = last;
    if (last.step !== state.step) {
      const mode = transitionScroll(state.motion);
      const visit = cancelled ?? (mode === "keep" ? left.current : undefined);
      const placeOf = (key: string) => (visit ? visit.get(key) : mode === "last" ? places.current.get(placeIn(key, screen)) : undefined);
      const around = page !== area && placeOf("stage");
      if (page !== area) area.scrollTo(around ? around.left * scale : 0, around ? around.top * scale : 0);
      const place = placeOf("page") ?? { left: Number(base.dataset.scrollX) || 0, top: Number(base.dataset.scrollY) || 0 };
      page.scrollTo(place.left * scale, place.top * scale);
      for (const frame of base.querySelectorAll<HTMLElement>("[data-prototype-scroll]")) {
        const saved = placeOf(matchKey(screen, frame.dataset.prototypeScroll!));
        if (saved) frame.scrollTo(saved.left, saved.top);
      }
      opened = visitOf(area, base, screen, scale);
    } else if (last.scale !== scale) {
      const ratio = scale / last.scale;
      page.scrollTo(page.scrollLeft * ratio, page.scrollTop * ratio);
    }
    if (!cancelled && state.scrollTo && last.request !== state.scrollTo) scrollToLayer(area, state.scrollTo, scale);
    shown.current = { step: state.step, scale, request: state.scrollTo, opened };
  }, [stage, state.step, state.scrollTo, scale]);

  // Capture before React unmounts the old frame, including its nested scrollers.
  return (old: Playback, next: Playback) => {
    const area = stage.current;
    const base = area?.querySelector<HTMLElement>("[data-playing-base]");
    const { step, scale, opened } = shown.current;
    const screen = drawn.current;
    // Only a playback that starts again has another history without a link that led to it.
    const again = !next.motion && next.history !== old.history;
    if (again) places.current.clear();
    if (again || !area || !base || !screen || step !== old.step) return;
    left.current = visitOf(area, base, screen, scale);
    departures.current.set(old.history, left.current);
    // As in Figma, leaving by a link of the older rule remembers nothing.
    if (next.motion && !keepsState(next.motion.by ?? next.motion.link)) return;
    for (const [key, place] of left.current) {
      const from = opened.get(key);
      const moved = !from || [place.left - from.left, place.top - from.top].some((distance) => Math.abs(distance) * scale >= 1);
      // As in Figma, what nobody touched has nothing to share.
      if (moved || places.current.has(placeIn(key, screen))) places.current.set(placeIn(key, screen), place);
    }
  };
}
