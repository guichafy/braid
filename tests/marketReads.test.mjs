import assert from "node:assert/strict";
import { test } from "node:test";
import { marketReads } from "../src/lib/marketReads.ts";

const hour = 60 * 60 * 1000;

const settled = () => new Promise(setImmediate);

/** Each read waits for `answer`. */
function screen() {
  const asked = [];
  const waiting = [];
  const clock = { now: 5 * hour };
  const reads = marketReads((sources) => new Promise((resolve) => {
    asked.push(sources.join(" "));
    waiting.push(resolve);
  }), () => clock.now);
  const answer = async (failed = []) => {
    waiting.shift()(failed);
    await settled();
  };
  return { asked, answer, clock, reads };
}

test("a source is read once in an hour, also when two screens ask for it", async () => {
  const { asked, answer, clock, reads } = screen();
  const both = [reads.read(["a", "b"]), reads.read(["a", "b"])];
  await settled();
  assert.equal(reads.isRecent(["a"]), false);
  await answer([{ source: "b", reason: "Limite." }]);
  await Promise.all(both);
  assert.deepEqual(asked, ["a b"]);
  assert.deepEqual(reads.failures(["a", "b"]), [{ source: "b", reason: "Limite." }]);
  clock.now += hour - 1;
  await reads.read(["a", "b"]);
  assert.ok(reads.isRecent(["a", "b"]));
  assert.equal(asked.length, 1);
  clock.now += 1;
  void reads.read(["a"]);
  await settled();
  assert.deepEqual(asked, ["a b", "a"]);
  // A clock that goes back does not keep a read for longer.
  await answer();
  clock.now -= hour;
  assert.equal(reads.isRecent(["a"]), false);
});

test("only the source without a recent read is asked for, except when the person wants all of them", async () => {
  const { asked, answer, reads } = screen();
  reads.record("a");
  reads.record("b", "Limite.");
  void reads.read(["a", "b", "c"]);
  await settled();
  await answer();
  assert.deepEqual(reads.failures(["a", "b", "c"]), [{ source: "b", reason: "Limite." }]);
  void reads.read(["b"], true);
  await settled();
  await answer();
  assert.deepEqual(reads.failures(["b"]), []);
  assert.deepEqual(asked, ["c", "b"]);
});

test("a source that is turned off during its read is read again when it comes back", async () => {
  const { asked, answer, reads } = screen();
  void reads.read(["a", "b"]);
  await settled();
  reads.forget("a");
  await answer([{ source: "a", reason: "Limite." }]);
  assert.deepEqual([reads.isRecent(["a"]), reads.isRecent(["b"]), reads.failures(["a"])], [false, true, []]);
  void reads.read(["a", "b"]);
  await settled();
  assert.deepEqual(asked, ["a b", "a"]);
  await answer();
  reads.clear();
  assert.equal(reads.isRecent(["b"]), false);
});

test("a source disabled before a queued read starts is not cached", async () => {
  const { asked, answer, reads } = screen();
  void reads.read(["a"]);
  await settled();
  void reads.read(["b", "c"], true);
  reads.forget("b");
  await answer();
  await answer();
  assert.equal(reads.isRecent(["b"]), false);
  void reads.read(["b", "c"]);
  await settled();
  assert.deepEqual(asked, ["a", "c", "b"]);
  await answer();
});

test("a read that ends with an error does not stop the next ones", async () => {
  let fails = true;
  const reads = marketReads(async () => { if (fails) throw new Error("Offline"); return []; });
  await assert.rejects(reads.read(["a"]));
  fails = false;
  await reads.read(["a"]);
  assert.ok(reads.isRecent(["a"]));
});
