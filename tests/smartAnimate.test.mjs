import assert from "node:assert/strict";
import test from "node:test";
import { smartAnimate } from "../src/prototype/smartAnimate.ts";

const timing = { duration: 300, easing: "ease-out", fill: "both" };
const node = (id, fields = {}) => ({
  id, name: id, nodeType: "FRAME", x: 0, y: 0, width: 100, height: 80,
  visible: true, opacity: 1, fills: [], children: [], ...fields,
});

// Only the DOM boundary is simulated. Styles are local to each rendered layer.
function container(root, styles = {}) {
  const layers = [];
  const animations = [];
  function element(id) {
    return {
      dataset: { figLayer: id }, style: styles[id] ?? {}, inert: false,
      animate(frames, options) {
        const animation = { id, frames, options };
        animations.push(animation);
        return animation;
      },
    };
  }
  function visit(layer) {
    if (!layer?.visible) return;
    layers.push(element(layer.id));
    layer.children.forEach(visit);
  }
  visit(root);
  return {
    ...element("wrapper"), animations,
    querySelectorAll(selector) {
      assert.equal(selector, "[data-fig-layer]");
      return layers;
    },
  };
}

test("matches duplicate names by type and order under each parent, using local movement and virtual IDs", () => {
  const dot = (id, x, nodeType = "ELLIPSE") => node(id, { name: "Dot", x, nodeType });
  const before = node("off", { name: "Active=False", nodeType: "SYMBOL", x: 500, children: [
    node("row", { x: 10, children: [dot("a", 1), dot("b", 4, "RECTANGLE"), dot("c", 7)] }),
    node("footer", { children: [dot("d", 21)] }),
  ] });
  const after = node("on", { name: "Active=True", nodeType: "SYMBOL", x: 700, children: [
    node("footer", { children: [dot("i/1:1", 20)] }),
    node("row", { x: 50, y: 5, children: [dot("i/1:2", 11), dot("i/1:3", 20), dot("i/1:4", 6, "RECTANGLE")] }),
  ] });
  const original = structuredClone([before, after]);
  const leaving = container(before);
  const entering = container(after);
  const animations = smartAnimate(before, after, leaving, entering, timing);
  assert.deepEqual(Object.fromEntries(entering.animations.map(({ id, frames }) => [id, frames[0].translate])), {
    row: "-40px -5px", "i/1:1": "1px 0px", "i/1:2": "-10px 0px", "i/1:3": "-13px 0px", "i/1:4": "-2px 0px",
  });
  assert.ok(leaving.inert);
  assert.ok(!entering.inert);
  assert.deepEqual(new Set(animations), new Set([...leaving.animations, ...entering.animations]));
  assert.ok(animations.every(({ options }) => options === timing));
  assert.deepEqual([before, after], original);
});

test("uses the renderer's sizes, opacity, rotation, corners and solid background, including unset styles", () => {
  const before = node("a");
  const after = node("b");
  const from = { width: "2px", height: "32px", opacity: "0.3", backgroundColor: "rgb(255, 0, 0)" };
  const to = { width: "120px", height: "60px", transform: "rotate(45deg)", borderRadius: "3px 4px 5px 6px", backgroundColor: "rgb(0, 0, 255)" };
  const entering = container(after, { b: to });
  smartAnimate(before, after, container(before, { a: from }), entering, timing);
  assert.deepEqual(entering.animations[0].frames, [{ ...from, transform: "none", borderRadius: "0px" }, { ...to, opacity: "1" }]);
});

test("dissolves changed text, vectors, images and unpaired subtrees once, preserving opacity", () => {
  const fields = (value) => [
    node("label", { nodeType: "TEXT", text: { characters: value } }),
    node("icon", { nodeType: "VECTOR", vectorPaths: [{ data: value }] }),
    node("photo", { fills: [{ paintType: "IMAGE", imageHash: value, visible: true, opacity: 1 }] }),
    node("box", { fills: [{ paintType: "SOLID", color: {}, visible: true, opacity: 1 }] }),
  ];
  const before = node("screen", { children: [...fields("A"), node("gone", { opacity: 0.5, children: [node("inner")] })] });
  const next = fields("B");
  next[3].fills = next[2].fills;
  const after = node("screen", { children: [...next, node("new", { opacity: 0.8, children: [node("other")] })] });
  const leaving = container(before);
  const entering = container(after);
  smartAnimate(before, after, leaving, entering, timing);
  const fades = (side) => Object.fromEntries(side.animations.filter(({ id }) => id !== "wrapper")
    .map(({ id, frames }) => [id, frames.map((frame) => frame.opacity)]));
  assert.deepEqual(leaving.animations.find(({ id }) => id === "wrapper").frames.map((f) => f.visibility), ["hidden", "hidden"]);
  assert.deepEqual(leaving.animations.find(({ id }) => id === "gone").frames.map((f) => f.visibility), ["visible", "visible"]);
  assert.deepEqual(fades(leaving), { label: [1, 0], icon: [1, 0], photo: [1, 0], box: [1, 0], gone: [0.5, 0] });
  assert.deepEqual(fades(entering), { label: [0, 1], icon: [0, 1], photo: [0, 1], box: [0, 1], new: [0, 0.8] });
});

test("returns cancellable fallback animations when the root is missing and starts nothing for zero duration", () => {
  const before = node("before");
  const after = node("after");
  const leaving = container(null);
  const entering = container(after);
  assert.deepEqual(smartAnimate(before, after, leaving, entering, { ...timing, duration: 0 }), []);
  assert.equal(leaving.animations.length + entering.animations.length, 0);
  const animations = smartAnimate(before, after, leaving, entering, timing);
  assert.deepEqual(new Set(animations), new Set([...leaving.animations, ...entering.animations]));
  assert.deepEqual(leaving.animations[0].frames.map((frame) => frame.opacity), [1, 0]);
  assert.deepEqual(entering.animations[0].frames.map((frame) => frame.opacity), [0, 1]);
});

test("interpolates the actual solid paint on text and the paths of an unchanged vector", () => {
  function screen(r) {
    const fills = [{ paintType: "SOLID", color: { r, g: 0, b: 0, a: 1 }, visible: true, opacity: 1 }];
    return node("screen", { children: [
      node("label", { nodeType: "TEXT", text: { characters: "Next" }, fills }),
      node("icon", { nodeType: "VECTOR", vectorPaths: [{ data: "M0 0H10Z" }], fills }),
    ] });
  }
  function rendered(root, color) {
    const side = container(root);
    const [, label, icon] = side.querySelectorAll("[data-fig-layer]");
    label.querySelector = () => ({ style: { color }, animate: label.animate });
    icon.querySelectorAll = () => [{ getAttribute: () => color, animate: icon.animate }];
    return side;
  }
  const before = screen(0);
  const after = screen(1);
  const entering = rendered(after, "red");
  const animations = smartAnimate(before, after, rendered(before, "black"), entering, timing);
  assert.deepEqual(animations.filter(({ id }) => id !== "wrapper").map(({ frames }) => frames), [
    [{ color: "black" }, { color: "red" }], [{ fill: "black" }, { fill: "red" }],
  ]);
});
