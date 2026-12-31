import assert from "node:assert/strict";
import test from "node:test";
import { presentationScale, presentationScreens, transitionArea } from "../src/lib/presentation.ts";

const node = (id, fields = {}) => ({ id, nodeType: "FRAME", visible: true, children: [], ...fields });

test("free navigation follows the current page through visible sections and skips nested frames", () => {
  const page = node("page", { children: [
    node("a", { flowStart: { name: "Start" } }),
    node("s", { nodeType: "SECTION", children: [node("b", { children: [node("nested")] })] }),
    node("hidden", { nodeType: "SECTION", visible: false, children: [node("draft")] }),
    node("text", { nodeType: "TEXT" }), node("hiddenFrame", { visible: false }), node("c"),
  ] });
  const doc = { pages: [node("other", { children: [node("x")] }), page] };
  assert.deepEqual(presentationScreens(doc, "b").map((screen) => screen.id), ["a", "b", "c"]);
  assert.deepEqual(presentationScreens(doc, "draft"), []);
  assert.deepEqual(presentationScreens(doc, "missing"), []);
});

test("a visible interaction prevents skipping a guided flow from any screen on its page", () => {
  const button = node("button", { interactions: [{ action: "NAVIGATE", destinationId: "b" }] });
  const doc = { pages: [node("page", { children: [node("a", { children: [button] }), node("b"), node("draft")] })] };
  assert.deepEqual(presentationScreens(doc, "b"), []);
  button.visible = false;
  assert.equal(presentationScreens(doc, "b").length, 3);
});

test("automatic scaling fits devices without enlarging them and keeps tall pages scrollable", () => {
  const stage = { width: 800, height: 600 };
  assert.equal(presentationScale({ width: 400, height: 800 }, stage, "auto"), 0.75);
  assert.equal(presentationScale({ width: 400, height: 500 }, stage, "auto"), 1);
  assert.equal(presentationScale({ width: 1600, height: 6000 }, stage, "auto"), 0.5);
});

test("manual scaling distinguishes 100%, fitting the width and fitting the entire frame", () => {
  const stage = { width: 800, height: 600 };
  const screen = { width: 400, height: 2400 };
  assert.equal(presentationScale(screen, stage, "actual"), 1);
  assert.equal(presentationScale(screen, stage, "width"), 2);
  assert.equal(presentationScale(screen, stage, "fit"), 0.25);
});

test("a transition keeps both screens where the stage centers them without growing the scroll area", () => {
  const stage = { width: 1000, height: 600 };
  const small = { width: 200, height: 300 }, large = { width: 400, height: 500 }, tall = { width: 200, height: 2200 };
  // The small destination sits at (400, 150) and the large origin at (300, 50).
  assert.deepEqual(transitionArea(stage, large, small), { left: -100, top: -100, width: 400, height: 500, x: -100, y: -100 });
  assert.deepEqual(transitionArea(stage, small, large), { left: 0, top: 0, width: 400, height: 500, x: 100, y: 100 });
  assert.deepEqual(transitionArea(stage, small, small), { left: 0, top: 0, width: 200, height: 300, x: 0, y: 0 });
  // The part of the origin below the stage is not visible, so it must not add a scrollbar.
  assert.deepEqual(transitionArea(stage, tall, small), { left: 0, top: -150, width: 200, height: 600, x: 0, y: -150 });
});
