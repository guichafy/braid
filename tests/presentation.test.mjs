import assert from "node:assert/strict";
import test from "node:test";
import { presentationScale, presentationScreens } from "../src/lib/presentation.ts";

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
