import assert from "node:assert/strict";
import test from "node:test";
import { buildFrameGeometryIndex } from "../src/lib/figmaGeometry.ts";
import { newLink, scrollTargets } from "../src/lib/prototype.ts";
import { connect, curveOf, edgesOf, endsFor } from "../src/lib/prototypeEdges.ts";

const guid = (localID) => ({ sessionID: 1, localID });
const node = (id, extra) => ({ id: "1:" + id, name: "N" + id, nodeType: "FRAME", visible: true, x: 0, y: 0, width: 100, height: 200, children: [], ...extra });
const link = (id, extra) => ({ ...newLink(id && "1:" + id), id: "link-" + id, ...extra });
const go = (id, extra) => ({ connectionType: "INTERNAL_NODE", navigationType: "NAVIGATE", transitionNodeID: guid(id), ...extra });
const listed = (...actions) => link(null, { action: actions.length > 1 ? "MULTIPLE" : actions[0].connectionType, source: { event: { interactionType: "ON_CLICK" }, keep: 1, actions } });
const page = (...children) => node(0, { nodeType: "CANVAS", children });
const edges = (root) => edgesOf(root, buildFrameGeometryIndex(root));
const summary = (root) => edges(root).map(({ layer, action, to, broken }) => [layer.id, action.action, to?.id ?? null, broken]);
const box = (x, y, width, height) => ({ x, y, right: x + width, bottom: y + height });

test("each destination of a link is an edge, also inside the branches of a condition", () => {
  const set = { connectionType: "SET_VARIABLE", unknown: [1] };
  const inner = { connectionType: "CONDITIONAL", conditionalActions: [{ condition: {}, actions: [go(3, { navigationType: "OVERLAY" })] }] };
  const root = page(
    node(1, { children: [
      node(11, { interactions: [link(2), link(null, { action: "BACK" }), link(12, { action: "SCROLL_TO" })] }),
      node(12, { interactions: [listed(set, { connectionType: "CONDITIONAL", conditionalActions: [{ condition: {}, actions: [go(2)] }, { actions: [inner] }] }, go(3))] }),
    ] }),
    node(2, { interactions: [link(3, { action: "SWAP" })] }),
    node(9, { nodeType: "SECTION", x: 500, y: 50, children: [node(3, { x: 20, y: 30 })] }),
  );
  assert.deepEqual(summary(root), [
    ["1:11", "NAVIGATE", "1:2", false], ["1:11", "SCROLL_TO", "1:12", false],
    ["1:12", "NAVIGATE", "1:2", false], ["1:12", "OVERLAY", "1:3", false], ["1:12", "NAVIGATE", "1:3", false],
    ["1:2", "SWAP", "1:3", false],
  ]);
  const [first] = edges(root).slice(-1);
  assert.deepEqual([first.to.x, first.to.y], [520, 80], "a screen in a section keeps its place in the page");
  assert.equal(new Set(edges(root).map((edge) => edge.key)).size, 6);
});

test("a missing destination is broken, and what the page does not show has no edge", () => {
  const root = page(
    node(1, { children: [
      node(11, { interactions: [link(99), link(99, { action: "OVERLAY" }), link(1), link(1, { action: "OVERLAY" }), link(21, { action: "SCROLL_TO" })] }),
      node(12, { visible: false, interactions: [link(2)] }),
      node(13, { interactions: [link(4)] }),
    ] }),
    node(2, { children: [node(21)] }),
    node(4, { visible: false }),
  );
  assert.deepEqual(summary(root), [
    ["1:11", "NAVIGATE", null, true], ["1:11", "OVERLAY", null, true], ["1:11", "NAVIGATE", "1:1", false],
    ["1:11", "OVERLAY", null, true], ["1:11", "SCROLL_TO", null, true],
  ]);
});

