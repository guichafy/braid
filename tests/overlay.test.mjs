import assert from "node:assert/strict";
import test from "node:test";
import { newLink } from "../src/lib/prototype.ts";
import { overlayFrames, overlayPosition } from "../src/prototype/overlay.ts";

const viewport = { width: 390, height: 800 };
const frame = { width: 255, height: 100 };
const anchor = { x: 70, y: 133 };
const link = { ...newLink("alert"), action: "OVERLAY" };

test("overlay presets use the viewport regardless of the trigger position", () => {
  for (const [overlayPositionType, x, y] of [
    [undefined, 67.5, 350], ["CENTER", 67.5, 350],
    ["TOP_LEFT", 0, 0], ["TOP_CENTER", 67.5, 0], ["TOP_RIGHT", 135, 0],
    ["BOTTOM_LEFT", 0, 700], ["BOTTOM_CENTER", 67.5, 700], ["BOTTOM_RIGHT", 135, 700],
  ]) {
    assert.deepEqual(overlayPosition({ ...frame, overlayPositionType }, viewport, anchor, link), { x, y });
  }
});

test("manual positions add signed Kiwi offsets to the trigger and ignore invalid coordinates", () => {
  const manual = { ...frame, overlayPositionType: "MANUAL" };
  const at = (origin, overlayRelativePosition) => overlayPosition(manual, viewport, origin,
    { ...link, source: { actions: [{ overlayRelativePosition }] } });
  assert.deepEqual(at(anchor, { x: -8, y: 5 }), { x: 62, y: 138 });
  assert.deepEqual(at(null, { x: 12, y: 30 }), { x: 12, y: 30 });
  assert.deepEqual(at(anchor, { x: "20", y: Infinity }), anchor);
  assert.deepEqual(overlayPosition(manual, viewport, anchor, link), anchor);
});

test("closing an overlay reverses its entrance unless the close action supplies an exit", () => {
  const opening = { ...link, transition: "MOVE_FROM_BOTTOM" };
  const enter = [{ translate: "0px 800px" }, { translate: "0px 0px" }];
  // The dialog crosses the whole viewport, whatever its own size.
  assert.deepEqual(overlayFrames(opening, false, viewport).frames, enter);
  assert.deepEqual(overlayFrames(opening, true, viewport).frames, [...enter].reverse());
  for (const transition of ["SLIDE_OUT_TO_LEFT", "MOVE_OUT_TO_LEFT"]) {
    const close = { ...link, action: "CLOSE", transition, durationMs: 120, easing: "LINEAR" };
    assert.deepEqual(overlayFrames(close, true, viewport), {
      frames: [{ translate: "0px" }, { translate: "-390px" }], duration: 120, easing: "linear",
    });
  }
  assert.deepEqual(overlayFrames({ ...link, transition: "DISSOLVE" }, true, viewport).frames, [{ opacity: 1 }, { opacity: 0 }]);
  assert.equal(overlayFrames(link, false, viewport), null);
  assert.equal(overlayFrames({ ...opening, durationMs: 0 }, true, viewport), null);
});
