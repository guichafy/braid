import assert from "node:assert/strict";
import test from "node:test";
import { newLink } from "../src/lib/prototype.ts";
import { supportsEasing, supportsTransition, transitionFrames, usesSmartAnimate } from "../src/prototype/motion.ts";

const link = { ...newLink("b"), transition: "DISSOLVE" };
const custom = (easing, easingFunction) => ({ ...link, easing, source: { actions: [{ easingFunction }] } });

test("outgoing screens move above the destination and retrace their path on Back", () => {
  for (const [transition, exit, behind] of [
    ["MOVE_OUT_TO_LEFT", "translateX(-100%)", "none"],
    ["MOVE_OUT_TO_BOTTOM", "translateY(100%)", "none"],
    ["SLIDE_OUT_TO_TOP", "translateY(-100%)", "translateY(25%)"],
    ["SLIDE_OUT_TO_RIGHT", "translateX(100%)", "translateX(-25%)"],
  ]) {
    const out = { ...link, transition };
    assert.equal(supportsTransition(out), true);
    const forward = transitionFrames(out, false);
    assert.equal(forward.enterOnTop, false);
    assert.deepEqual(forward.leave, [{ transform: "none" }, { transform: exit }]);
    assert.deepEqual(forward.enter, transition.startsWith("SLIDE") ? [
      { transform: behind, filter: "brightness(0.5)" },
      { transform: "none", filter: "brightness(1)" },
    ] : [{ transform: behind }, { transform: "none" }]);
    const back = transitionFrames(out, true);
    assert.equal(back.enterOnTop, true);
    assert.deepEqual(back.enter, forward.leave.toReversed());
    assert.deepEqual(back.leave, forward.enter.toReversed());
  }
});

test("Slide dims the receding screen and moves it a quarter of the foreground distance", () => {
  const slide = { ...link, transition: "SLIDE_FROM_RIGHT" };
  const forward = transitionFrames(slide, false);
  assert.deepEqual(forward.enter, [{ transform: "translateX(100%)" }, { transform: "none" }]);
  assert.deepEqual(forward.leave, [
    { transform: "none", filter: "brightness(1)" },
    { transform: "translateX(-25%)", filter: "brightness(0.5)" },
  ]);
  assert.deepEqual(transitionFrames(slide, true).enter, forward.leave.toReversed());
});

