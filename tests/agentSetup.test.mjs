import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deliveryNames,
  activeLabel,
  distinctNames,
  isOn,
  isReplaced,
  itemsOn,
  marketState,
  packageOrigin,
  pendingChanges,
  returnChanges,
  setupStatus,
} from "../src/lib/agentSetup.ts";

const item = (id, state = "on", more = {}) => {
  const [kind, name] = id.split(":");
  return { id, kind, name, summary: "", detail: null, warnings: [], state, ...more };
};
const pkg = (key, items, more = {}) => ({
  key, kind: key.split(":")[0], name: key.split(":")[1], summary: "", source: "team/tools", version: "1.0.0", digest: "abc",
  docs: null, builtin: false, known: true, items, unsupported: [], ...more,
});
const setup = (more) => ({
  designSystem: "shadcn/ui", defaultKey: "shadcn", connected: true, customized: false, dismissed: false, braid: true,
  notice: null, connects: [], packages: [], repository: [], market: { sources: [], items: [], damaged: false }, ...more,
});
const delivery = (...ids) => ({
  agent: "Devin", partial: true, left: [], sent: ids.map((id) => ({ id, kind: "skill", name: id, from: "a", reason: null })),
});
const session = (...sent) => ({ connected: true, sent });
const none = { added: [], removed: [], changed: [] };

test("a project without its default, with it, and with its own choices", () => {
  assert.equal(setupStatus(setup({ connected: false, customized: true })), "Ainda não conectado");
  assert.equal(setupStatus(setup({})), "Segue o padrão do shadcn/ui");
  assert.equal(setupStatus(setup({ customized: true })), "Personalizado neste projeto");
});

test("a package says how many of its items are on, unless it is all of them", () => {
  const items = ["skill:a", "skill:b", "mcp:c"].map((id) => item(id));
  assert.equal(activeLabel(pkg("plugin:x", [...items, item("hook:d", "off")])), "3 de 4 itens ativos");
  assert.equal(activeLabel(pkg("plugin:x", [...items, item("hook:d", "review")])), "3 de 4 itens ativos");
  assert.equal(activeLabel(pkg("plugin:x", items)), "");
  assert.equal(activeLabel(pkg("plugin:x", [item("skill:a", "off")])), "0 de 1 item ativo");
  assert.equal(activeLabel(pkg("plugin:x", [])), "");
  // It is on, and only waits for a variable.
  assert.equal(activeLabel(pkg("plugin:x", [item("mcp:a", "needsKey")])), "");
});

test("only a connected session has pending changes", () => {
  const now = delivery("plugin:a/skill:x@111");
  assert.deepEqual(pendingChanges(now, { connected: false, sent: [] }), none);
  assert.deepEqual(pendingChanges(now, session("plugin:a/skill:x@111")), none);
  assert.deepEqual(pendingChanges(delivery("plugin:a/skill:x@111", "b/mcp:y@222"), session("braid/mcp:braid@app", "b/mcp:y@222")), {
    added: ["plugin:a/skill:x"], removed: ["braid/mcp:braid"], changed: [],
  });
});

test("the same item with new content is a pending change", () => {
  assert.deepEqual(pendingChanges(delivery("plugin:a/skill:x@222"), session("plugin:a/skill:x@111")), {
    added: [], removed: [], changed: ["plugin:a/skill:x"],
  });
  // The name can have the separator too.
  assert.deepEqual(pendingChanges(delivery("repository/mcp:a@b@222"), session("repository/mcp:a@b@111", "repository/mcp:a@c@111")), {
    added: [], removed: ["repository/mcp:a@c"], changed: ["repository/mcp:a@b"],
  });
});

test("following the default sends each item that it has on, with its content", () => {
  const items = [item("skill:a"), item("mcp:b", "needsKey"), item("mcp:c", "off"), item("hook:d", "review")];
  assert.deepEqual(items.map(isOn), [true, true, false, false]);
  assert.deepEqual(itemsOn(setup({ packages: [pkg("plugin:x", items, { digest: "one" }), pkg("skill:y", [item("skill:y")])] })), [
    { id: "plugin:x/skill:a", digest: "one" }, { id: "plugin:x/mcp:b", digest: "one" }, { id: "skill:y/skill:y", digest: "abc" },
  ]);
});

test("a hook that changed is another item of the same event", () => {
  const now = pkg("plugin:x", [item("skill:a"), item("hook:Stop:two", "off", { name: "Stop" })]);
  assert.equal(isReplaced(now, ["hook:Stop:one"]), true);
  assert.equal(isReplaced(now, ["hook:Stop:two"]), false);
  assert.equal(isReplaced(now, ["hook:StopFailure:one"]), false);
  assert.equal(isReplaced(now, ["skill:b"]), false);
});

