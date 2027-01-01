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
    icon.querySelectorAll = (selector) => selector.includes("fill")
      ? [{ getAttribute: () => color, animate: icon.animate }] : [];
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

const stroked = (r, strokeWeight = 1) => ({
  strokes: [{ paintType: "SOLID", color: { r, g: 0, b: 0, a: 1 }, visible: true, opacity: 1 }], strokeWeight,
});

test("interpolates the border that the renderer paints inside the layer, including one that appears", () => {
  const before = node("screen", { children: [node("card", stroked(0)), node("plain"), node("still", stroked(0))] });
  const after = node("screen", { children: [node("card", stroked(1, 4)), node("plain", stroked(1, 2)), node("still", stroked(0))] });
  function rendered(root, borders) {
    const side = container(root);
    for (const layer of side.querySelectorAll("[data-fig-layer]")) {
      const id = layer.dataset.figLayer;
      layer.querySelector = (selector) => {
        assert.equal(selector, ":scope > [data-fig-stroke]");
        assert.notEqual(id, "still", "a layer with the same stroke needs no lookup");
        return { style: { border: borders[id] }, animate: (...args) => layer.animate(...args) };
      };
    }
    return side;
  }
  const entering = rendered(after, { card: "4px solid red", plain: "2px solid red" });
  smartAnimate(before, after, rendered(before, { card: "1px solid black", plain: "0px solid transparent" }), entering, timing);
  assert.deepEqual(entering.animations.map(({ id, frames }) => [id, ...frames]), [
    ["card", { border: "1px solid black" }, { border: "4px solid red" }],
    ["plain", { border: "2px solid transparent" }, { border: "2px solid red" }],
  ]);
});

test("interpolates the border of a text apart from its color, including one that appears", () => {
  const paint = (r) => [{ paintType: "SOLID", color: { r, g: 0, b: 0, a: 1 }, visible: true, opacity: 1 }];
  const label = (id, r, fields) => node(id, { nodeType: "TEXT", text: { characters: "Next" }, fills: paint(r), ...fields });
  const before = node("screen", { children: [label("both", 0, stroked(0)), label("plain", 0), label("color", 0, stroked(0))] });
  const after = node("screen", { children: [label("both", 1, stroked(1, 4)), label("plain", 0, stroked(1, 2)), label("color", 1, stroked(0))] });
  function rendered(root, styles) {
    const side = container(root);
    for (const layer of side.querySelectorAll("[data-fig-layer]").slice(1)) {
      const [color, border] = styles[layer.dataset.figLayer];
      layer.querySelector = (selector) => ({ style: selector === ":scope > [data-fig-stroke]" ? { border } : { color }, animate: layer.animate });
    }
    return side;
  }
  const entering = rendered(after, { both: ["red", "4px solid red"], plain: ["black", "2px solid red"], color: ["red", "1px solid black"] });
  const leaving = rendered(before, { both: ["black", "1px solid black"], plain: ["black", "0px solid transparent"], color: ["black", "1px solid black"] });
  smartAnimate(before, after, leaving, entering, timing);
  assert.deepEqual(entering.animations.map(({ id, frames }) => [id, ...frames]), [
    ["both", { color: "black" }, { color: "red" }],
    ["both", { border: "1px solid black" }, { border: "4px solid red" }],
    ["plain", { border: "2px solid transparent" }, { border: "2px solid red" }],
    ["color", { color: "black" }, { color: "red" }],
  ]);
});