test("back curves allow anticipation and overshoot, and hold waits for the end", () => {
  const css = (easing) => transitionFrames({ ...link, easing }, false).easing;
  assert.match(css("IN_BACK_CUBIC"), /^cubic-bezier\([^,]+, -/);
  assert.match(css("OUT_BACK_CUBIC"), /^cubic-bezier\([^,]+, 1\./);
  assert.match(css("INOUT_BACK_CUBIC"), /^cubic-bezier\([^,]+, -[^,]+, [^,]+, 1\./);
  assert.equal(css("HOLD"), "steps(1, end)");
  assert.equal(css("EASE_IN"), "ease-in");
});

test("custom cubic reads only the first action and preserves the original controls", () => {
  const controls = Object.freeze([0, -0.5, 1, 1.5]);
  const imported = custom("CUSTOM_CUBIC", controls);
  imported.source.actions.push({ easingFunction: [0, 0, 1, 1] });
  assert.equal(transitionFrames(imported, true).easing, "cubic-bezier(0, -0.5, 1, 1.5)");
  assert.equal(transitionFrames({ ...imported, easing: "LINEAR" }, false).easing, "linear");
});

function samples(input) {
  assert.equal(supportsEasing(input), true);
  const { easing, duration } = transitionFrames(input, false);
  assert.equal(duration, input.durationMs);
  assert.match(easing, /^linear\(.+\)$/);
  const values = easing.slice(7, -1).split(",").map(Number);
  assert.equal(values[0], 0);
  assert.equal(values.at(-1), 1);
  assert.ok(values.every(Number.isFinite));
  return values;
}

test("spring presets have distinct responses, from slow settling to pronounced bounce", () => {
  const peaks = ["SPRING", "GENTLE_SPRING", "SPRING_PRESET_ONE", "SPRING_PRESET_TWO", "SPRING_PRESET_THREE"]
    .map((easing) => Math.max(...samples({ ...link, easing })));
  const [spring, gentle, quick, bouncy, slow] = peaks;
  assert.ok(spring > 1 && bouncy > quick && quick > gentle && gentle > slow);
  assert.equal(slow, 1);
});

test("custom springs distinguish underdamping, critical damping, overdamping and initial velocity", () => {
  const spring = (params) => samples(custom("CUSTOM_SPRING", params));
  const bounce = spring([1, 100, 10, 0]);
  assert.ok(Math.abs(Math.max(...bounce) - 1.163) < 0.005);
  assert.notDeepEqual(spring([1, 100, 10, 3]), bounce);
  assert.ok(Math.max(...spring([1, 100, 1, 0])) > 1.8);
  assert.deepEqual(spring([100, 10, 1]), bounce);
  for (const damping of [20, 30]) {
    const values = spring([1, 100, damping, 0]);
    assert.ok(values.some((v) => v > 0 && v < 1));
    assert.ok(values.every((v, i) => i === 0 || v >= values[i - 1]));
  }
});

test("malformed curves safely fall back without passing arbitrary CSS to the player", () => {
  for (const input of [
    { ...link, easing: "__proto__" }, { ...link, easing: "constructor" },
    { ...link, easing: "CUSTOM_CUBIC", source: { actions: [null] } },
    ...[null, [], [0, 1, 1], [-0.1, 0, 1, 1], [0, 0, 1.1, 1], [0, "0", 1, 1], [0, NaN, 1, 1]]
      .map((params) => custom("CUSTOM_CUBIC", params)),
    ...[{}, [1, 100], [0, 100, 15, 0], [1, -100, 15, 0], [1, 100, 0, 0], [1, 100, Infinity, 0], [1, 100, 15, Number.MAX_VALUE]]
      .map((params) => custom("CUSTOM_SPRING", params)),
  ]) {
    assert.equal(supportsEasing(input), false);
    assert.equal(transitionFrames(input, false).easing, "ease-out");
  }
});

test("invalid times do not start an animation", () => {
  assert.equal(transitionFrames({ ...link, durationMs: Number.MAX_VALUE }, false).duration, 10000);
  for (const durationMs of [NaN, Infinity, -1, 0]) {
    assert.equal(transitionFrames({ ...link, durationMs }, false), null);
  }
});

test("diagnostics distinguish directional screen transitions from unsupported variants and unknown effects", () => {
  const push = { ...link, transition: "PUSH_FROM_BOTTOM" };
  assert.equal(supportsTransition(push), true);
  assert.equal(supportsTransition({ ...push, action: "SWAP_STATE" }), false);
  assert.equal(supportsTransition({ ...link, action: "SWAP_STATE" }), true);
  const unknown = { ...link, transition: "PUSH_OUT_TO_RIGHT" };
  assert.equal(supportsTransition(unknown), false);
  assert.deepEqual(transitionFrames(unknown, false), transitionFrames(link, false));
});

test("Smart Animate is available on screens and variants and recognizes imported flags", () => {
  for (const action of ["NAVIGATE", "SWAP_STATE"]) {
    for (const transition of ["SMART_ANIMATE", "MAGIC_MOVE"]) {
      assert.equal(supportsTransition({ ...link, action, transition }), true);
    }
    assert.equal(usesSmartAnimate({ ...link, action, source: { actions: [{ transitionShouldSmartAnimate: true }] } }), true);
  }
  assert.equal(supportsTransition({ ...link, action: "OVERLAY", transition: "SMART_ANIMATE" }), false);
});
