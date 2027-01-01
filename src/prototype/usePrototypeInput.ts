import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { completesDrag, FLICK_WINDOW, layerTrail, screenDisplacement } from "../lib/interactive";
import { usesSmartAnimate } from "./motion";
import { afterSwap, dragFrom, fire, fireAt, fireKey, newLink, releaseHeld, shownScreen, timersOf, type Playback } from "../lib/prototype";
import type { ParsedFigDocument } from "../types";

/** A smaller movement while pressing is still a click. */
const DRAG_DISTANCE = 8;

function liveControl(target: EventTarget | null) {
  return target instanceof Element && !!target.closest("[data-live-control]");
}

const idOf = (layer: Element) => layer.getAttribute("data-fig-layer")!;

/** The layers from the screen to the one of an element. */
function around(target: EventTarget | null): Element[] {
  const layers: Element[] = [];
  let layer = target instanceof Element ? target.closest("[data-fig-layer]") : null;
  while (layer) {
    layers.unshift(layer);
    layer = layer.parentElement?.closest("[data-fig-layer]") ?? null;
  }
  return layers;
}

const pathOf = (target: EventTarget | null) => around(target).map(idOf);

/**
 * Every layer under the pointer, from the screen to the one on top, with the layers around each one. As in Figma, a gesture
 * belongs to the highest layer that has a link for it, so what covers that layer does not matter.
 */
function layersAt({ target, clientX, clientY }: { target: EventTarget | null; clientX: number; clientY: number }): Element[] {
  const active = target instanceof Element && target.closest("[data-playing]");
  const hits = active ? document.elementsFromPoint(clientX, clientY).filter((hit) => active.contains(hit)) : [];
  return hits.includes(target as Element) ? [...new Set(hits.reverse().flatMap(around))] : around(target);
}

interface Drag {
  before: Playback;
  stage: HTMLElement;
  focusId: string | null;
  axis: "x" | "y";
  distance: number;
  followPointer: boolean;
  progress: number;
  animations: Animation[];
}

function dragDistance(stage: HTMLElement, path: string[], doc: ParsedFigDocument, before: Playback, next: Playback, axis: "x" | "y") {
  const dimension = axis === "x" ? "width" : "height";
  let id = next.swaps !== before.swaps ? next.fade?.hostId : undefined;
  if (!id) {
    const screen = shownScreen(doc, before);
    const trail = screen ? path.map((layer) => layerTrail(screen, layer)).reverse()
      .find((found) => found.at(-1)?.interactions?.some(link => link.trigger === "DRAG")) ?? [] : [];
    id = trail.at(-1)?.id;
    if (screen && trail.length > 1 && next.step !== before.step && next.motion && usesSmartAnimate(next.motion.link)) {
      const destination = shownScreen(doc, next);
      const travel = destination && screenDisplacement(trail, destination)?.[axis];
      const root = stage.querySelector("[data-playing] [data-fig-layer]");
      if (travel && root && screen[dimension] > 0) {
        const scale = root.getBoundingClientRect()[dimension] / screen[dimension];
        return { size: Math.abs(travel) * scale, followPointer: true };
      }
    }
  }
  const layer = id && stage.querySelector(`[data-playing] [data-fig-layer="${CSS.escape(id)}"]`);
  return { size: (layer || stage).getBoundingClientRect()[dimension], followPointer: false };
}

function seek(drag: Drag) {
  for (const animation of drag.animations) {
    if (animation.effect) animation.currentTime = drag.progress * Number(animation.effect.getComputedTiming().endTime);
  }
}

interface Press {
  pointerId: number;
  path: string[];
  x: number;
  y: number;
  drag?: Drag;
  /** Pointer positions just before now, to tell a flick from a slow drag. */
  moves: { x: number; y: number; time: number }[];
  /** The press itself did something, so releasing outside a click is not a miss. */
  acted: boolean;
}