test("interpolates the strokes of vectors, arcs and lines, and an outline that is painted as a fill", () => {
  const path = [{ data: "M0 0H10Z", isStroke: true }];
  const shapes = (r, weight) => [
    node("icon", { nodeType: "VECTOR", vectorPaths: path, ...stroked(r, weight) }),
    node("ring", { nodeType: "ELLIPSE", arc: { start: 0, end: 1, innerRadius: 0.5 }, ...stroked(r, weight) }),
    node("line", { nodeType: "LINE", ...stroked(r, weight) }),
    node("outline", { nodeType: "VECTOR", vectorPaths: path, vectorNetwork: {}, ...stroked(r, weight) }),
  ];
  const before = node("screen", { children: shapes(0, 1) });
  const after = node("screen", { children: shapes(1, 3) });
  function rendered(root, color, width) {
    const side = container(root);
    for (const layer of side.querySelectorAll("[data-fig-layer]").slice(1)) {
      const outline = layer.dataset.figLayer === "outline";
      const shape = (attributes) => ({ getAttribute: (name) => attributes[name] ?? null, animate: layer.animate });
      layer.querySelectorAll = (selector) => selector.includes("fill")
        ? (outline ? [shape({ fill: color })] : [])
        : [shape(outline ? { stroke: "transparent", "stroke-width": "0" } : { stroke: color, "stroke-width": width })];
    }
    return side;
  }
  const entering = rendered(after, "red", "3");
  smartAnimate(before, after, rendered(before, "black", "1"), entering, timing);
  const stroke = [{ stroke: "black", strokeWidth: "1" }, { stroke: "red", strokeWidth: "3" }];
  assert.deepEqual(entering.animations.map(({ id, frames }) => [id, frames]), [
    ["icon", stroke], ["ring", stroke], ["line", stroke], ["outline", [{ fill: "black" }, { fill: "red" }]],
  ]);
});

test("the stroke of a shape that only one side has keeps its width and fades", () => {
  const path = [{ data: "M0 0H10Z" }];
  const screen = (fields) => node("screen", { children: [node("icon", { nodeType: "VECTOR", vectorPaths: path, ...fields })] });
  const rendered = (root, attributes) => {
    const side = container(root);
    const [, layer] = side.querySelectorAll("[data-fig-layer]");
    layer.querySelectorAll = (selector) => (selector.includes("fill") ? [] : [{ getAttribute: (name) => attributes[name], animate: layer.animate }]);
    return side;
  };
  const [before, after] = [screen({}), screen(stroked(1, 3))];
  const [none, red] = [{ stroke: "transparent", "stroke-width": "0" }, { stroke: "red", "stroke-width": "3" }];
  const [faded, whole] = [{ stroke: "transparent", strokeWidth: "3" }, { stroke: "red", strokeWidth: "3" }];
  for (const [from, to, start, end, frames] of [[before, after, none, red, [faded, whole]], [after, before, red, none, [whole, faded]]]) {
    const entering = rendered(to, end);
    smartAnimate(from, to, rendered(from, start), entering, timing);
    assert.deepEqual(entering.animations.map((animation) => animation.frames), [frames]);
  }
});

test("interpolates shadows and blurs, also when only one side has the effect", () => {
  const before = node("a");
  const after = node("b");
  const from = { boxShadow: "rgb(0, 0, 0) 0px 1px 2px 0px", filter: "blur(8px)" };
  const to = { boxShadow: "rgb(255, 0, 0) 0px 9px 20px 4px", backdropFilter: "blur(12px)" };
  const entering = container(after, { b: to });
  smartAnimate(before, after, container(before, { a: from }), entering, timing);
  assert.deepEqual(entering.animations[0].frames, [{ ...from, backdropFilter: "none" }, { ...to, filter: "none" }]);
});

test("adds the movement of a pinned layer to the offset that keeps it in place", () => {
  const screen = (x, opacity) => node("screen", { children: [
    node("header", { x, opacity, scrollBehavior: "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" }), node("card", { x }),
  ] });
  const before = screen(10, 1);
  const after = screen(40, 0.5);
  const translate = "var(--scroll-x) var(--scroll-y)";
  const entering = container(after, { header: { translate, opacity: "0.5" } });
  const animations = smartAnimate(before, after, container(before, { header: { translate, opacity: "1" } }), entering, timing);
  const move = [{ translate: "-30px 0px" }, { translate: "0px 0px" }];
  assert.deepEqual(entering.animations.map(({ id, frames, options }) => [id, frames, options.composite]), [
    ["header", move, "add"], ["header", [{ opacity: "1" }, { opacity: "0.5" }], undefined], ["card", move, undefined],
  ]);
  assert.ok(entering.animations.every((animation) => animations.includes(animation) && animation.options.duration === timing.duration));
});
