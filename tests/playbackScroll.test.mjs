import assert from "node:assert/strict";
import test from "node:test";
import { scrollDelta, transitionScroll } from "../src/prototype/usePlaybackScroll.ts";

test("back restores the visit, forward needs preserve and an explicit reset wins", () => {
  const move = (action, reverse = false) => transitionScroll({ reverse, link: { source: { actions: [action] } } });
  assert.equal(transitionScroll(null), "reset");
  assert.equal(move({}), "reset");
  assert.equal(move({}, true), "restore");
  assert.equal(move({ transitionPreserveScroll: true }), "preserve");
  assert.equal(move({ transitionPreserveScroll: true }, true), "restore");
  assert.equal(move({ transitionPreserveScroll: true, transitionResetScrollPosition: true }), "reset");
  assert.equal(move({ transitionResetScrollPosition: true }, true), "reset");
});

test("a signed scroll offset is in design units inside a scaled frame and visual units outside", () => {
  const layer = { left: 75, top: 550 };
  const viewport = { left: 25, top: 50 };
  const action = { extraScrollOffset: { x: 20, y: -50 } };
  const link = { source: { actions: [action] } };
  assert.deepEqual(scrollDelta(layer, viewport, link, 0.5, true), { left: 120, top: 950 });
  assert.deepEqual(scrollDelta(layer, viewport, link, 0.5, false), { left: 60, top: 475 });
  action.extraScrollOffset = { x: Infinity, y: "30" };
  assert.deepEqual(scrollDelta(layer, viewport, link, 2, true), { left: 25, top: 250 });
});