test("a variant swap is an edge between the variants, and not in each instance that inherits it", () => {
  const swap = (extra) => link(22, { action: "SWAP_STATE", trigger: "ON_HOVER", ...extra });
  const root = page(
    node(20, { isComponentSet: true, children: [node(21, { nodeType: "SYMBOL", interactions: [swap()] }), node(22, { nodeType: "SYMBOL" })] }),
    node(1, { children: [
      node(11, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:21" }, interactions: [swap({ inherited: true }), link(3, { inherited: true })] }),
      node(12, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:21" }, interactions: [link(98, { action: "SWAP_STATE" })] }),
    ] }),
    node(3),
  );
  assert.deepEqual(summary(root), [["1:21", "SWAP_STATE", "1:22", false], ["1:11", "NAVIGATE", "1:3", false]]);
  const doc = { id: "app", pages: [root], variables: [] };
  const [variant, screen] = edges(root).map((edge) => endsFor(doc, edge).map((item) => item.id));
  assert.deepEqual(variant, ["1:22"], "the variant that has the link is already there");
  assert.deepEqual(screen, ["1:20", "1:3"]);
});

test("the end of a scroll goes to another layer of its screen", () => {
  const inside = (id, extra) => node(0, { id: `20000000:${id}`, ...extra });
  const root = page(node(1, { children: [node(11, { interactions: [link(12, { action: "SCROLL_TO" })] }), node(12, { children: [node(13)] }),
    node(14, { nodeType: "INSTANCE", children: [inside(1, { children: [inside(2)] })] }),
    // An instance made in Braid has layers of its own in the file.
    node(15, { nodeType: "INSTANCE", children: [node(16)] })] }), node(2));
  assert.deepEqual(endsFor({ pages: [root] }, edges(root)[0]).map((item) => item.id), ["1:11", "1:12", "1:13", "1:14", "1:15", "1:16"],
    "Rust refuses the layers that an instance only takes from its component");
  assert.deepEqual(scrollTargets(root.children[0].children[2]), [], "a screen can be an instance too");
});

test("a curve leaves from the side of the layer and reaches the nearest side of the destination", () => {
  const ends = (...args) => { const [start, , , end] = curveOf(...args); return [start.x, start.y, end.x, end.y]; };
  const button = box(40, 100, 300, 50);
  assert.deepEqual(ends(button, box(470, 0, 390, 700)), [340, 125, 470, 125]);
  assert.deepEqual(ends(button, box(-470, 0, 390, 700)), [40, 125, -80, 125]);
  assert.deepEqual(ends(button, box(0, 900, 390, 700)), [190, 150, 190, 900]);
  assert.deepEqual(ends(button, box(0, -900, 390, 700)), [190, 100, 190, -200]);
  assert.deepEqual(ends(button, box(470, 400, 390, 700)), [340, 125, 470, 400], "it stays on the side when the layer is above it");
  // The control points leave and arrive straight, so the arrow points at the destination.
  const [start, out, into, end] = curveOf(button, box(470, 0, 390, 700));
  assert.ok(out.x > start.x && out.y === start.y && into.x < end.x && into.y === end.y);
  // Another edge with the same two ends stays apart, so each one can be dragged.
  assert.notDeepEqual(ends(button, box(470, 0, 390, 700), 1), ends(button, box(470, 0, 390, 700)));
  assert.notDeepEqual(ends(button, null, 1), ends(button, null));
  // They never leave the side of the destination, not even with more edges than the side has room for.
  for (let lane = 0; lane < 9; lane++) {
    const [, , x, y] = ends(button, box(470, 110, 300, 30), lane);
    assert.ok(x === 470 && y >= 110 && y <= 140, `lane ${lane} ends at ${x},${y}`);
  }
  // A screen that leads to itself still has a line.
  const [x1, y1, x2, y2] = ends(box(0, 0, 390, 700), box(0, 0, 390, 700));
  assert.ok(Math.hypot(x1 - x2, y1 - y2) > 100);
});

test("a dropped connection adds the link of the panel or changes only the action of its edge", () => {
  const first = link(2, { transition: "DISSOLVE", source: { keep: 1, actions: [go(2, { unknown: [1] })] } });
  const root = page(node(1, { interactions: [first, link(3)] }), node(2), node(3), node(4));
  const [layer] = root.children;
  assert.deepEqual(connect(layer, "1:4"), [
    { ...first, inherited: false }, { ...link(3), inherited: false }, { ...newLink("1:4"), inherited: false }]);
  // Rust writes the fields of a simple link in its source.
  assert.deepEqual(connect(layer, "1:4", edges(root)[0]), [
    { ...first, destinationId: "1:4", inherited: false }, { ...link(3), inherited: false }]);
  assert.deepEqual(connect(node(5), "1:4"), [{ ...newLink("1:4"), inherited: false }]);
});

test("changing one destination of a list keeps every other action byte for byte", () => {
  const set = { connectionType: "SET_VARIABLE", unknown: [1, { deep: null }] };
  const same = go(2, { transitionType: "DISSOLVE", future: 1 });
  const list = [set, { connectionType: "CONDITIONAL", conditions: [{ a: 1 }], conditionalActions: [
    { condition: { b: 2 }, actions: [structuredClone(same), { connectionType: "CLOSE" }] }, { extra: 1 }, { actions: [go(3, { navigationType: "OVERLAY" }), same] }] }, go(2)];
  const root = page(node(1, { interactions: [listed(...list)] }), node(2), node(3), node(4));
  const before = structuredClone(root);
  const all = edges(root);
  assert.deepEqual(all.map((edge) => edge.to.id), ["1:2", "1:3", "1:2", "1:2"]);
  const change = (edge) => connect(root.children[0], "1:4", edge)[0];
  const expected = structuredClone(listed(...list));
  expected.source.actions[1].conditionalActions[2].actions[0].transitionNodeID = guid(4);
  assert.deepEqual(change(all[1]), { ...expected, inherited: false });
  expected.source = structuredClone(listed(...list).source);
  expected.source.actions[1].conditionalActions[2].actions[1].transitionNodeID = guid(4);
  assert.deepEqual(change(all[2]), { ...expected, inherited: false });
  const others = (link) => JSON.stringify([link.source.keep, link.source.actions[0], link.source.actions[1].conditionalActions.slice(0, 2), link.source.actions[2]]);
  assert.equal(others(change(all[2])), others(listed(...list)));
  assert.deepEqual(root, before);
});
