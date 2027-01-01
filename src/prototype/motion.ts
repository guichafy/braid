import type { FigNode, PrototypeLink } from "../types";

const DIRECTIONAL = /^(MOVE|SLIDE|PUSH)_(FROM|OUT_TO)_(LEFT|RIGHT|TOP|BOTTOM)$/;

function direction({ transition, action }: PrototypeLink) {
  const match = DIRECTIONAL.exec(transition);
  if (action === "SWAP_STATE" || (match?.[1] === "PUSH" && match[2] === "OUT_TO")) return null;
  return match;
}

const TRANSITIONS = ["NAVIGATE", "OVERLAY", "SWAP", "CLOSE"];

/** As in Figma, a transition with a direction only answers to a drag that way. The other actions may keep one that they do not use. */
export function answersDrag(link: PrototypeLink, { x, y }: { x: number; y: number }): boolean {
  const match = TRANSITIONS.includes(link.action) && direction(link);
  if (!match) return true;
  const [before, after, move] = Math.abs(x) >= Math.abs(y) ? ["LEFT", "RIGHT", x] : ["TOP", "BOTTOM", y];
  return match[3] === ((match[2] === "FROM") === (Number(move) > 0) ? before : after);
}

export function usesSmartAnimate({ action, transition, source }: PrototypeLink): boolean {
  if (action !== "NAVIGATE" && action !== "SWAP_STATE") return false;
  const imported = source as { actions?: { transitionShouldSmartAnimate?: boolean }[] } | null;
  return transition === "SMART_ANIMATE" || transition === "MAGIC_MOVE" ||
    imported?.actions?.[0]?.transitionShouldSmartAnimate === true;
}

export function supportsTransition(link: PrototypeLink): boolean {
  return link.transition === "INSTANT_TRANSITION" || link.transition === "DISSOLVE" || !!direction(link) || usesSmartAnimate(link);
}

/** Sample the damped step response over its settling time, then fit it to the link duration. */
function spring(mass: number, stiffness: number, damping: number, velocity = 0): string | undefined {
  if (mass <= 0 || stiffness <= 0 || damping <= 0) return;
  const decay = damping / (2 * mass);
  const delta = decay ** 2 - stiffness / mass;
  const frequency = Math.sqrt(Math.abs(delta));
  const rate = delta > 0 ? stiffness / mass / (decay + frequency) : decay;
  const end = 7 / rate;
  // Keep about twelve samples per oscillation, with a hard limit for imported data.
  const steps = delta < 0 ? Math.max(60, Math.ceil(2 * frequency * end)) : 60;
  if (!Number.isFinite(end) || end <= 0 || steps > 512) return;
  const offset = decay - velocity;
  const values = [0];
  for (let i = 1; i < steps; i++) {
    const t = end * i / steps;
    let remaining: number;
    if (delta < 0) {
      const phase = frequency * t;
      remaining = Math.exp(-decay * t) * (Math.cos(phase) + offset * Math.sin(phase) / frequency);
    } else if (delta === 0) {
      remaining = Math.exp(-decay * t) * (1 + offset * t);
    } else {
      const slow = (1 + offset / frequency) / 2;
      remaining = slow * Math.exp(-rate * t) + (1 - slow) * Math.exp(-(decay + frequency) * t);
    }
    if (!Number.isFinite(remaining) || Math.abs(remaining) > 10) return;
    values.push(Number((1 - remaining).toFixed(4)));
  }
  return `linear(${values.join(", ")}, 1)`;
}

const EASINGS: Record<string, string | undefined> = {
  LINEAR: "linear",
  IN_CUBIC: "ease-in",
  EASE_IN: "ease-in",
  OUT_CUBIC: "ease-out",
  INOUT_CUBIC: "ease-in-out",
  IN_BACK_CUBIC: "cubic-bezier(0.3, -0.05, 0.7, -0.5)",
  OUT_BACK_CUBIC: "cubic-bezier(0.45, 1.45, 0.8, 1)",
  INOUT_BACK_CUBIC: "cubic-bezier(0.7, -0.4, 0.4, 1.4)",
  HOLD: "steps(1, end)",
  SPRING: spring(1, 100, 10),
  GENTLE_SPRING: spring(1, 100, 15),
  SPRING_PRESET_ONE: spring(1, 300, 20),
  SPRING_PRESET_TWO: spring(1, 600, 15),
  SPRING_PRESET_THREE: spring(1, 80, 20),
};

function easingOf({ easing, source }: PrototypeLink): string | undefined {
  if (Object.hasOwn(EASINGS, easing)) return EASINGS[easing];
  if (easing !== "CUSTOM_CUBIC" && easing !== "CUSTOM_SPRING") return;
  if (!source || typeof source !== "object" || !("actions" in source) || !Array.isArray(source.actions)) return;
  const params = source.actions[0]?.easingFunction;
  if (!Array.isArray(params) || (params.length !== 3 && params.length !== 4) || !params.every(Number.isFinite)) return;
  const [a, b, c, d] = params;
  if (easing === "CUSTOM_SPRING") {
    // SpringParams order for triples, mass/stiffness/damping/velocity for four values.
    return params.length === 3 ? spring(c, a, b) : spring(a, b, c, d);
  }
  if (params.length === 4 && a >= 0 && a <= 1 && c >= 0 && c <= 1 && Math.abs(b) <= 10 && Math.abs(d) <= 10)
    return `cubic-bezier(${params.join(", ")})`;
}

export function supportsEasing(link: PrototypeLink): boolean {
  return easingOf(link) !== undefined;
}

export interface TransitionFrames {
  enter: Keyframe[];
  leave: Keyframe[];
  duration: number;
  easing: string;
  /** The screen moving over the other one must stay on top, including on Back. */
  enterOnTop: boolean;
}

export function transitionFrames(link: PrototypeLink, reverse: boolean): TransitionFrames | null {
  if (link.transition === "INSTANT_TRANSITION" || !Number.isFinite(link.durationMs) || link.durationMs <= 0) return null;
  const base = { duration: Math.min(link.durationMs, 10000), easing: easingOf(link) ?? "ease-out" };
  const frames = directionalFrames(link, reverse);
  return frames ? { ...base, ...frames }
    : { ...base, enterOnTop: true, enter: [{ opacity: 0 }, { opacity: 1 }], leave: [{ opacity: 1 }, { opacity: 1 }] };
}

export function directionalFrames(link: PrototypeLink, reverse: boolean, screen?: Pick<FigNode, "width" | "height">) {
  const [, kind, path, side] = direction(link) ?? [];
  if (!kind) return null;
  const axis = side === "LEFT" || side === "RIGHT" ? "X" : "Y";
  const sign = side === "LEFT" || side === "TOP" ? -1 : 1;
  const at = (percent: number): Keyframe => {
    if (!screen) return { transform: percent ? `translate${axis}(${percent}%)` : "none" };
    // A layer moves by the screen's extent, independently of its own size and rotation.
    return { translate: axis === "X" ? `${screen.width * percent / 100}px` : `0px ${screen.height * percent / 100}px` };
  };
  const over = [at(sign * 100), at(0)];
  const under = kind === "SLIDE"
    ? [{ ...at(0), filter: "brightness(1)" }, { ...at(sign * -25), filter: "brightness(0.5)" }]
    : [at(0), at(kind === "PUSH" ? sign * -100 : 0)];
  const enterOnTop = (path === "FROM") !== reverse;
  return enterOnTop
    ? { enterOnTop, enter: over, leave: under }
    : { enterOnTop, enter: under.reverse(), leave: over.reverse() };
}
