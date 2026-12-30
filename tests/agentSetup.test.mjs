import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deliveryNames,
  activeLabel,
  defaultKeyOf,
  defaultNames,
  distinctNames,
  hasOwnKeys,
  isOn,
  isReplaced,
  itemsOn,
  keyState,
  leftOut,
  marketState,
  packageOrigin,
  pendingChanges,
  returnChanges,
  setupStatus,
  toolkitFailure,
  toolkitOffer,
  usesKey,
  waitingForKey,
} from "../src/lib/agentSetup.ts";

const item = (id, state = "on", more = {}) => {
  const [kind, name] = id.split(":");
  return { id, kind, name, summary: "", detail: null, warnings: [], state, ...more };
};
const pkg = (key, items, more = {}) => ({
  key, kind: key.split(":")[0], name: key.split(":")[1], summary: "", source: "team/tools", version: "1.0.0", digest: "abc",
  docs: null, builtin: false, entry: null, known: true, items, unsupported: [], ...more,
});
const setup = (more) => ({
  profile: "shadcn-ui", designSystem: "shadcn/ui", defaultKey: "shadcn", connected: true, customized: false, dismissed: false, braid: true,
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

test("defaults with the same name are told apart, and the one of the app is never another", () => {
  const names = (...defaults) => [...defaultNames(defaults.map(([key, name]) => ({ key, name }))).values()];
  assert.deepEqual(names(["shadcn", "shadcn/ui"], ["marca", "Marca"]), ["shadcn/ui", "Marca"]);
  assert.deepEqual(names(["shadcn", "shadcn/ui"], ["a", "Shadcn/UI"], ["b", "Marca"], ["c", "marca"], ["d", ""]), [
    "shadcn/ui · do Braid", "Shadcn/UI · perfil a", "Marca · perfil b", "marca · perfil c", "Perfil d",
  ]);
  // A name can also be the one that another profile gets.
  const crafted = names(["a", "Marca"], ["b", "Marca"], ["c", "Marca · perfil a"]);
  assert.equal(new Set(crafted).size, 3);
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
    { id: "plugin:shadcn/skill:shadcn", name: "Skill shadcn, do plugin shadcn", change: "passa a ficar desligado" },
    { id: "plugin:shadcn/mcp:shadcn", name: "MCP shadcn, do plugin shadcn", change: "passa a ficar ligado" },
    { id: "mcp:docs", name: "MCP docs", change: "passa para a versão 1.0.0" },
    { id: "plugin:team/skill:test", name: "Skill test, do plugin team", change: "passa a ficar ligado" },
  ]);
  assert.deepEqual(returnChanges(standard, standard), []);
  // Other files with the same version are not the same content.
  const other = setup({ packages: standard.packages.map((it) => it.key === "mcp:docs" ? { ...it, digest: "def" } : it) });
  assert.deepEqual(returnChanges(other, standard), [{ id: "mcp:docs", name: "MCP docs", change: "passa a ter o conteúdo do padrão" }]);
  // And they can be off there, which is another thing that changes.
  const off = setup({ packages: [pkg("skill:shared", [item("skill:shared", "off")])] });
  const on = setup({ packages: [pkg("skill:shared", [item("skill:shared")], { digest: "def" })] });
  assert.deepEqual(returnChanges(on, off).map(({ change }) => change), ["passa a ter o conteúdo do padrão", "passa a ficar desligado"]);
});