test("items with the same name are told apart by their path, and then by their order", () => {
  const found = [
    { id: "1", kind: "skill", name: "deploy", path: ".claude/skills/deploy" },
    { id: "2", kind: "skill", name: "Deploy", path: ".agents/skills/deploy" },
    { id: "3", kind: "hook", name: "Stop", path: ".claude/settings.json" },
    { id: "4", kind: "hook", name: "Stop", path: ".claude/settings.json" },
    { id: "5", kind: "mcp", name: "deploy", path: ".mcp.json" },
  ];
  assert.deepEqual([...distinctNames(found).values()], [
    "Skill deploy em .claude/skills/deploy",
    "Skill Deploy em .agents/skills/deploy",
    "Hook Stop em .claude/settings.json, 1",
    "Hook Stop em .claude/settings.json, 2",
    "MCP deploy",
  ]);
});

test("two copies of a repository skill keep their own names in what the agent gets", () => {
  const found = [
    { id: "skill:.claude/skills/deploy", kind: "skill", name: "deploy", path: ".claude/skills/deploy" },
    { id: "skill:.agents/skills/deploy", kind: "skill", name: "deploy", path: ".agents/skills/deploy" },
  ];
  const names = deliveryNames({
    agent: "Devin", partial: false,
    sent: [{ id: "repository/skill:.claude/skills/deploy@abc", kind: "skill", name: "deploy", from: "", reason: null }],
    left: [
      { id: "repository/skill:.agents/skills/deploy@def", kind: "skill", name: "deploy", from: "", reason: "Desligado" },
      { id: "plugin:tools/skill:deploy@1", kind: "skill", name: "deploy", from: "tools", reason: "Desligado" },
      { id: "repository/skill:gone@", kind: "skill", name: "gone", from: "", reason: "Não está mais no repositório." },
    ],
  }, found);
  assert.deepEqual([...names.values()], [
    "Skill deploy em .claude/skills/deploy", "Skill deploy em .agents/skills/deploy", "Skill deploy", "Skill gone",
  ]);
});

test("an offer is in the project only when it came from the same source", () => {
  const offer = { id: "lint", source: "team/tools", server: false };
  const project = (more) => setup({ packages: [pkg("skill:lint", [item("skill:lint")], more)] });
  assert.equal(marketState(project({}), offer), "installed");
  assert.equal(marketState(project({ source: "other/tools" }), offer), "taken");
  // Only the name is known, so it has to be reviewed here.
  assert.equal(marketState(project({ known: false, source: "" }), offer), "available");
  assert.equal(marketState(project({}), { ...offer, server: true }), "available");
  // What the default has is not in a project that does not use it.
  assert.equal(marketState({ ...project({}), connected: false }, offer), "available");
});

test("going back to the default lists each thing that changes", () => {
  const own = setup({
    customized: true,
    packages: [
      pkg("plugin:shadcn", [item("skill:shadcn"), item("mcp:shadcn", "off")]),
      pkg("skill:lint", [item("skill:lint")]),
      pkg("mcp:docs", [item("mcp:docs")], { version: "2.0.0" }),
    ],
  });
  const standard = setup({
    packages: [
      pkg("plugin:shadcn", [item("skill:shadcn", "off"), item("mcp:shadcn")]),
      pkg("mcp:docs", [item("mcp:docs", "needsKey")]),
      pkg("plugin:team", [item("skill:test"), item("hook:check", "off")]),
    ],
  });
  assert.deepEqual(returnChanges(own, standard), [
    { id: "skill:lint", name: "Skill lint", change: "sai do projeto" },
    { id: "plugin:shadcn/skill:shadcn", name: "Skill shadcn, do plugin shadcn", change: "volta a ficar desligado" },
    { id: "plugin:shadcn/mcp:shadcn", name: "MCP shadcn, do plugin shadcn", change: "volta a ficar ligado" },
    { id: "mcp:docs", name: "MCP docs", change: "volta à versão 1.0.0" },
    { id: "plugin:team/skill:test", name: "Skill test, do plugin team", change: "volta a ficar ligado" },
  ]);
  assert.deepEqual(returnChanges(standard, standard), []);
  // Other files with the same version are not the same content.
  const other = setup({ packages: standard.packages.map((it) => it.key === "mcp:docs" ? { ...it, digest: "def" } : it) });
  assert.deepEqual(returnChanges(other, standard), [{ id: "mcp:docs", name: "MCP docs", change: "volta ao conteúdo do padrão" }]);
});

test("the origin of a package is honest about what is not known or cannot be shown", () => {
  const origin = (more) => packageOrigin(pkg("skill:a", [], more));
  assert.equal(origin({}), "team/tools · versão 1.0.0");
  assert.equal(origin({ version: "a".repeat(40) }), "team/tools · commit aaaaaaa");
  assert.equal(origin({ builtin: true, source: "braid" }), "Acompanha o Braid · versão 1.0.0");
  assert.equal(origin({ source: "" }), "A origem não aparece porque pode ser privada · versão 1.0.0");
  assert.equal(origin({ known: false, source: "", version: "" }), "Só o nome é conhecido neste computador");
  // The default has it, and only the project still does not.
  assert.equal(origin({ known: false }), "team/tools · versão 1.0.0");
  assert.equal(origin({ known: false, source: "" }), "A origem não aparece porque pode ser privada · versão 1.0.0");
});
