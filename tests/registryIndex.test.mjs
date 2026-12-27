import assert from "node:assert/strict";
import test from "node:test";
import { refreshIndex, sourceReader } from "../src/lib/registryIndex.ts";

const item = (id, kind = "ui") => ({ id, kind, description: "" });
const page = (items, next = null, failed = []) => ({ items, next, failed });
const noop = () => {};

test("second page failure keeps the previous source", async () => {
  const offsets = [];
  const previous = { source: "@team", items: [item("@team/old")], stale: false };
  const results = [];
  const read = sourceReader(async (source, query, kind, offset) => {
    assert.equal(query, "");
    assert.equal(kind, null);
    if (source === "@shadcn") return page([item("@shadcn/avatar")]);
    offsets.push(offset);
    return offset ? page([], null, ["@team"]) : page([item("@team/new")], 50);
  });
  await refreshIndex(["@team", "@shadcn", "@team"], new AbortController().signal, noop, read,
    async (source, items) => results.push({ source, items: items ?? previous.items, stale: items === null }));
  const [failed, healthy] = results;
  assert.deepEqual(offsets, [0, 50]);
  assert.deepEqual(failed.items, previous.items);
  assert.equal(failed.stale, true);
  assert.equal(healthy.stale, false);
  assert.deepEqual(healthy.items, [item("@shadcn/avatar")]);
});

test("empty filtered pages, qualified ids and duplicates", async () => {
  const progress = [];
  const read = sourceReader(async (_, q, k, offset) => !offset ? page([item("@team/demo", "block")], 50)
    : page([item("menu", "component"), item("@team/menu"), item("@other/menu"), item("../bad")]));
  assert.deepEqual(await read("@team", new AbortController().signal, n => progress.push(n)), [item("@team/menu", "component")]);
  assert.deepEqual(progress, [0, 1]);
});

test("cancel discards in-flight page and skips other sources", async () => {
  const abort = new AbortController();
  const calls = [];
  await refreshIndex(["@team", "@other"], abort.signal, noop, sourceReader(async source => {
    calls.push(source);
    abort.abort();
    return page([item("@team/new")], 50);
  }), async () => calls.push("saved"));
  assert.deepEqual(calls, ["@team"]);
});

test("rejects a stalled cursor", async () => {
  await assert.rejects(sourceReader(async () => page([], 0))("@team", new AbortController().signal, noop));
});

test("an oversized source stops early, keeps its previous index and allows the next source", async () => {
  const previous = [item("@team/old")];
  const results = [];
  const calls = [];
  const read = sourceReader(async (source, query, kind, offset) => {
    calls.push([source, offset]);
    if (source === "@shadcn") return page([item("avatar")]);
    if (!offset) return page(Array.from({ length: 50_000 }, (_, i) => item("widget-" + i)), 50_000);
    return offset === 50_000 ? page([item("overflow")], 50_001) : page([]);
  });
  await refreshIndex(["@team", "@shadcn"], new AbortController().signal, noop, read,
    async (source, items) => results.push({ source, items: items ?? previous, stale: items === null }));
  assert.deepEqual(calls, [["@team", 0], ["@team", 50_000], ["@shadcn", 0]]);
  assert.deepEqual(results, [
    { source: "@team", items: previous, stale: true },
    { source: "@shadcn", items: [item("@shadcn/avatar")], stale: false },
  ]);
});
