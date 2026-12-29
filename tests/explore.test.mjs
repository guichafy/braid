import assert from "node:assert/strict";
import { test } from "node:test";
import { failuresByReason, offersOf, searchOffers } from "../src/lib/explore.ts";

const item = (id, more = {}) => ({ id, source: "team/tools", version: "1.0.0", summary: "", package: null, docs: "", server: false, ...more });
const plugin = (name, more = {}) => ({ name, source: "team/market", version: null, summary: "", docs: "", blocked: null, ...more });
const installed = (entry, more = {}) => ({
  key: `plugin:${entry}-inside`, kind: "plugin", name: `${entry}-inside`, summary: "", source: "team/market", version: "1.0.0", docs: null,
  builtin: false, entry, known: true, digest: "abc", items: [], unsupported: [], ...more,
});
const setup = ({ items = [], plugins = [], packages = [], off = [], connected = true }) => ({
  connected, packages, market: {
    damaged: false, items, plugins,
    sources: ["team/tools", "team/market"].map((id) => ({ id, name: id === "team/market" ? "Plugins da equipe" : "Ferramentas", enabled: !off.includes(id), custom: true })),
  },
});
const names = (offers) => offers.map(({ label }) => label);
const all = { query: "", source: "", kind: "all" };

test("every offer is in one order, with what cannot be installed at the end", () => {
  const offers = offersOf(setup({
    items: [item("review"), item("docs", { server: true })],
    plugins: [plugin("a-blocked", { blocked: "Distribuído pelo npm" }), plugin("Zeta"), plugin("área")],
  }));
  assert.deepEqual(names(offers), ["Plugin área", "MCP docs", "Skill review", "Plugin Zeta", "Plugin a-blocked"]);
  assert.deepEqual(names(searchOffers(offers, { ...all, kind: "plugin" })), ["Plugin área", "Plugin Zeta", "Plugin a-blocked"]);
  assert.deepEqual(names(searchOffers(offers, { ...all, source: "team/tools" })), ["MCP docs", "Skill review"]);
});

test("a search needs every word, ignores accents, and a name comes before a description", () => {
  const offers = offersOf(setup({ plugins: [
    plugin("audit", { summary: "Revisão de commit" }), plugin("commit-tools"), plugin("pre-commit"), plugin("commit-old", { blocked: "Distribuído pelo npm" }),
  ] }));
  const search = (query) => names(searchOffers(offers, { ...all, query }));
  assert.deepEqual(search(" Commit "), ["Plugin commit-tools", "Plugin pre-commit", "Plugin audit", "Plugin commit-old"]);
  assert.deepEqual(search("revisao commit"), ["Plugin audit"]);
  assert.deepEqual(search("equipe tools"), ["Plugin commit-tools"]);
  assert.deepEqual(search("nothing"), []);
});

test("an installed plugin is known by its entry, and stays when its source is off", () => {
  const packages = [installed("flow"), installed("gone"), { ...installed("lost"), known: false }, { ...installed(null), builtin: true }];
  const offers = offersOf(setup({ plugins: [plugin("flow"), plugin("flow-inside"), plugin("lost"), plugin("flow", { source: "team/tools" })], packages }));
  assert.deepEqual(offers.filter((it) => it.installed).map(({ name, source }) => `${name} ${source}`), ["flow team/market", "gone team/market"]);
  assert.deepEqual(names(searchOffers(offers, { ...all, kind: "installed" })), ["Plugin flow de team/market", "Plugin gone"]);
  // An incompatible version of what is installed is not something that the person cannot have.
  assert.equal(offersOf(setup({ plugins: [plugin("flow", { blocked: "Distribuído pelo npm" })], packages }))[0].blocked, false);
  assert.ok(offersOf(setup({ plugins: [plugin("flow")], packages, connected: false })).every((it) => !it.installed));
});

test("a name that repeats has its source, and only then", () => {
  const offers = offersOf(setup({
    items: [item("twin")], plugins: [plugin("twin"), plugin("Twin", { source: "team/tools" }), plugin("other")],
  }));
  assert.deepEqual(names(offers).sort(), ["Plugin Twin de team/tools", "Plugin other", "Plugin twin de team/market", "Skill twin"]);
  assert.equal(new Set(names(offers)).size, 4);
});

test("a source that is off only keeps what is in the project", () => {
  const packages = [{ ...installed(null), key: "skill:kept", kind: "skill", name: "kept", source: "team/tools" }];
  assert.deepEqual(names(offersOf(setup({ items: [item("kept"), item("other")], packages, off: ["team/tools"] }))), ["Skill kept"]);
});

test("sources that failed for the same reason are told together", () => {
  const failed = [{ source: "team/a", reason: "Limite." }, { source: "team/b", reason: "Sem rede." }, { source: "team/c", reason: "Limite." }];
  assert.deepEqual(failuresByReason(failed, new Map([["team/a", "Equipe"]])),
    [{ reason: "Limite.", sources: "Equipe, team/c" }, { reason: "Sem rede.", sources: "team/b" }]);
});
