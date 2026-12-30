import assert from "node:assert/strict";
import test from "node:test";
import { preparePresentation, applyPresentationBoxes } from "../src/prototype/presentationLayout.ts";
import { registerTypography } from "../src/lib/textLayout.ts";

const frame = (fields = {}) => ({
  nodeType: "FRAME", x: 0, y: 0, width: 400, height: 600, visible: true, children: [], ...fields,
});
const device = { width: 300, height: 800 };

test("device resizing respects nested constraints without changing the document or calling Taffy for free frames", () => {
  const screen = frame({ children: [
    frame({ x: 10, width: 380, constraints: { horizontal: "STRETCH" }, children: [
      frame({ x: 300, width: 40, constraints: { horizontal: "MAX" } }),
    ] }),
    frame({ x: 180, y: 560, width: 40, height: 20, constraints: { horizontal: "CENTER", vertical: "MAX" } }),
    frame({ x: 20, width: 80, constraints: { horizontal: "SCALE" } }),
  ] });
  const original = structuredClone(screen);
  const { screen: shown, layers } = preparePresentation(screen, device, false);
  assert.deepEqual([shown.width, shown.height], [300, 800]);
  assert.equal(layers.length, 0);
  assert.deepEqual(shown.children.map(({ x, y, width }) => [x, y, width]), [[10, 0, 280], [130, 760, 40], [15, 0, 60]]);
  assert.equal(shown.children[0].children[0].x, 200);
  assert.deepEqual(screen, original);
});

test("a device fixes only the width of a long stack and leaves flow children to Taffy", () => {
  const hidden = frame({ visible: false });
  const screen = frame({ height: 1500, autoLayout: { mode: "VERTICAL", primarySizing: "AUTO", counterSizing: "AUTO" },
    children: [hidden, frame({ x: 30, constraints: { horizontal: "MAX" } }),
      frame({ layoutPositioning: "ABSOLUTE", x: 330, constraints: { horizontal: "MAX" } })] });
  const untouched = preparePresentation(screen, null, false);
  assert.equal(untouched.screen, screen);
  assert.equal(untouched.layers.length, 0);
  const { screen: shown, layers } = preparePresentation(screen, device, false);
  assert.equal(shown.height, 1500);
  assert.deepEqual(layers.map(({ depth, x }) => [depth, x]), [[0, 0], [1, 30], [1, 230]]);
  assert.equal(layers[0].autoLayout.counterSizing, "FIXED");
  assert.equal(layers[0].autoLayout.primarySizing, "AUTO");
  assert.equal(screen.autoLayout.counterSizing, "AUTO");
  const result = applyPresentationBoxes(shown, [[0, 0, 300, 500], [5, 10, 290, 500], [230, 0, 40, 20]], device);
  assert.equal(result.height, 1500);
  assert.equal(result.children[0], hidden);
  assert.equal(result.children[1].x, 5);
  assert.equal(screen.children[1].x, 30);
});

test("changed auto-width labels use measured text and only geometry is sent to Taffy", () => {
  const text = { autoWidth: true, characters: "Updated", fontSize: 16, lineHeight: 20 };
  registerTypography([{ text, width: 50 }], { families: [], layouts: [[{ width: 87, runs: [] }]] });
  const label = frame({ nodeType: "TEXT", width: 50, height: 20, text, interactions: [{ source: "private" }] });
  const screen = frame({ autoLayout: { mode: "HORIZONTAL" }, children: [label] });
  const { layers } = preparePresentation(screen, null, true);
  assert.equal(layers[1].width, 87);
  assert.equal("text" in layers[1], false);
  assert.equal("interactions" in layers[1], false);
  assert.equal(label.width, 50);
});

test("absolute and free children follow the final width of a fill container", () => {
  const screen = frame({ autoLayout: { mode: "VERTICAL" }, children: [
    frame({ width: 300, autoLayout: { mode: "HORIZONTAL", primarySizing: "FILL" }, children: [
      frame({ x: 260, width: 30, layoutPositioning: "ABSOLUTE", constraints: { horizontal: "MAX" } }),
      frame({ x: 0, width: 240, constraints: { horizontal: "MAX" } }),
    ] }),
  ] });
  const result = applyPresentationBoxes(screen, [
    [0, 0, 400, 600], [0, 0, 400, 600], [260, 0, 30, 600], [0, 0, 240, 600],
  ], null);
  assert.equal(result.children[0].children[0].x, 360);
  assert.equal(result.children[0].children[1].x, 0);
});

test("wrapping a constrained text grows its box without changing the authored screen", () => {
  const text = { characters: "One two", fontSize: 16, lineHeight: 20 };
  registerTypography([{ text, width: 40 }], { families: [], layouts: [[{ width: 30, runs: [] }, { width: 30, runs: [] }]] });
  const label = frame({ nodeType: "TEXT", text, width: 140, height: 20, constraints: { horizontal: "STRETCH" } });
  const { screen } = preparePresentation(frame({ children: [label] }), device, false);
  assert.equal(screen.children[0].height, 40);
  assert.equal(label.height, 20);
});

test("over-budget trees stop before being sent for presentation layout", () => {
  let screen = frame({ autoLayout: { mode: "VERTICAL" } });
  for (let i = 0; i < 100; i++) screen = frame({ children: [screen] });
  const result = preparePresentation(screen, device, false);
  assert.equal(result.layers.length, 0);
  assert.ok(result.error);
});
