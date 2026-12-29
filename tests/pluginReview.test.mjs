import assert from "node:assert/strict";
import { test } from "node:test";
import { counted, eventNote, receivedBy, reviewedItems, updateSummary } from "../src/lib/pluginReview.ts";

const item = (id, more = {}) => {
  const [kind, name] = id.split(":");
  return { id, kind, name, summary: "", detail: null, remote: false, warnings: [], state: "on", ...more };
};
const review = (items, more = {}) => ({
  token: "one", listedAs: null, repository: "team/flow", commit: "a".repeat(40), update: false, on: items.map(({ id }) => id),
  changes: null, previousRepository: null, removed: [], agents: [], depends: [], taken: [], leftOut: [],
  package: { key: "plugin:flow", kind: "plugin", name: "flow", items, unsupported: [] }, ...more,
});
const nothing = { items: [], files: [], total: 0 };

test("the items of a review are apart by what they do, with what changed and what warns first", () => {
  const groups = reviewedItems(review([
    item("hook:Stop:1"), item("hook:Stop:2", { warnings: ["Pode baixar código."] }), item("hook:Start:3"),
    item("mcp:local"), item("mcp:cloud", { remote: true }), item("skill:deploy"),
  ], {
    changes: { ...nothing, items: [{ id: "hook:Start:3", change: "edited" }] },
    depends: [{ id: "hook:Stop:1", with: "skill:deploy" }], taken: [{ id: "mcp:local", with: "team" }],
  }));
  assert.deepEqual(groups.hooks.map(({ label, change }) => [label, change]),
    [["Hook Start", "edited"], ["Hook Stop, 2", undefined], ["Hook Stop, 1", undefined]]);
  assert.deepEqual(groups.hooks[2].depends, [{ id: "skill:deploy", label: "Skill deploy" }]);
  assert.deepEqual([groups.local.map((it) => it.takes), groups.remote.map((it) => it.label)], [["team"], ["MCP cloud"]]);
});

test("an update only says that nothing changed when it is known", () => {
  const items = [item("skill:a"), item("hook:Stop:1")];
  assert.equal(updateSummary(review(items)), null);
  const of = (more) => updateSummary(review(items, { update: true, changes: nothing, ...more }));
  assert.equal(of({}).nothing, true);
  assert.equal(of({}).unknown, false);
  for (const more of [
    { changes: { ...nothing, items: [{ id: "skill:a", change: "new" }] } },
    { changes: { ...nothing, files: [{ path: "a", change: "new" }], total: 1 } },
    { removed: [{ kind: "skill", name: "old" }] }, { previousRepository: "other/flow" }, { changes: null },
  ]) assert.equal(of(more).nothing, false, JSON.stringify(more));
  assert.equal(of({ changes: null }).unknown, true);
  const { items: rows } = of({
    changes: { ...nothing, items: [{ id: "skill:a", change: "new" }, { id: "hook:Stop:1", change: "edited" }] },
    removed: [{ kind: "command", name: "ship" }, { kind: "mcp", name: "docs" }],
  });
  assert.deepEqual(rows.map(({ label, change }) => `${change} ${label}`), ["edited Hook Stop", "removed MCP docs", "new Skill a", "removed Comando ship"]);
});

test("each agent is told by what is on, without what waits for a key", () => {
  const items = [item("skill:a"), item("skill:b"), item("command:c"), item("hook:Stop:1"), item("mcp:cloud", { state: "needsKey" })];
  const agents = [{ name: "Claude Code", receives: items.map(({ id }) => id) }, { name: "Codex", receives: ["skill:a", "skill:b", "mcp:cloud"] }, { name: "Personalizado", receives: ["mcp:cloud"] }];
  const lines = (on) => receivedBy(review(items, { agents }), new Set(on)).map(({ name, receives, misses }) => [name, receives, misses]);
  assert.deepEqual(lines(items.map(({ id }) => id)), [
    ["Claude Code", "1 hook, 2 skills e 1 comando", ""], ["Codex", "2 skills", "1 hook e 1 comando"], ["Personalizado", "", "1 hook, 2 skills e 1 comando"],
  ]);
  assert.deepEqual(lines(["skill:a"])[2], ["Personalizado", "", "1 skill"]);
});

test("counts and events are told in plain words", () => {
  assert.equal(counted([]), "");
  assert.equal(counted([item("agent:a")]), "1 subagente");
  assert.equal(eventNote("Stop"), "quando o agente termina uma resposta");
  assert.equal(eventNote("toString"), "");
});
