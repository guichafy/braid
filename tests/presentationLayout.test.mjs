import assert from "node:assert/strict";
import test from "node:test";
import { applyPresentationBoxes, deviceSide, fileDevice, preparePresentation, sameLayers, turned } from "../src/prototype/presentationLayout.ts";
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
  const result = applyPresentationBoxes(shown, [[0, 0, 300, 500], [5, 10, 290, 500], [230, 0, 40, 20]], device, false);
  assert.equal(result.height, 800, "the content got shorter, so the frame only fills the device");
  assert.equal(applyPresentationBoxes(shown, [[0, 0, 300, 1700], [5, 10, 290, 500], [230, 0, 40, 20]], device, false).height, 1700);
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
  ], null, false);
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

test("a device shorter than the screen scrolls the content instead of stretching or squeezing it", () => {
  const short = { width: 300, height: 400 };
  const bar = { y: 540, height: 60, constraints: { vertical: "MAX" } };
  const { screen } = preparePresentation(frame({ children: [frame(bar)] }), short, false);
  assert.deepEqual([screen.width, screen.height, screen.children[0].y], [300, 600, 540], "the device scrolls this one");

  // A screen that scrolls by itself is the viewport, so its bottom bar stays in sight.
  const list = frame({ y: 0, height: 2000 });
  for (const scrollDirection of ["VERTICAL", "BOTH"]) {
    const own = preparePresentation(frame({ scrollDirection, children: [list, frame(bar)] }), short, false).screen;
    assert.deepEqual([own.height, own.children[0].height, own.children[1].y], [400, 2000, 340]);
  }
  assert.equal(preparePresentation(frame({ scrollDirection: "HORIZONTAL", children: [list] }), short, false).screen.height, 600);
  const page = preparePresentation(frame({ scrollDirection: "VERTICAL", children: [frame(bar)] }), short, false).screen;
  assert.deepEqual([page.height, page.children[0].y], [600, 540], "nothing overflows, so the footer stays after the content");

  const stack = frame({ scrollDirection: "VERTICAL", autoLayout: { mode: "VERTICAL", primarySizing: "AUTO", counterSizing: "AUTO" }, children: [list] });
  const { screen: shown, layers, viewport } = preparePresentation(stack, short, false);
  assert.deepEqual([layers[0].height, layers[0].autoLayout.primarySizing, layers[0].autoLayout.counterSizing], [400, "FIXED", "FIXED"]);
  assert.equal(applyPresentationBoxes(shown, [[0, 0, 300, 400], [0, 0, 300, 2000]], short, viewport).height, 400);
  assert.equal(preparePresentation(stack, null, false).screen, stack);

  // A hugging screen that only outgrows itself at the width of the device is still not the viewport.
  const text = { characters: "Three four", fontSize: 16, lineHeight: 20 };
  registerTypography([{ text, width: 40 }], { families: [], layouts: [[{ width: 30, runs: [] }, { width: 30, runs: [] }]] });
  const note = frame({ nodeType: "TEXT", text, y: 580, width: 140, height: 20, layoutPositioning: "ABSOLUTE", constraints: { horizontal: "STRETCH" } });
  const hug = { ...stack, children: [frame({ y: 0, height: 580 }), note] };
  const first = preparePresentation(hug, short, false);
  assert.equal(applyPresentationBoxes(first.screen, [[0, 0, 300, 780], [0, 0, 300, 780], [0, 580, 40, 40]], short, first.viewport).height, 780);
  const rounded = frame({ scrollDirection: "VERTICAL", children: [frame({ y: 0, height: 600.0001 }), frame(bar)] });
  assert.deepEqual([preparePresentation(rounded, short, false).screen].map((s) => [s.height, s.children[1].y]), [[600, 540]]);
});

test("the device of the file is named after its Figma preset", () => {
  const page = (device) => ({ presentation: { device } });
  assert.deepEqual(fileDevice(page({ type: "PRESET", preset: "APPLE_IPHONE_11_PRO", width: 375, height: 812, rotation: "NONE" })),
    { id: "file", label: "Do arquivo · Apple iPhone 11 Pro", width: 375, height: 812 });
  assert.equal(fileDevice(page({ type: "CUSTOM", width: 320, height: 480 })).label, "Do arquivo · Personalizado");
  assert.equal(fileDevice(page({ type: "PRESENTATION", width: 1920, height: 1080 })).label, "Do arquivo · Apresentação");
  assert.equal(fileDevice({}), null);
  assert.equal(fileDevice(undefined), null);
});

test("the rotation saved in the file only sets the starting orientation of its device", () => {
  const start = (width, height, rotation) => {
    const device = fileDevice({ presentation: { device: { type: "PRESET", width, height, rotation } } });
    return [device.width, device.height];
  };
  assert.deepEqual(start(375, 812, "NONE"), [375, 812]);
  assert.deepEqual(start(375, 812, "CCW_90"), [812, 375]);
  assert.deepEqual(start(812, 375, "CCW_90"), [812, 375], "the size may have been saved already turned");
  assert.deepEqual(turned({ width: 375, height: 812 }), { width: 812, height: 375 });
});

test("a custom size accepts the same sides as the device of a file", () => {
  assert.deepEqual(["1", "390", " 412.5 ", "16384"].map(deviceSide), [1, 390, 412.5, 16384]);
  for (const text of ["", " ", "0", "0.5", "-390", "16385", "Infinity", "1e9", "abc"]) assert.equal(deviceSide(text), null, text);
});

test("boxes fit another copy of a screen only while it has the same visible layers", () => {
  const screen = frame({ id: "a", children: [frame({ id: "b", children: [frame({ id: "c" })] }), frame({ id: "d", visible: false, children: [frame({ id: "e" })] })] });
  const [box, hidden] = screen.children;
  const copy = (...children) => ({ ...screen, children });
  assert.equal(sameLayers(screen, { ...copy({ ...box, x: 9, opacity: 0.5 }, { ...hidden, children: [] }), width: 1 }), true);
  for (const other of [{ ...screen, id: "z" }, copy(box), copy(box, { ...hidden, visible: true }), copy({ ...box, children: [] }, hidden),
    copy({ ...box, children: [frame({ id: "b/c" })] }, hidden)]) assert.equal(sameLayers(screen, other), false);
});
