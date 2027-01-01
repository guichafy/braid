import assert from "node:assert/strict";
import test from "node:test";
import { hasPinnedLayers, pinnedStyle } from "../src/prototype/pinned.ts";
import { scrollDelta, transitionScroll } from "../src/prototype/usePlaybackScroll.ts";

test("the version of a link decides where the next screen opens, in both ways", () => {
  const both = (action, rule) => [false, true].map((reverse) => transitionScroll({ reverse, link: { source: { ...rule, actions: [action] } } }));
  const [keep, reset] = [{ transitionPreserveScroll: true }, { transitionResetScrollPosition: true }];
  assert.equal(transitionScroll(null), "top");
  // As in Figma, a link from before May 2023 remembers nothing.
  assert.deepEqual([both({}), both(keep), both(reset), both({ ...keep, ...reset })], [["top", "top"], ["keep", "keep"], ["top", "top"], ["top", "top"]]);
  const current = { stateManagementVersion: 1 };
  assert.deepEqual([both({}, current), both(keep, current), both(reset, current)], [["last", "last"], ["last", "last"], ["top", "last"]]);
  // A link that comes back has its own version and option. In the older rule, the link that opened the screen still asks for its place.
  const came = (action, by) => transitionScroll({ reverse: true, link: { source: { actions: [action] } }, by: { source: by } });
  assert.deepEqual([came({}, { ...current, actions: [{}] }), came(keep, { ...current, actions: [reset] })], ["last", "top"]);
  assert.deepEqual([came(keep, { actions: [{}] }), came({}, { actions: [{}] }), came(keep, { actions: [reset] })], ["keep", "top", "top"]);
  // A link that the editor still has to save will have the current rule.
  assert.equal(transitionScroll({ reverse: false, link: {} }), "last");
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

const node = (fields = {}) => ({ x: 0, y: 0, width: 40, height: 20, children: [], ...fields });
const FIXED = "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME", STICKY = "STICKY_SCROLLS";

test("pinned layers are found at any depth up to the next scrolling frame", () => {
  const group = (child, fields) => node({ children: [node({ ...fields, children: [child] })] });
  for (const scrollBehavior of [FIXED, STICKY]) assert.equal(hasPinnedLayers(group(node({ scrollBehavior }))), true);
  assert.equal(hasPinnedLayers(group(node({ scrollBehavior: "SCROLLS" }))), false);
  assert.equal(hasPinnedLayers(group(node({ scrollBehavior: FIXED }), { scrollDirection: "NONE" })), true);
  assert.equal(hasPinnedLayers(group(node({ scrollBehavior: FIXED }), { scrollDirection: "VERTICAL" })), false);
  assert.equal(hasPinnedLayers(group(node(), { scrollDirection: "VERTICAL", scrollBehavior: FIXED })), true);
});

test("a sticky layer follows the active axes from its place in the content to the end of its container", () => {
  const sticky = node({ x: 5, y: 10, scrollBehavior: STICKY });
  const area = { x: 0, y: 0, horizontal: false, vertical: true };
  assert.equal(pinnedStyle(node(), area), undefined);
  assert.equal(pinnedStyle(sticky, undefined), undefined);
  assert.equal(pinnedStyle(sticky, area).translate, "0px max(0px, calc(var(--scroll-y) - 10px))");
  assert.equal(pinnedStyle(sticky, { ...area, horizontal: true, vertical: false }).translate, "max(0px, calc(var(--scroll-x) - 5px)) 0px");
  // 100 px down the content, inside a section of 300 × 200.
  const section = { x: 20, y: 100, horizontal: true, vertical: true, width: 300, height: 200 };
  assert.equal(pinnedStyle(sticky, section).translate,
    "clamp(0px, calc(var(--scroll-x) - 25px), 255px) clamp(0px, calc(var(--scroll-y) - 110px), 170px)");
  assert.equal(pinnedStyle({ ...sticky, scrollBehavior: FIXED }, section).translate, "var(--scroll-x) var(--scroll-y)");
});