test("the default of a profile is the one of shadcn/ui, or its own", () => {
  assert.equal(defaultKeyOf({ id: "shadcn-ui", spec: "shadcn-registry" }), "shadcn");
  assert.equal(defaultKeyOf({ id: "marca", spec: "local-custom" }), "marca");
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

const connects = (...ids) => ids.map((id) => {
  const [from, own] = id.split("/");
  const [kind, name] = own.split(":");
  return { id, kind, name, from: from.split(":")[1], digest: "abc" };
});
const official = (items = [item("skill:shadcn"), item("mcp:shadcn")]) =>
  pkg("plugin:shadcn", items, { builtin: true, source: "braid", version: "4.24.1" });
const [skill, mcp] = ["plugin:shadcn/skill:shadcn", "plugin:shadcn/mcp:shadcn"];
const offered = (project, onlyServers) => toolkitOffer(project, true, onlyServers);
const opened = (more) => setup({ connected: false, packages: [official()], connects: connects(skill, mcp), ...more });

test("the chat offers shadcn/ui only while the project can still be connected", () => {
  assert.deepEqual(offered(opened()), {
    text: "Conecte a skill e o MCP oficiais para o agente consultar componentes e registries. O npx baixa shadcn@4.24.1.", names: [],
  });
  for (const change of [{ connected: true }, { dismissed: true }, { defaultKey: "minha-marca" }, { connects: [] }]) {
    assert.equal(offered(opened(change)), null);
  }
  // The profile of shadcn/ui is also the one of a project that nobody configured, such as one in Vue.
  assert.equal(toolkitOffer(opened(), false), null);
  const team = opened({ customized: true });
  assert.deepEqual(toolkitOffer(team, false), offered(team));
  assert.match(toolkitOffer(opened({ customized: true, connects: [] }), false).text, /revise cada um/);
  for (const change of [{ connected: true }, { dismissed: true }, { defaultKey: "minha-marca" }]) {
    assert.equal(toolkitOffer({ ...team, ...change }, false), null);
  }
});

test("the offer only promises what connecting turns on, and names everything else", () => {
  const text = (...ids) => offered(opened({ connects: connects(...ids) }));
  assert.deepEqual(text(skill, "plugin:team/hook:Stop", "mcp:memory/mcp:memory"), {
    text: "Conecte a skill oficial para o agente consultar componentes e registries.",
    names: [["Também entram, se o agente os aceitar:", ["Hook Stop", "MCP memory"]]],
  });
  assert.equal(text(mcp).text, "Conecte o MCP oficial para o agente consultar componentes e registries. O npx baixa shadcn@4.24.1.");
  assert.deepEqual(text("plugin:team/skill:lint"), {
    text: "Conecte o projeto ao padrão do shadcn/ui.", names: [["Também entram:", ["Skill lint"]]],
  });
  // Another plugin with the same name is not the official one.
  const other = opened({ packages: [pkg("plugin:shadcn", [item("skill:shadcn")])] });
  assert.deepEqual(offered(other).names, [["Também entram:", ["Skill shadcn", "MCP shadcn"]]]);
  // The choice of the team counts, even when connecting approves nothing of it.
  assert.match(offered(opened({ customized: true, connects: [] })).text, /revise cada um/);
});

test("the offer does not say that every agent takes hooks, commands and subagents", () => {
  const label = (...ids) => offered(opened({ connects: connects(skill, mcp, ...ids) })).names[0][0];
  for (const kind of ["hook", "command", "agent"]) {
    assert.equal(label("plugin:team/skill:lint", `plugin:team/${kind}:x`), "Também entram, se o agente os aceitar:");
  }
  assert.equal(label("plugin:team/skill:lint", "plugin:team/mcp:docs"), "Também entram:");
});

test("the offer for an agent that only takes MCPs promises nothing else, and still names every item", () => {
  const offer = (...ids) => offered(opened({ connects: connects(...ids) }), true);
  const rest = "Este agente só recebe MCPs. Ficam ligados só para os outros agentes:";
  assert.deepEqual(offer(skill, mcp, "plugin:team/hook:Stop", "mcp:memory/mcp:memory"), {
    text: "Conecte o MCP oficial para o agente consultar componentes e registries. O npx baixa shadcn@4.24.1.",
    // It says by itself whether it takes a remote one.
    names: [["Também entram, se o agente os aceitar:", ["MCP memory"]], [rest, ["Skill shadcn", "Hook Stop"]]],
  });
  assert.deepEqual(offer(mcp).names, []);
  // Nothing of it reaches this agent.
  assert.deepEqual(offer(skill, "plugin:team/command:lint"), {
    text: "Conecte o projeto ao padrão do shadcn/ui.", names: [[rest, ["Skill shadcn", "Comando lint"]]],
  });
  assert.equal(offered(opened({ connected: true }), true), null);
});

test("the failure of the MCP of shadcn is of this session, and says what the agent still has", () => {
  const now = setup({ packages: [official()] });
  const failed = [`${mcp}@abc`];
  assert.equal(toolkitFailure(now, { sent: [`${skill}@abc`], failed }), "O MCP do shadcn não iniciou. O agente segue com a skill e a CLI.");
  assert.equal(toolkitFailure(now, { sent: [], failed }), "O MCP do shadcn não iniciou. O agente segue com a CLI.");
  assert.equal(toolkitFailure(now, { sent: [], failed: ["braid/mcp:braid@app", "repository/mcp:shadcn@abc"] }), "");
  // The person turned it off since then.
  assert.equal(toolkitFailure(setup({ packages: [official([item("mcp:shadcn", "off")])] }), { sent: [], failed }), "");
  assert.equal(toolkitFailure(setup({}), { sent: [], failed }), "");
});

test("what the repository has and is not included takes one line", () => {
  const found = (id, state = "excluded", within = []) => ({ ...item(id), path: id, hash: "a", blocked: null, state, within });
  const line = (repository, only) => leftOut({ repository }, only);
  const agents = found("instructions:AGENTS.md");
  assert.equal(line([]), "");
  assert.equal(line([found("skill:a", "included")]), "");
  assert.equal(line([agents, found("skill:a", "included")]), "AGENTS.md não incluído");
  assert.equal(line([found("mcp:a", "review")]), "1 item do repositório não incluído");
  assert.equal(line([agents, found("mcp:a", "review")]), "2 itens do repositório não incluídos");
  // An agent that only takes servers.
  assert.equal(line([agents], true), "");
  assert.equal(line([agents, found("mcp:a")], true), "1 item do repositório não incluído");
  // Another file brings it, as in the projects that the app creates, while the person has that one included.
  const [claude, inside] = ["instructions:CLAUDE.md", (state) => found("instructions:AGENTS.md", state, ["instructions:CLAUDE.md"])];
  for (const state of ["excluded", "review"]) {
    assert.equal(line([found(claude, "included"), inside(state)]), "");
    assert.equal(line([found(claude, "included"), inside(state), found("mcp:a")]), "1 item do repositório não incluído");
    assert.equal(line([found(claude, "review"), inside(state)]), "2 itens do repositório não incluídos");
    assert.equal(line([found(claude), inside(state)]), "2 itens do repositório não incluídos");
  }
  assert.equal(line([inside("excluded")]), "AGENTS.md não incluído");
  assert.equal(line([found(claude, "included"), agents]), "AGENTS.md não incluído");
});

test("what the person added says so, also without an address to show", () => {
  const origin = (more) => packageOrigin(pkg("mcp:docs", [], { byHand: true, ...more }));
  assert.equal(origin({ source: "npm" }), "npm · versão 1.0.0 · adicionado por você");
  assert.equal(origin({ source: "", version: "" }), "Adicionado por você");
  assert.equal(origin({ source: "", version: "", known: false }), "Adicionado por você");
});

test("a key is missing until a server that is on goes without it", () => {
  const states = (state) => ["ONE", "TWO"].map((name) => keyState({ savedKeys: ["ONE"], state }, name));
  assert.deepEqual(states("needsKey"), ["saved", "missing"]);
  assert.deepEqual(states("off"), ["saved", "missing"]);
  // The other value is of the server, or of Configurações.
  assert.deepEqual(states("on"), ["saved", "optional"]);
});

test("the person goes to the first server that can still have a key", () => {
  const waiting = (id, more) => item(id, "needsKey", { savedKeys: [], keyRefusal: null, ...more });
  const packages = [pkg("plugin:a", [item("skill:x"), waiting("mcp:one", { keyRefusal: "Não." }), waiting("mcp:two")]), pkg("mcp:b", [waiting("mcp:b", { keyRefusal: "Não." })])];
  assert.equal(waitingForKey({ packages }, "plugin:a"), "mcp:two");
  for (const key of ["mcp:b", "mcp:absent"]) assert.equal(waitingForKey({ packages }, key), undefined);
});

test("only the keys of the project leave with its choices", () => {
  const packages = (more) => [pkg("mcp:a", [item("mcp:a", "on", { savedKeys: ["ONE"] })], more)];
  assert.equal(hasOwnKeys({ packages: packages({ inDefault: false }) }), true);
  assert.equal(hasOwnKeys({ packages: packages({ inDefault: true }) }), false);
  assert.equal(hasOwnKeys({ packages: [pkg("mcp:a", [item("mcp:a", "on", { savedKeys: [] })])] }), false);
});

test("a key of a default only matters to a project that uses it", () => {
  const key = { default: "shadcn", server: "mcp:a/mcp:a" };
  const setup = (more, state = "on", of = { inDefault: true }) =>
    ({ defaultKey: "shadcn", connected: true, packages: [pkg("mcp:a", [item("mcp:a", state)], of)], ...more });
  assert.equal(usesKey(setup(), key), true);
  // It was missing, and the session does not have the server.
  assert.equal(usesKey(setup({}, "needsKey"), key), true);
  assert.equal(usesKey(setup({}, "off"), key), false);
  assert.equal(usesKey(setup({}, "on", { inDefault: false }), key), false);
  assert.equal(usesKey(setup({ connected: false }), key), false);
  assert.equal(usesKey(setup({ defaultKey: "team" }), key), false);
  assert.equal(usesKey(setup(), { ...key, server: "mcp:b/mcp:b" }), false);
});
