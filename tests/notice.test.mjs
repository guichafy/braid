import test from "node:test";
import assert from "node:assert/strict";
import { noticeDuration } from "../src/lib/notice.ts";

test("a notice stays longer when there is more to read, within limits", () => {
  assert.equal(noticeDuration(""), 3500);
  assert.equal(noticeDuration("x".repeat(58)), 3500);
  assert.equal(noticeDuration("x".repeat(100)), 6000);
  assert.equal(noticeDuration("x".repeat(166)), 9960);
  assert.equal(noticeDuration("x".repeat(5000)), 10_000);
});