/**
 * Turns the pointer, the keyboard and the clock into prototype triggers. `apply` runs a change over
 * the latest playback and tells whether it did something. Clicks come from the pointer events because
 * a variant shown while pressing removes the pressed element, and the browser would not send the click.
 */
export function usePrototypeInput(doc: ParsedFigDocument, state: Playback, transitioning: boolean,
  apply: (change: (old: Playback) => Playback) => boolean, onMiss: () => void) {
  const hovered = useRef<string[]>([]);
  const under = useRef<string[]>([]);
  const pointer = useRef({ x: NaN, y: NaN });
  const press = useRef<Press | null>(null);
  /** Animations of a released drag on the way back. Input waits for them, and a new press ends them. */
  const returning = useRef<Animation[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const restoreFocus = useRef<Drag | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // The keyboard and the clock change the screen under a still pointer. If it comes back, its layers are new to the pointer.
  // A drag that returns never left them. This effect needs `restoreFocus`, which the next one clears.
  useLayoutEffect(() => {
    if (!press.current?.drag && !restoreFocus.current) hovered.current = [];
  }, [state.step]);

  useLayoutEffect(() => {
    const drag = restoreFocus.current;
    if (!drag) return;
    restoreFocus.current = null;
    const target = drag.focusId && drag.stage.querySelector<HTMLElement>(`[data-playing] [data-fig-layer="${CSS.escape(drag.focusId)}"][tabindex]`);
    (target || drag.stage).focus({ preventScroll: true });
  }, [state]);

  const fireTimer = useEffectEvent((layerId: string) => apply((old) => fireAt(old, doc, layerId, "AFTER_TIMEOUT")));
  useLayoutEffect(() => {
    const due = dragging ? [] : timersOf(state, doc);
    for (const [key, timer] of timers.current) {
      if (due.some((item) => item.key === key)) continue;
      clearTimeout(timer);
      timers.current.delete(key);
    }
    // Preserve unrelated deadlines, but start new waits only when the destination has settled.
    if (transitioning) return;
    for (const { key, layerId, delay } of due) {
      if (timers.current.has(key)) continue;
      timers.current.set(key, setTimeout(() => fireTimer(layerId), delay));
    }
  }, [state, doc, dragging, transitioning]);
  useLayoutEffect(() => () => {
    timers.current.forEach(clearTimeout);
    timers.current.clear();
  }, []);

  const hover = (layers: string[]) => {
    if (layers.join() === under.current.join() && hovered.current.length) return;
    under.current = layers;
    apply((old) => {
      const [before, now] = [hovered.current, layers];
      hovered.current = now;
      let next = releaseHeld(old, doc, "ON_HOVER", now);
      for (const id of before.filter((item) => !now.includes(item)).reverse()) next = fireAt(next, doc, id, "MOUSE_LEAVE");
      const enter = (from: Playback, id: string) => fireAt(fireAt(from, doc, id, "MOUSE_ENTER"), doc, id, "ON_HOVER");
      // Only the highest layer can open or close something, after the others have their variants. The first try is not recorded.
      let opener = "";
      for (const id of now.filter((item) => !before.includes(item))) {
        const tried = enter({ ...next, record: undefined }, id);
        if (tried.step === next.step && tried.overlayStep === next.overlayStep && tried.overlays.length === next.overlays.length) next = enter(next, id);
        else opener = id;
      }
      return opener ? enter(next, opener) : next;
    });
  };

  const moveDrag = (pressed: Press, stage: HTMLElement, gesture: { x: number; y: number }) => {
    if (!pressed.drag) {
      if (Math.hypot(gesture.x, gesture.y) < DRAG_DISTANCE) return false;
      apply((old) => {
        const next = dragFrom(old, doc, pressed.path, gesture);
        if (next === old) return old;
        const axis = Math.abs(gesture.x) >= Math.abs(gesture.y) ? "x" : "y";
        const { size, followPointer } = dragDistance(stage, pressed.path, doc, old, next, axis);
        pressed.drag = {
          before: old, stage, focusId: document.activeElement?.getAttribute("data-fig-layer") ?? null,
          axis, followPointer, distance: Math.sign(gesture[axis]) * Math.max(1, size), progress: 0, animations: [],
        };
        return next;
      });
      if (!pressed.drag) return false;
      stage.setPointerCapture(pressed.pointerId);
      setDragging(true);
    }
    const drag = pressed.drag;
    drag.progress = Math.min(1, Math.max(0, gesture[drag.axis] / drag.distance));
    seek(drag);
    return true;
  };

  const restore = (old: Playback, drag: Drag): Playback => {
    const before = releaseHeld(drag.before, doc, "ON_PRESS");
    // An instant return restores the visit's saved scroll without replaying the old transition.
    if (old.step !== before.step) return {
      ...before, step: old.step + 1, motion: { from: old.current, reverse: true, link: newLink(before.current) },
    };
    return { ...before, fade: null, swaps: old.swaps === before.swaps ? before.swaps : old.swaps + 1 };
  };

  const snapBack = (drag: Drag) => {
    let released: Playback | undefined;
    apply((old) => released = old);
    const settle = () => {
      returning.current = null;
      setDragging(false);
    };
    for (const animation of drag.animations) {
      // The player must not settle on the destination, and the first frame holds until the restore renders.
      animation.onfinish = null;
      animation.effect?.updateTiming({ fill: "both" });
      animation.playbackRate = -1;
      // Playing backwards from zero would start again from the end.
      if (drag.progress > 0) animation.play();
      else animation.finish();
    }
    returning.current = drag.animations;
    Promise.all(drag.animations.map((animation) => animation.finished)).then(() => {
      settle();
      apply((old) => {
        // Restarting or stepping from the toolbar wins over the return.
        if (old !== released) return old;
        restoreFocus.current = drag;
        return restore(old, drag);
      });
      // Leaving the stage was ignored on the way back.
      if (Number.isNaN(pointer.current.x)) hover([]);
    }, settle);
  };

  const release = (path: string[], cancelled: boolean, time = 0) => {
    const pressed = press.current;
    press.current = null;
    if (!pressed) return;
    const { drag } = pressed;
    if (drag) {
      if (drag.stage.hasPointerCapture(pressed.pointerId)) drag.stage.releasePointerCapture(pressed.pointerId);
      if (!cancelled && !completesDrag(drag.progress, drag.distance,
        pressed.moves.map((move) => ({ at: move[drag.axis], time: move.time })), time)) return snapBack(drag);
      setDragging(false);
      for (const animation of drag.animations) {
        if (cancelled) animation.cancel();
        else if (drag.progress === 1) animation.finish();
        else animation.play();
      }
      if (cancelled) restoreFocus.current = drag;
    }
    const acted = apply((old) => {
      if (cancelled && drag) return restore(old, drag);
      let next = cancelled ? old : fire(old, doc, path, "MOUSE_UP");
      const held = next.held.find((item) => item.link.trigger === "ON_PRESS");
      next = releaseHeld(next, doc, "ON_PRESS");
      if (cancelled || drag) return next;
      // A hover swap can move the click to a child of the same knob between down and up.
      const down = [...pressed.path].reverse().find((id) => !path.includes(id));
      if (down && next.held.some(item => item.link.trigger === "ON_HOVER" && item.hostId === next.fade?.hostId)) {
        const replacement = afterSwap(next, doc, down);
        if (replacement && path.includes(replacement)) return fire(next, doc, path, "ON_CLICK");
      }
      // As in the browser, a click belongs to the layers that got both the press and the release.
      const clicked = held && path.includes(held.hostId) ? pressed.path : pressed.path.filter((id) => path.includes(id));
      return fire(next, doc, clicked, "ON_CLICK");
    });
    if (!acted && !pressed.acted && !drag && !cancelled && path.length) onMiss();
  };
  /** Whether the key belongs to the prototype, even when it changes nothing. A held key runs its link once. */
  const pressKey = (event: KeyboardEvent): boolean => {
    const waiting = event.repeat || !!returning.current || !!press.current?.drag;
    let taken = false;
    apply((old) => {
      // While it waits, the key only tells whether it is taken.
      const next = fireKey(waiting ? { ...old, record: undefined } : old, doc, event);
      taken = !!next;
      return waiting ? old : next ?? old;
    });
    return taken;
  };
  const latestRelease = useRef(release);
  latestRelease.current = release;

  useEffect(() => {
    // The button may be released outside the prototype.
    const up = (event: globalThis.PointerEvent) => {
      if (event.pointerId === press.current?.pointerId) latestRelease.current(layersAt(event).map(idOf), event.type === "pointercancel", event.timeStamp);
    };
    const cancel = () => latestRelease.current([], true);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", cancel);
    return () => {
      press.current?.drag?.animations.forEach((animation) => animation.cancel());
      press.current = null;
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", cancel);
    };
  }, []);

  return {
    bindDragAnimations(animations: Animation[]) {
      // An overlay remounted by pointer cancellation is already at its destination.
      if (restoreFocus.current) {
        for (const animation of animations) animation.finish();
        return;
      }
      const drag = press.current?.drag;
      if (!drag) return;
      for (const animation of animations) {
        animation.pause();
        if (drag.followPointer) animation.effect?.updateTiming({ easing: "linear" });
      }
      drag.animations.push(...animations);
      seek(drag);
    },
    pressKey,
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const { clientX: x, clientY: y } = event;
      const pressed = press.current;
      if (pressed && event.pointerId !== pressed.pointerId) return;
      // The browser repeats the event when the layers change under a still pointer. Reacting to it
      // would alternate variants of different sizes forever.
      if (x === pointer.current.x && y === pointer.current.y) return;
      pointer.current = { x, y };
      if (returning.current) return;
      if (pressed) {
        const time = event.timeStamp;
        pressed.moves = [...pressed.moves.filter((move) => time - move.time <= FLICK_WINDOW), { x, y, time }];
      }
      if (pressed && moveDrag(pressed, event.currentTarget, { x: x - pressed.x, y: y - pressed.y })) return;
      const layers = layersAt(event);
      // What covers a link takes its cursor from the stage.
      event.currentTarget.style.cursor = layers.some((layer) => layer.hasAttribute("data-hotspot")) ? "pointer" : "";
      if (event.pointerType !== "touch") hover(layers.map(idOf));
    },
    onPointerLeave() {
      pointer.current = { x: NaN, y: NaN };
      if (!press.current?.drag && !returning.current) hover([]);
    },
    onPointerDown(event: PointerEvent) {
      if (returning.current) return returning.current.forEach((animation) => animation.finish());
      if (press.current || event.button !== 0 || liveControl(event.target)) return;
      const path = layersAt(event).map(idOf);
      const acted = apply((old) => fire(fire(old, doc, path, "MOUSE_DOWN"), doc, path, "ON_PRESS"));
      press.current = { pointerId: event.pointerId, path, x: event.clientX, y: event.clientY, acted,
        moves: [{ x: event.clientX, y: event.clientY, time: event.timeStamp }] };
    },
    onClick(event: MouseEvent) {
      if (returning.current) return;
      // Native controls own the pointer and keyboard. Labels also dispatch a forwarded input click.
      if (liveControl(event.target) && event.target instanceof Element && !event.target.closest("button, input, textarea, select")) return;
      if (event.detail === 0 || liveControl(event.target)) apply((old) => fire(old, doc, pathOf(event.target), "ON_CLICK"));
    },
    onKeyDown(event: KeyboardEvent) {
      if (returning.current || liveControl(event.target)) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      if (pressKey(event) || apply((old) => fire(old, doc, pathOf(event.target), "ON_CLICK"))) event.preventDefault();
    },
  };
}
