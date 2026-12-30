import { test, expect, delay, holdAnswer, origin, serveApp, twoFrames, openDesigner, openDeveloper, viewSelect } from "./app.mjs";
import { join } from "node:path";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const prompt = (page) => page.getByRole("textbox", { name: "Pedido ao agente" });
const chat = (page, area) => page.getByRole("region", { name: `Chat de ${area}` });
const notice = (container) => container.getByRole("region", { name: "Este repositório configura o Devin" });
const connect = (container) => container.getByTitle("Conectar agente", { exact: true });
const connected = (container) => container.getByTitle("Desconectar agente", { exact: true });
const connections = (page) => page.evaluate(() => window.connections);

async function review(page, view) {
  const dir = process.env.BRAID_STUDIO_SCREENSHOTS;
  if (dir) {
    const name = `studio-${page.viewportSize().width}-${view}.png`;
    await page.screenshot({ path: join(dir, name), animations: "disabled" });
  }
}

const finding = (path, found) => ({
  path, above: false, servers: 0, hooks: 0, plugins: 0, allowsCommands: false, note: null, ...found,
});

async function configureDevin(page, findings, { hash = "one", remembered = true } = {}) {
  await page.evaluate((found) => { window.devinRepository = found; }, { findings, hash, remembered });
}

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.addInitScript(() => {
    window.projectDocuments = { detectedShadcn: { uiAlias: "@/components/ui", registries: [], base: "radix" } };
  });
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
  await expect(viewSelect(page)).toHaveValue("canvas");
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

test("Devin asks before running what the repository configures", async ({ page }) => {
  await configureDevin(page, [
    finding(".devin/config.json", { servers: 1, hooks: 2 }),
    finding(".devin/hooks.v1.json", { hooks: 1 }),
    finding(".agents/skills/deploy", { allowsCommands: true }),
  ]);
  await openDeveloper(page);
  const code = chat(page, "Desenvolvedor");
  const card = notice(code);
  await expect(card).toHaveCount(0);
  await prompt(page).fill("Crie um botão");
  await prompt(page).press("Enter");
  await expect(card).toContainText("O Devin executa estes itens ao conectar, sem perguntar:");
  await expect(card.getByRole("listitem")).toHaveText([
    ".devin/config.json 1 MCP, 2 hooks",
    ".devin/hooks.v1.json 1 hook",
    ".agents/skills/deploy libera comandos",
  ]);
  await expect(card).not.toContainText("plugins");
  await expect(card).not.toContainText("a cada conexão");
  await review(page, "devin-repository");

  await button(card, "Agora não").click();
  await expect(card).toHaveCount(0);
  await expect(connect(code)).toBeVisible();
  expect(await connections(page)).toBe(1);

  await connect(code).click();
  await button(card, "Conectar mesmo assim").click();
  await expect(connected(code)).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(await connections(page)).toBe(3);
  // The request waits for the person: it may no longer be what they want.
  expect(await page.evaluate(() => window.prompts.length)).toBe(0);

  // The answer is the same in the other area, until something changes.
  await openDesigner(page);
  const design = chat(page, "Designer");
  await connect(design).click();
  await expect(connected(design)).toBeVisible();
  await connected(design).click();
  await configureDevin(page, [finding(".devin/config.json", { servers: 2 })], { hash: "two" });
  await connect(design).click();
  await expect(notice(design).getByRole("listitem")).toHaveText([".devin/config.json 2 MCPs"]);
});

test("Devin asks again in every connection when the approval cannot be kept", async ({ page }) => {
  await configureDevin(page, [
    finding(".devin/config.json", { plugins: 1 }),
    finding(".devin/rules", { note: "link" }),
    finding(".cognition", { above: true, note: "large" }),
    finding(".cognition/config.json", { above: true, note: "unknown" }),
    finding(".agents/skills/a", { note: "unread" }),
    finding("packages/.devin", { above: true }),
    finding(".devin", { note: "other" }),
  ], { remembered: false });
  const design = chat(page, "Designer");
  const card = notice(design);
  await connect(design).click();
  await expect(card.getByRole("listitem")).toHaveText([
    ".devin/config.json 1 plugin",
    ".devin/rules atalho",
    ".cognition grande demais para conferir (acima da pasta aberta)",
    ".cognition/config.json formato não reconhecido (acima da pasta aberta)",
    ".agents/skills/a não foi possível ler",
    "packages/.devin nenhum MCP, hook ou plugin reconhecido (acima da pasta aberta)",
    ".devin outros arquivos",
  ]);
  await expect(card).toContainText("O Devin baixa e executa plugins deste repositório. O conteúdo deles pode mudar sem nova pergunta.");
  await expect(card).toContainText("O Braid não consegue conferir tudo, e por isso a pergunta volta a cada conexão.");
  await review(page, "devin-repository-link");
  // The list gives way, and never what the person has to use.
  const send = button(design, "Enviar pedido");
  for (const control of [button(card, "Conectar mesmo assim"), button(card, "Agora não"), prompt(page), send]) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await card.getByRole("list").press("End");
  await expect(card.getByRole("listitem").last()).toBeInViewport({ ratio: 0.99 });
  await review(page, "devin-repository-end");
  for (let attempt = 0; attempt < 2; attempt++) {
    await button(card, "Conectar mesmo assim").click();
    await expect(connected(design)).toBeVisible();
    await expect(card).toHaveCount(0);
    await connected(design).click();
    await connect(design).click();
    await expect(card).toBeVisible();
  }
  // The other area has its own connection.
  await openDeveloper(page);
  await connect(chat(page, "Desenvolvedor")).click();
  await expect(notice(chat(page, "Desenvolvedor"))).toBeVisible();
});

test("Devin asks about what is there now, and not about an earlier list", async ({ page }) => {
  await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]);
  const design = chat(page, "Designer");
  const card = notice(design);
  await connect(design).click();
  await expect(card.getByRole("listitem")).toHaveText([".devin/config.json 1 hook"]);
  await configureDevin(page, [finding(".devin/config.json", { hooks: 9 })], { hash: "two" });
  await button(card, "Conectar mesmo assim").click();
  await expect(card.getByRole("alert")).toHaveText("A configuração do Devin mudou neste repositório. Confira a lista de novo.");
  await expect(card.getByRole("listitem")).toHaveText([".devin/config.json 9 hooks"]);
  expect(await connections(page)).toBe(1);

  // It changes once more, after the approval and before the connection.
  const approval = await holdAnswer(page, "approve_devin_repository");
  await button(card, "Conectar mesmo assim").click();
  await approval.held();
  await configureDevin(page, [finding(".devin/config.json", { hooks: 4 })], { hash: "three" });
  await approval.release();
  await expect(card.getByRole("listitem")).toHaveText([".devin/config.json 4 hooks"]);
  await twoFrames(page);
  expect(await connections(page)).toBe(2);

  // Nothing is left to accept.
  await page.evaluate(() => { window.devinRepository = null; });
  await button(card, "Conectar mesmo assim").click();
  await expect(connected(design)).toBeVisible();
});

test("an approval of Devin does not follow the person to another agent", async ({ page }) => {
  await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })], { remembered: false });
  const design = chat(page, "Designer");
  await connect(design).click();
  await expect(button(notice(design), "Conectar mesmo assim")).toBeEnabled();
  const approval = await holdAnswer(page, "approve_devin_repository");
  await button(notice(design), "Conectar mesmo assim").click();
  await approval.held();
  await page.getByRole("button", { name: "Configurações do Harness ACP e Workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await dialog.getByRole("checkbox", { name: /Usar simulador local/ }).check();
  await button(dialog, "Salvar configuração").click();
  await expect(dialog).toBeHidden();
  await expect(notice(design)).toHaveCount(0);
  await approval.release();
  await twoFrames(page);
  expect(await connections(page)).toBe(1);
  // The simulator does not read the repository.
  await connect(design).click();
  await expect(connected(design)).toBeVisible();
});

async function configureAgent(page, fill) {
  await page.getByRole("button", { name: "Configurações do Harness ACP e Workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await fill(dialog);
  await button(dialog, "Salvar configuração").click();
  await expect(dialog).toBeHidden();
}

for (const [name, fill] of [
  ["Devin with a sandbox", async (dialog) => {
    await dialog.getByLabel("Argumentos", { exact: true }).fill("acp --sandbox");
  }],
  ["a custom agent that is Devin", async (dialog) => {
    await dialog.getByRole("radio", { name: "Personalizado" }).check();
    await dialog.getByLabel("Executável ACP").fill("/opt/bin/devin");
    await dialog.getByLabel("Argumentos", { exact: true }).fill("acp");
  }],
]) {
  test(`${name} asks about the repository too`, async ({ page }) => {
    await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]);
    await configureAgent(page, fill);
    const design = chat(page, "Designer");
    await connect(design).click();
    await button(notice(design), "Conectar mesmo assim").click();
    await expect(connected(design)).toBeVisible();
  });
}

test("an approval for one connection comes back as a question when that connection fails", async ({ page }) => {
  await configureDevin(page, [finding(".devin/config.json", { note: "link" })], { remembered: false });
  const design = chat(page, "Designer");
  const card = notice(design);
  await connect(design).click();
  await expect(card.getByRole("listitem")).toHaveCount(1);
  await page.evaluate(() => { window.connectFailure = "ACP protocol error: Aguarde a execução atual."; });
  await button(card, "Conectar mesmo assim").click();
  await expect(page.getByText("Aguarde a execução atual.")).toBeVisible();
  await expect(card.getByRole("listitem")).toHaveCount(1);
  await twoFrames(page);
  // It waits for the person, and the approval that was used is not sent again.
  expect(await connections(page)).toBe(2);
  await page.evaluate(() => { window.connectFailure = null; });
  await connect(design).click();
  await expect.poll(() => connections(page)).toBe(3);
  await expect(connect(design)).toBeEnabled();
  await button(card, "Conectar mesmo assim").click();
  await expect(connected(design)).toBeVisible();
  await expect(card).toHaveCount(0);
});

test("an approval that was kept does not ask again when the connection fails", async ({ page }) => {
  await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]);
  const design = chat(page, "Designer");
  await connect(design).click();
  await expect(notice(design).getByRole("listitem")).toHaveCount(1);
  await page.evaluate(() => { window.connectFailure = "ACP protocol error: Aguarde a execução atual."; });
  await button(notice(design), "Conectar mesmo assim").click();
  await expect(page.getByText("Aguarde a execução atual.")).toBeVisible();
  await expect(connect(design)).toBeEnabled();
  await expect(notice(design)).toHaveCount(0);
  await page.evaluate(() => { window.connectFailure = null; });
  await connect(design).click();
  await expect(connected(design)).toBeVisible();
});

test("the question says that it is loading and can be loaded again", async ({ page }) => {
  await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]);
  const design = chat(page, "Designer");
  const card = notice(design);
  await page.evaluate(() => { window.devinRepositoryFailure = "Invalid input: Não foi possível conferir."; });
  let answer = await holdAnswer(page, "get_devin_repository");
  await connect(design).click();
  await answer.held();
  await expect(card.getByRole("status")).toHaveText("Conferindo o repositório…");
  await expect(button(card, "Conectar mesmo assim")).toHaveAttribute("aria-disabled", "true");
  await expect(button(card, "Tentar de novo")).toHaveCount(0);
  await answer.release();
  await expect(card.getByRole("alert")).toHaveText("Não foi possível conferir.");
  await review(page, "devin-repository-error");
  await expect(card.getByRole("status")).toHaveCount(0);

  await page.evaluate(() => { window.devinRepositoryFailure = null; });
  answer = await holdAnswer(page, "get_devin_repository");
  await button(card, "Tentar de novo").press("Enter");
  await answer.held();
  await expect(card.getByRole("status")).toHaveText("Conferindo o repositório…");
  await expect(card.getByRole("alert")).toHaveCount(0);
  await answer.release();
  await expect(card.getByRole("listitem")).toHaveText([".devin/config.json 1 hook"]);
  await expect(button(card, "Tentar de novo")).toHaveCount(0);
  // The button that had the focus is gone.
  await expect(card).toBeFocused();
  await review(page, "devin-repository-again");
});

test("the resources of the session say when Devin was not asked", async ({ page }) => {
  await openDeveloper(page);
  const code = chat(page, "Desenvolvedor");
  await connect(code).click();
  await expect(connected(code)).toBeVisible();
  const refused = "O Braid não consultou o Devin porque este repositório precisa do seu aceite.";
  await page.evaluate(() => { window.inventoryFailure = "Este repositório configura o Devin. Confirme antes de conectar."; });
  await code.getByTitle("Ver detalhes da sessão ACP").click();
  await expect(code).toContainText(refused);
  await expect(code).not.toContainText("O CLI não retornou");
  await page.evaluate(() => { window.inventoryFailure = "ACP protocol error: x"; });
  await button(code, "Atualizar").click();
  await expect(code).toContainText("O CLI não retornou a lista de MCPs.");
  await expect(code).not.toContainText(refused);
});

// The tests of the screen, below, trust that the mock follows the rules of the app.
const scope = { kind: "project" };
const caller = (page) => (command, args) => page.evaluate(([name, given]) =>
  window.__TAURI_INTERNALS__.invoke(name, given).catch((error) => error?.message ?? String(error)), [command, args ?? {}]);
const defaultScope = { kind: "default", key: "shadcn" };
const SHADCN = "plugin:shadcn";
const [SKILL, MCP] = ["skill:shadcn", "mcp:shadcn"];
/** Each one answers with what the screen showed, as the interface does. */
const actor = (page) => {
  const call = caller(page);
  const seenIn = (setup) => setup.packages.flatMap((pkg) => pkg.items
    .filter((item) => ["on", "needsKey"].includes(item.state)).map((item) => ({ id: `${pkg.key}/${item.id}`, digest: pkg.digest })));
  const shown = async (profile) => ({ project: await page.evaluate(() => window.openedRepository()), profile });
  return {
    turn: async (ids, on, of = scope) => {
      const { packages } = await call("get_agent_setup", { scope: of });
      const { digest } = packages.find((pkg) => pkg.key === SHADCN);
      return call("set_package_items", { scope: of, key: SHADCN, digest, ids, on });
    },
    connect: async () => call("connect_toolkit", { seen: (await call("get_agent_setup", { scope })).connects }),
    follow: async (profile) => call("follow_toolkit_default", {
      shown: await shown(profile ?? (await call("get_agent_setup", { scope })).profile),
      seen: seenIn(await call("get_agent_setup", { scope: defaultScope })),
    }),
    install: ({ id, source, version, package: name }) => call("approve_marketplace_item", { id, source, version, package: name, scope }),
    answer: async ({ profile, defaultUpdate }, accept) =>
      call("answer_default_update", { shown: await shown(profile), digest: defaultUpdate.digest, accept }),
  };
};
/** The project waits for an answer about its default. */
const asked = { defaultUpdate: { digest: expect.any(String) } };
const states = (setup) => Object.fromEntries(setup.packages.flatMap((pkg) => pkg.items.map((item) => [item.id, item.state])));

test("the commands of the setup follow the default, customize and connect like the app", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  const sent = async () => (await call("get_agent_delivery")).sent.map((entry) => entry.id);
  await page.evaluate(() => {
    window.repositoryItems = [{
      id: "hook:Stop:1", kind: "hook", name: "Stop", path: ".claude/settings.json", detail: "check.sh", hash: "b".repeat(64), blocked: null,
    }];
  });

  let setup = await call("get_agent_setup", { scope });
  expect(setup).toMatchObject({ designSystem: "shadcn/ui", defaultKey: "shadcn", connected: false, customized: false, braid: true, notice: null });
  expect(states(setup)).toEqual({ "skill:shadcn": "unsent", "mcp:shadcn": "unsent" });
  expect(await sent()).toEqual(["braid/mcp:braid@app"]);
  expect(await act.turn([MCP], false))
    .toBe("Invalid input: Use o padrão do shadcn/ui para instalar.");

  setup = await act.connect();
  expect(states(setup)).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "on" });
  setup = await act.turn([MCP], false);
  expect(setup.customized).toBe(true);
  expect(states(setup)).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "off" });
  expect(states(await call("get_agent_setup", { scope: { kind: "default", key: "shadcn" } })))
    .toEqual({ "skill:shadcn": "on", "mcp:shadcn": "on" });

  expect(await call("set_repository_item", { id: "hook:Stop:1", hash: "old", included: true })).toContain("mudou");
  setup = await call("set_repository_item", { id: "hook:Stop:1", hash: "b".repeat(64), included: true });
  expect(setup.repository[0].state).toBe("included");
  const delivery = await call("get_agent_delivery");
  expect(delivery).toMatchObject({ agent: "Devin", partial: true });
  expect(delivery.left.map((entry) => entry.reason)).toEqual(["Desligado", "O Devin não recebe hooks", "Configuração pessoal"]);

  const session = await call("acp_connect", { mode: "code" });
  expect(session.sent).toEqual(await sent());
  expect(session.sent).toEqual(["braid/mcp:braid@app", "plugin:shadcn/skill:shadcn@0123456789ab"]);
  await call("set_braid_mcp", { scope, enabled: false });
  expect(await call("acp_connect", { mode: "code" })).toMatchObject({ mcpAttached: false });
  expect(await call("acp_connect", { mode: "design" })).toMatchObject({ mcpAttached: true, sent: ["braid/mcp:braid@app"] });

  setup = await call("remove_package", { scope, key: "plugin:shadcn" });
  expect(setup.packages).toEqual([]);
  setup = await act.follow();
  expect(setup).toMatchObject({ customized: false, connected: true, braid: false });
  expect(states(setup)).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "on" });
  const offer = setup.market.items.find((item) => item.id === "outro-mcp");
  await act.install(offer);
  setup = await call("get_agent_setup", { scope });
  expect(states(setup)).toEqual({ "mcp:outro-mcp": "on", "skill:shadcn": "on", "mcp:shadcn": "on" });
  expect(setup.market.items.find((item) => item.id === "outro-mcp")).toMatchObject({ pinned: true, active: true });
});

test("what is turned off in the setup needs a review when the repository says otherwise", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  const setup = () => call("get_agent_setup", { scope });
  const rewrite = (choices) => page.evaluate((next) => { window.projectToolkit.choices = next; }, choices);
  await act.connect();
  await act.turn([MCP], false);
  const [profile] = await page.evaluate(() => Object.keys(window.projectToolkit.choices));

  await rewrite({ [profile]: { "plugin:shadcn": [] } });
  expect(states(await setup())).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "review" });
  // Without the choice, the default does not bring it back.
  await rewrite({});
  expect(await setup()).toMatchObject({ customized: true });
  expect(states(await setup())).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "review" });
  expect((await call("acp_connect", { mode: "code" })).sent).not.toContain("plugin:shadcn/mcp:shadcn@0123456789ab");
  // Another item changes, and this one still waits, also in the repository.
  expect(states(await act.turn([SKILL], false))).toEqual({ [SKILL]: "off", [MCP]: "review" });
  expect(await page.evaluate(() => window.projectToolkit.choices)).toEqual({ [profile]: { [SHADCN]: [SKILL] } });
  expect(states(await act.turn([SKILL, MCP], true))).toEqual({ [SKILL]: "on", [MCP]: "on" });
  await call("remove_package", { scope, key: "plugin:shadcn" });
  await rewrite({});
  expect(await setup()).toMatchObject({ customized: true, packages: [] });
  expect(await act.follow()).toMatchObject({ customized: false });

  // The choice of a clone says what is off in it, and connecting approves only the rest.
  await page.evaluate((id) => {
    Object.assign(window.projectToolkit, {
      connected: [], customized: [], packages: {}, choices: { [id]: { "plugin:shadcn": ["mcp:shadcn"] } },
    });
  }, profile);
  expect(states(await act.connect())).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "off" });
  await rewrite({ [profile]: { "plugin:shadcn": [] } });
  expect(states(await setup())).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "review" });
});

test("a damaged setup of the project is shown and starts again with a change", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  const setup = () => call("get_agent_setup", { scope });
  await act.connect();
  await page.evaluate(() => { window.projectToolkit.damaged = true; });
  expect(await setup()).toMatchObject({ connected: false, notice: expect.stringContaining("danificado") });
  expect(states(await setup())).toEqual({ "skill:shadcn": "unsent", "mcp:shadcn": "unsent" });
  expect((await call("get_agent_delivery")).left).toContainEqual(expect.objectContaining({ id: "state" }));
  expect((await call("acp_connect", { mode: "code" })).sent).toEqual(["braid/mcp:braid@app"]);
  // A change that is refused does not start again.
  expect(await act.turn([MCP], false)).toContain("Use o padrão");
  expect((await setup()).notice).not.toBeNull();
  expect(await act.connect()).toMatchObject({ connected: true, notice: null });
});

test("a custom agent receives only the MCP servers of the setup", async ({ page }) => {
  const call = caller(page);
  await actor(page).connect();
  await page.evaluate(() => {
    const pkg = window.toolkitDefaults.shadcn.packages["plugin:shadcn"];
    pkg.items.push({ id: "mcp:docs", kind: "mcp", name: "docs", summary: "", detail: null, warnings: [], remote: true });
    pkg.on.push("mcp:docs");
  });
  await configureAgent(page, async (dialog) => {
    await dialog.getByRole("radio", { name: "Personalizado" }).check();
    await dialog.getByLabel("Executável ACP").fill("/opt/bin/agente");
  });
  const reasons = async () => Object.fromEntries((await call("get_agent_delivery")).left.map((entry) => [entry.id.split("@")[0], entry.reason]));
  expect(await reasons()).toEqual({
    "plugin:shadcn/skill:shadcn": "O agente Personalizado só recebe MCPs",
    "plugin:shadcn/mcp:docs": "Depende do agente. O Braid só envia um MCP remoto se ele aceitar.",
  });
  const { sent } = await call("acp_connect", { mode: "code" });
  expect(sent).toEqual(["braid/mcp:braid@app", "plugin:shadcn/mcp:docs@0123456789ab", "plugin:shadcn/mcp:shadcn@0123456789ab"]);
  expect((await call("get_agent_delivery")).sent.map((entry) => entry.id)).toEqual(sent);
  // Only the servers that need it stay out.
  await page.evaluate(() => { window.withoutNpx = true; });
  expect((await call("acp_connect", { mode: "code" })).sent).toEqual(sent.slice(0, 2));
  expect(await reasons()).toMatchObject({ "plugin:shadcn/mcp:shadcn": "Instale o Node.js em nodejs.org e reconecte o agente." });

  await configureAgent(page, async (dialog) => {
    await dialog.getByLabel("Executável ACP").fill("/opt/bin/devin");
    await dialog.getByLabel("Argumentos", { exact: true }).fill("acp --sandbox");
  });
  expect(await reasons()).toMatchObject({ "plugin:shadcn/mcp:shadcn": "O Devin em sandbox não recebe estes itens" });
});

test("a pull does not connect a profile that nobody connected", async ({ page }) => {
  const call = caller(page);
  const setup = () => call("get_agent_setup", { scope });
  // The other profile, which is connected too, has a default of its own. The ids are different from the keys.
  await page.evaluate(() => window.pullProfiles((ws) => {
    ws.designSystems[0].id = "shadcn-ui";
    ws.designSystems.push({ ...ws.designSystems[0], id: "minha-marca", spec: "local-custom" });
    ws.activeDesignSystemId = "minha-marca";
  }));
  await actor(page).connect();
  await page.evaluate(() => window.pullProfiles((ws) => { ws.activeDesignSystemId = "shadcn-ui"; }));
  expect(await setup()).toMatchObject({ connected: false });
  await actor(page).connect();
  await actor(page).turn([MCP], false);
  for (const pull of ["renamed", "another profile", "another default", "the default of another profile"]) {
    await page.evaluate((name) => window.pullProfiles((ws) => {
      window.beforePull = structuredClone([ws.designSystems, ws.activeDesignSystemId]);
      const [shadcn, brand] = ws.designSystems;
      if (name === "renamed") ws.activeDesignSystemId = shadcn.id = "renamed";
      else if (name === "another profile") {
        ws.designSystems.push({ ...shadcn, id: "other" });
        ws.activeDesignSystemId = "other";
      } else if (name === "another default") shadcn.spec = "local-custom";
      else {
        brand.spec = "shadcn-registry";
        ws.activeDesignSystemId = brand.id;
      }
    }), pull);
    expect((await setup()).connected, pull).toBe(false);
    expect(Object.values(states(await setup())).every((state) => state === "unsent"), pull).toBe(true);
    expect((await call("acp_connect", { mode: "code" })).sent, pull).toEqual(["braid/mcp:braid@app"]);
    await page.evaluate(() => window.pullProfiles((ws) => { [ws.designSystems, ws.activeDesignSystemId] = window.beforePull; }));
    expect(await setup(), pull).toMatchObject({ connected: true });
    expect(states(await setup()), pull).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "off" });
  }
});

test("a damaged default is shown and starts again with everything off", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  const off = { [SKILL]: "off", [MCP]: "off" };
  const damage = () => page.evaluate(() => { window.toolkitDefaults.shadcn.damaged = true; });
  const actions = [
    [act.connect, off, off],
    [act.follow, off, off],
    [() => act.turn([SKILL], true), { ...off, [SKILL]: "on" }, off],
    [() => act.turn([SKILL], true, defaultScope), { ...off, [SKILL]: "on" }, { ...off, [SKILL]: "on" }],
  ];
  for (const [action, inProject, inDefault] of actions) {
    await act.follow();
    await damage();
    for (const seen of [scope, defaultScope]) {
      const setup = await call("get_agent_setup", { scope: seen });
      expect(setup.notice).toContain("padrão do shadcn/ui");
      expect(states(setup)).toEqual(off);
    }
    expect((await call("acp_connect", { mode: "code" })).sent).toEqual(["braid/mcp:braid@app"]);
    expect((await call("get_agent_delivery")).left).toContainEqual(expect.objectContaining({ id: "state" }));
    expect(await act.turn(["skill:other"], true)).toContain("mudou");
    expect((await call("get_agent_setup", { scope })).notice).not.toBeNull();

    expect(await action()).toMatchObject({ notice: null });
    expect(states(await call("get_agent_setup", { scope }))).toEqual(inProject);
    expect(states(await call("get_agent_setup", { scope: defaultScope }))).toEqual(inDefault);
  }

  // A customized project does not need it, and does not replace it without saying so.
  await act.turn([SKILL, MCP], false);
  await damage();
  const { market } = await call("get_agent_setup", { scope });
  const offer = market.items.find((item) => item.id === "outro-mcp");
  await act.install(offer);
  expect(states(await act.turn([SKILL], true)))
    .toEqual({ ...off, "skill:shadcn": "on", "mcp:outro-mcp": "on" });
  expect((await call("get_agent_setup", { scope })).notice).toBeNull();
  expect((await call("get_agent_setup", { scope: defaultScope })).notice).toContain("padrão do shadcn/ui");
});

test("a customized profile is asked about every default that it is connected to", async ({ page }) => {
  const act = actor(page);
  const uses = (spec) => page.evaluate((next) => window.pullProfiles((ws) => {
    Object.assign(ws.designSystems[0], { id: "minha-marca", spec: next });
    ws.activeDesignSystemId = "minha-marca";
  }), spec);
  await page.evaluate(() => { window.toolkitDefaults["minha-marca"] = { braid: true, packages: {} }; });
  for (const spec of ["local-custom", "shadcn-registry"]) {
    await uses(spec);
    await act.connect();
  }
  await act.turn([MCP], false);
  await uses("local-custom");
  expect(await caller(page)("get_agent_setup", { scope })).toMatchObject({ customized: true, defaultUpdate: null });
  await addPlugin(page, {}, "minha-marca");
  expect(await caller(page)("get_agent_setup", { scope })).toMatchObject(asked);
});

test("a change of the default reaches the projects that follow it, and asks the customized ones", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  const setup = () => call("get_agent_setup", { scope });
  expect(await act.connect()).toMatchObject({ customized: false, defaultUpdate: null, builtinUpdate: null });
  await act.turn([MCP], false, defaultScope);
  expect(await setup()).toMatchObject({ customized: false, defaultUpdate: null });
  expect(states(await setup())).toEqual({ [SKILL]: "on", [MCP]: "off" });

  expect(await act.turn([MCP], true)).toMatchObject({ customized: true, defaultUpdate: null });
  await call("set_braid_mcp", { scope: defaultScope, enabled: false });
  expect(await setup()).toMatchObject({ braid: true, defaultUpdate: null });
  await addPlugin(page);
  const first = await setup();
  expect(first).toMatchObject(asked);
  const refused = await act.answer(first, false);
  expect(refused).toMatchObject({ customized: true, defaultUpdate: null, packages: first.packages });

  // Only another change asks again, and an answer is only about what was seen.
  await addPlugin(page, { on: ["skill:deploy", "mcp:docs", "hook:Stop:1"] });
  const second = await setup();
  expect(second).toMatchObject(asked);
  for (const accept of [true, false]) expect(await act.answer(first, accept)).toContain("O padrão mudou");
  expect(await setup()).toEqual(second);
  // What a damaged default lost is not a change.
  await page.evaluate(() => { window.toolkitDefaults.shadcn.damaged = true; });
  expect(await setup()).toMatchObject({ defaultUpdate: null, notice: null });
  await page.evaluate(() => { window.toolkitDefaults.shadcn.damaged = false; });

  const updated = await act.answer(second, true);
  expect(updated).toMatchObject({ customized: false, braid: true, defaultUpdate: null });
  expect(states(updated)).toEqual(states(await call("get_agent_setup", { scope: defaultScope })));
  expect(states(updated)).toMatchObject({ [MCP]: "off", "hook:Stop:1": "on" });
});

test("a refused update does not come back with another default of the profile", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  const setup = () => call("get_agent_setup", { scope });
  // The id of this profile is the key of its own default, so it needs another one.
  const uses = (spec) => page.evaluate((next) => window.pullProfiles((ws) => {
    Object.assign(ws.designSystems[0], { id: "minha-marca", spec: next });
    ws.activeDesignSystemId = "minha-marca";
  }), spec);
  const DEFAULTS = [["shadcn-registry", "shadcn"], ["local-custom", "minha-marca"]];
  await uses("shadcn-registry");
  await act.connect();
  await act.turn([MCP], false);
  for (const [spec, key] of DEFAULTS) {
    await uses(spec);
    expect(await act.connect()).toMatchObject({ defaultKey: key, defaultUpdate: null });
    await addPlugin(page, {}, key);
    expect(await setup()).toMatchObject(asked);
    expect(await act.answer(await setup(), false)).toMatchObject({ defaultUpdate: null });
  }
  for (const [spec, key] of [...DEFAULTS, ...DEFAULTS]) {
    await uses(spec);
    expect(await setup()).toMatchObject({ defaultKey: key, defaultUpdate: null });
    expect(await act.connect()).toMatchObject({ defaultUpdate: null });
  }
  for (const [spec, key] of DEFAULTS) {
    await uses(spec);
    await addPlugin(page, { on: ["hook:Stop:1"] }, key);
    expect(await act.connect()).toMatchObject(asked);
  }
  await act.answer(await setup(), true);
  for (const [spec] of DEFAULTS) {
    await uses(spec);
    expect(await setup()).toMatchObject({ customized: false, defaultUpdate: null });
  }
});

test("an answer about the default is only for the profile on the screen", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  await page.evaluate(() => window.pullProfiles((ws) => ws.designSystems.push({ ...ws.designSystems[0], id: "outra", name: "Outra marca" })));
  const activate = (id) => page.evaluate((next) => window.pullProfiles((ws) => { ws.activeDesignSystemId = next; }), id);
  for (const id of ["outra", "shadcn"]) {
    await activate(id);
    await act.connect();
    await act.turn([MCP], false);
  }
  await addPlugin(page);
  const old = await call("get_agent_setup", { scope });
  await activate("outra");
  const now = await call("get_agent_setup", { scope });
  expect([old.profile, now.profile]).toEqual(["shadcn", "outra"]);
  expect(old.defaultUpdate).toEqual(now.defaultUpdate);
  const refused = [await act.answer(old, true), await act.answer(old, false), await act.follow("shadcn")];
  for (const message of refused) expect(message).toContain("O projeto ou o Design System mudou");
  expect(await call("get_agent_setup", { scope })).toEqual(now);
  expect(await act.answer(now, true)).toMatchObject({ customized: false });
  await activate("shadcn");
  expect(await call("get_agent_setup", { scope })).toEqual(old);
});

test("accepting the plugin of the app refuses another source, and starts a damaged default again", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  await act.connect();
  await page.evaluate(() => {
    Object.assign(window.appDefaults.shadcn.packages["plugin:shadcn"], { version: "4.25.0", digest: "ba9876543210" });
    window.toolkitDefaults.shadcn.packages["plugin:shadcn"].source = "team/tools";
  });
  const before = await call("get_agent_setup", { scope: defaultScope });
  expect(await call("accept_builtin_package", { scope, key: SHADCN })).toContain("aprovado por outra fonte");
  expect(await call("get_agent_setup", { scope: defaultScope })).toEqual(before);

  await page.evaluate(() => { window.toolkitDefaults.shadcn.damaged = true; });
  const setup = await call("accept_builtin_package", { scope, key: SHADCN });
  expect(setup).toMatchObject({ builtinUpdate: null, notice: null });
  expect(states(setup)).toEqual({ [SKILL]: "off", [MCP]: "off" });
  expect(setup.packages[0].version).toBe("4.25.0");
});

test("a new version of the plugin of the app waits until the person accepts it", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  const sent = async () => (await call("acp_connect", { mode: "code" })).sent;
  await act.connect();
  await act.turn([MCP], false, defaultScope);
  await act.turn([MCP], true);
  await page.evaluate(() => {
    const pkg = window.appDefaults.shadcn.packages["plugin:shadcn"];
    Object.assign(pkg, { version: "4.25.0", digest: "ba9876543210" });
    pkg.items.push({ ...pkg.items[0], id: "skill:blocks", name: "blocks" });
    pkg.on.push("skill:blocks");
  });
  const builtinUpdate = { key: SHADCN, version: "4.25.0" };
  for (const seen of [scope, defaultScope]) expect(await call("get_agent_setup", { scope: seen })).toMatchObject({ builtinUpdate });
  const before = ["braid/mcp:braid@app", "plugin:shadcn/mcp:shadcn@0123456789ab", "plugin:shadcn/skill:shadcn@0123456789ab"];
  expect(await sent()).toEqual(before);

  expect(await call("accept_builtin_package", { scope, key: "plugin:other" })).toContain("não está mais na lista");
  // It answers about the project, which now has another default.
  const setup = await call("accept_builtin_package", { scope, key: SHADCN });
  expect(setup).toMatchObject({ customized: true, builtinUpdate: null, ...asked });
  expect(await sent()).toEqual(before);
  const standard = await call("get_agent_setup", { scope: defaultScope });
  expect(states(standard)).toEqual({ [SKILL]: "on", [MCP]: "off", "skill:blocks": "off" });
  await act.answer(setup, true);
  expect(await sent()).toEqual(["braid/mcp:braid@app", "plugin:shadcn/skill:shadcn@ba9876543210"]);
});

test("the list of defaults has the profiles that do not use shadcn", async ({ page }) => {
  const call = caller(page);
  const shadcn = { key: "shadcn", name: "shadcn/ui" };
  await page.evaluate(() => window.pullProfiles((ws) => {
    ws.designSystems = ["shadcn-registry", "local-custom"].map((spec) => ({ ...ws.designSystems[0], id: spec, name: spec, spec }));
    ws.activeDesignSystemId = "local-custom";
  }));
  expect(await call("list_toolkit_defaults")).toEqual([shadcn, { key: "local-custom", name: "local-custom" }]);
  await page.evaluate(() => {
    window.leaveRepository();
    window.pullProfiles((ws) => { ws.designSystems.pop(); ws.activeDesignSystemId = "shadcn-registry"; });
    // Nobody saved this one yet, so it is the one of the app.
    delete window.toolkitDefaults.shadcn;
  });
  expect(await call("list_toolkit_defaults")).toEqual([shadcn]);
  expect(await call("get_agent_setup", { scope: defaultScope })).toMatchObject({ builtinUpdate: null });
  expect(states(await actor(page).turn([MCP], false, defaultScope))).toEqual({ [SKILL]: "on", [MCP]: "off" });
  expect(await call("accept_builtin_package", { scope, key: SHADCN })).toContain("Selecione um repositório");
});

/** A source with one plugin, whose name in the list is not the one of its manifest. */
const offerPlugin = (page, more = {}, blocked = null) => page.evaluate(([given, blocked]) => {
  const source = "team/market";
  window.marketplace.sources = [...window.marketplace.sources.filter((it) => it.id !== source), { id: source, name: "market", enabled: true, custom: true }];
  window.marketplace.plugins = [{ name: "flow-tools", source, version: null, summary: "", docs: `https://github.com/${source}`, blocked }];
  // Opening **Explorar** asks the sources again.
  window.marketplaceListings = structuredClone(window.marketplace.plugins);
  window.marketplacePlugins[`${source}/flow-tools`] = {
    name: "flow", version: "1.0.0", commit: "a".repeat(40), digest: "111111111111", unsupported: ["LSP"],
    items: [
      { id: "skill:deploy", kind: "skill", name: "deploy" },
      { id: "command:ship", kind: "command", name: "ship", uses: ["commands/ship.md"] },
      { id: "mcp:flow", kind: "mcp", name: "flow", detail: "npx --yes @team/flow@1.0.0", uses: ["scripts/flow.sh"] },
      { id: "mcp:cloud", kind: "mcp", name: "cloud", detail: "https://flow.example/mcp", remote: true, needs: "FLOW_KEY" },
      { id: "hook:Stop:1", kind: "hook", name: "Stop", detail: "Comando: ./check.sh" },
    ],
    files: { "scripts/flow.sh": "1", "commands/ship.md": "1", "README.md": "1" },
    ...given,
  };
}, [more, blocked]);
const ofPlugin = { source: "team/market", name: "flow-tools" };
const FLOW = "plugin:flow";

test("only the reviewed content of a plugin is installed, once and in its scope", async ({ page }) => {
  const call = caller(page);
  const act = actor(page);
  const reviewed = (of = scope) => call("review_package", { scope: of, ...ofPlugin });
  const approve = (token, on, of = scope) => call("approve_package", { scope: of, token, on });
  await offerPlugin(page);
  expect(await reviewed()).toContain("Use o padrão do shadcn/ui para instalar.");
  await act.connect();
  const before = await call("get_agent_setup", { scope });
  const review = await reviewed();
  expect(review).toMatchObject({
    listedAs: "flow-tools", repository: "team/market", commit: "a".repeat(40), update: false, changes: null, previousRepository: null, removed: [], depends: [], taken: [], leftOut: [],
    // A key can be given after the installation.
    on: ["skill:deploy", "command:ship", "mcp:flow", "mcp:cloud", "hook:Stop:1"],
    package: { key: FLOW, name: "flow", entry: "flow-tools", source: "team/market", version: "1.0.0", digest: "111111111111", unsupported: ["LSP"] },
  });
  expect(review.package.items.map(({ state }) => state)).toEqual(["on", "on", "on", "needsKey", "on"]);
  expect(JSON.stringify(review)).not.toMatch(/"(needs|uses|files)"/);
  expect(Object.fromEntries(review.agents.map(({ name, receives }) => [name, receives.length])))
    .toEqual({ "Claude Code": 5, Codex: 3, "Devin CLI": 3, Personalizado: 2 });
  expect(await call("get_agent_setup", { scope })).toEqual(before);

  const ended = "Esta revisão não vale mais";
  expect(await approve(review.token, review.on, defaultScope)).toContain(ended);
  // An error leaves the token, and the person can try again.
  expect(await approve(review.token, ["skill:other"])).toContain("não está nesta revisão");
  expect(await call("get_agent_setup", { scope })).toEqual(before);
  const setup = await approve(review.token, ["skill:deploy", "hook:Stop:1"]);
  expect(setup).toMatchObject({ customized: true });
  expect(states(setup)).toMatchObject({ "skill:deploy": "on", "command:ship": "off", "mcp:flow": "off", "mcp:cloud": "off", "hook:Stop:1": "on", [SKILL]: "on" });
  expect(await approve(review.token, review.on)).toContain(ended);
  expect(states(await call("get_agent_setup", { scope: defaultScope }))).not.toHaveProperty("skill:deploy");

  // Another review of the same plugin, and another project, end it.
  const [first, second] = [await reviewed(defaultScope), await reviewed(defaultScope)];
  expect(await approve(first.token, first.on, defaultScope)).toContain(ended);
  await call("set_target_repository", { repoPath: "/outro" });
  expect(await approve(second.token, second.on, defaultScope)).toContain(ended);
  // A default takes a plugin without a project.
  await page.evaluate(() => window.leaveRepository());
  const third = await reviewed(defaultScope);
  expect(states(await approve(third.token, third.on, defaultScope))).toMatchObject({ "hook:Stop:1": "on", "mcp:cloud": "needsKey" });
});

test("an update of a plugin keeps what was off, and says what changed and what is gone", async ({ page }) => {
  const call = caller(page);
  const reviewed = () => call("review_package", { scope, ...ofPlugin });
  const updates = () => call("check_package_updates", { scope });
  await actor(page).connect();
  await offerPlugin(page);
  const first = await reviewed();
  await call("approve_package", { scope, token: first.token, on: ["skill:deploy", "command:ship", "mcp:flow"] });
  expect(await updates()).toEqual({ updates: [], unchecked: [] });

  await offerPlugin(page, {
    version: "1.10.0", commit: "b".repeat(40), digest: "222222222222", repository: "other/flow",
    files: { "scripts/flow.sh": "2", "README.md": "2", "bin/run": "1" },
    items: [
      { id: "skill:deploy", kind: "skill", name: "deploy" },
      { id: "skill:new", kind: "skill", name: "new" },
      // The same command, with another script.
      { id: "mcp:flow", kind: "mcp", name: "flow", detail: "npx --yes @team/flow@1.0.0", uses: ["scripts/flow.sh"] },
      { id: "hook:Stop:2", kind: "hook", name: "Stop", detail: "Comando: ./check.sh --all" },
    ],
  });
  expect(await updates()).toEqual({ updates: [{ key: FLOW, version: "1.10.0" }], unchecked: [] });
  const review = await reviewed();
  expect(review).toMatchObject({
    update: true, on: ["skill:deploy", "skill:new", "mcp:flow"], previousRepository: "team/market", removed: [{ kind: "command", name: "ship" }],
    changes: {
      items: [{ id: "skill:new", change: "new" }, { id: "mcp:flow", change: "edited" }, { id: "hook:Stop:2", change: "edited" }],
      files: [{ path: "README.md", change: "edited" }, { path: "bin/run", change: "new" }, { path: "commands/ship.md", change: "removed" }], total: 3,
    },
  });
  // What the person approved changed after the review.
  await page.evaluate(() => { window.projectToolkit.packages.shadcn["plugin:flow"].digest = "333333333333"; });
  expect(await call("approve_package", { scope, token: review.token, on: review.on })).toContain("mudou depois desta revisão");
  await page.evaluate(() => { window.projectToolkit.packages.shadcn["plugin:flow"].digest = "111111111111"; });
  const setup = await call("approve_package", { scope, token: review.token, on: review.on });
  expect(setup.packages.find((pkg) => pkg.key === FLOW)).toMatchObject({ version: "1.10.0", digest: "222222222222" });
  expect(states(setup)).toMatchObject({ "mcp:flow": "on", "hook:Stop:2": "off" });
  // Empty only when nothing in the package changed, and unknown without the approved files.
  expect(await reviewed()).toMatchObject({ update: true, changes: { items: [], files: [], total: 0 }, previousRepository: null, removed: [] });
  await page.evaluate(() => { window.projectToolkit.packages.shadcn["plugin:flow"].known = false; });
  expect(await reviewed()).toMatchObject({ update: true, changes: null, removed: [] });
  await page.evaluate(() => {
    const plugin = window.marketplacePlugins["team/market/flow-tools"];
    window.offered = plugin.items;
    plugin.items = plugin.items.filter(({ kind }) => kind === "skill");
  });
  // Without the one that was off.
  expect(await reviewed()).toMatchObject({ changes: null, removed: [{ kind: "mcp", name: "flow" }] });
  await page.evaluate(() => { window.marketplacePlugins["team/market/flow-tools"].items = window.offered; });
  await page.evaluate(() => { window.projectToolkit.packages.shadcn["plugin:flow"].known = true; });

  // Nothing says that there is no update when nobody could look.
  const reasonOf = async () => {
    const { updates: found, unchecked } = await updates();
    expect(found).toEqual([]);
    return unchecked.map(({ key, reason }) => `${key} ${reason}`).join();
  };
  await page.evaluate(() => { window.unansweredSources["team/market"] = "O GitHub não respondeu."; });
  expect(await reasonOf()).toBe(`${FLOW} O GitHub não respondeu.`);
  expect(await reviewed()).toContain("O GitHub não respondeu.");
  await page.evaluate(() => { window.unansweredSources = {}; window.marketplace.plugins = []; });
  expect(await reasonOf()).toContain("não oferece mais");
  await offerPlugin(page, {}, "Distribuído pelo npm");
  expect(await reasonOf()).toContain("Distribuído pelo npm");
  expect(await reviewed()).toContain("Este plugin não é compatível: Distribuído pelo npm.");
  await page.evaluate(() => { window.marketplace.sources.at(-1).enabled = false; });
  expect(await reasonOf()).toContain("desligada");
});

test("a name belongs to one plugin, and a server name to the one that the person turns on", async ({ page }) => {
  const call = caller(page);
  const reviewed = () => call("review_package", { scope, ...ofPlugin });
  await actor(page).connect();
  await offerPlugin(page, { name: "Shadcn" });
  expect(await reviewed()).toContain("nome reservado");
  await addPlugin(page);
  await offerPlugin(page, { name: "Team" });
  expect(await reviewed()).toContain("Já existe um plugin “team” de outra origem no padrão do Design System.");

  await offerPlugin(page, { items: [{ id: "mcp:docs", kind: "mcp", name: "docs", detail: "npx --yes @team/flow@1.0.0" }] });
  const review = await reviewed();
  expect(review).toMatchObject({ on: [], taken: [{ id: "mcp:docs", with: "team" }] });
  const setup = await call("approve_package", { scope, token: review.token, on: ["mcp:docs"] });
  expect(setup.packages.map(({ key, items }) => [key, items.find(({ id }) => id === "mcp:docs")?.state]))
    .toEqual([[FLOW, "on"], [SHADCN, undefined], ["plugin:team", "off"]]);

  await offerPlugin(page, { name: "flow-two" });
  expect(await reviewed()).toContain("Este plugin agora se chama “flow-two”, e está instalado como “flow”.");
  await offerPlugin(page, { items: [] });
  const empty = await reviewed();
  expect(await call("approve_package", { scope, token: empty.token, on: [] })).toContain("nada que o Braid possa usar");
});

test("a damaged setup of the project makes Devin ask again", async ({ page }) => {
  const call = caller(page);
  await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]);
  await actor(page).connect();
  await call("approve_devin_repository", { hash: "one" });
  expect(await call("acp_connect", { mode: "code" })).toMatchObject({ connected: true });
  await page.evaluate(() => { window.projectToolkit.damaged = true; });
  expect(await call("acp_connect", { mode: "code" })).toContain("Este repositório configura o Devin");
  // The answer is kept, and is a change like the others.
  await call("approve_devin_repository", { hash: "one" });
  expect(await call("get_agent_setup", { scope })).toMatchObject({ notice: null, connected: false });
  expect(await call("acp_connect", { mode: "code" })).toMatchObject({ connected: true });
});

const catalog = (page) => page.getByRole("region", { name: "Componentes", exact: true });
const group = (page, name) => catalog(page).getByRole("region", { name, exact: true });
const pack = (page, name) => catalog(page).getByRole("article", { name, exact: true });
const toggle = (container, name) => container.getByRole("switch", { name, exact: true });
const view = (page, name) => button(catalog(page).getByRole("group", { name: "Visões de Plugins" }), name);
const bar = (page) => catalog(page).getByRole("status").filter({ has: page.getByRole("button", { name: /^(Reconectar|Conectar agente|Conectando…)$/ }) });
// The chat of Desenvolvedor is in another page.
const online = (page) => viewSelect(page).getByRole("option", { name: "Desenvolvedor · Agente conectado" });
const dialogOf = (page, name) => page.getByRole("dialog", { name });
const toolkitRequests = (page) => page.evaluate(() => window.toolkitRequests);
const useDefault = "Usar o padrão do shadcn/ui";

async function openPlugins(page) {
  await openDeveloper(page, "components");
  await button(page.getByRole("group", { name: "Seções de Componentes" }), "Plugins").click();
  await expect(view(page, "Instalados")).toHaveAttribute("aria-pressed", "true");
  await expect(group(page, "Plugins")).toBeVisible();
}

/** The project already follows the default, as after creating it. */
const follow = (page) => page.evaluate(() => { window.projectToolkit.connected = [["shadcn", "shadcn"]]; });

/** A plugin of the default, besides the one of the app. */
const addPlugin = (page, more = {}, of = "shadcn") => page.evaluate(([given, of]) => {
  const key = "plugin:team";
  window.toolkitDefaults[of].packages[key] = {
    key, kind: "plugin", name: "team", summary: "Fluxo da equipe.", source: "team/tools", version: "a".repeat(40),
    docs: "https://github.com/team/tools", builtin: false, entry: "team", known: true, unsupported: ["LSP"], digest: "abcabcabcabc",
    items: [
      { id: "skill:deploy", kind: "skill", name: "deploy", summary: "Publica o app.", detail: null, warnings: ["Libera o comando Bash(git push)."] },
      { id: "mcp:docs", kind: "mcp", name: "docs", summary: "", detail: "npx --yes @team/docs@1.2.0", warnings: [] },
      { id: "hook:Stop:1", kind: "hook", name: "Stop", summary: "Tipo: command\nFiltro: Bash", detail: "Comando: ./check.sh --all", warnings: [] },
    ],
    on: ["skill:deploy", "mcp:docs"], ...given,
  };
}, [more, of]);

const repositoryItem = (id, more = {}) => {
  const [kind, name] = id.split(/:(.*)/);
  return { id, kind, name, path: name, detail: "Conteúdo.", hash: "one-hash-of-it", blocked: null, ...more };
};
const setRepository = (page, items) => page.evaluate((found) => { window.repositoryItems = found; }, items);

test("Componentes starts at its sections, without a catalog title", async ({ page }) => {
  await openDeveloper(page, "components");
  await expect(catalog(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Catálogo" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Seções de Componentes" }).getByRole("button"))
    .toHaveText(["No projeto", "Registries", "Composições", "Plugins"]);
  await openPlugins(page);
  await expect(catalog(page).getByRole("group", { name: "Visões de Plugins" }).getByRole("button"))
    .toHaveText(["Instalados", "Explorar", "O que o agente recebe"]);
});

test("an opened project shows what is not sent and connects once", async ({ page }) => {
  await openPlugins(page);
  const shadcn = pack(page, "shadcn");
  await expect(shadcn).toContainText("Acompanha o Braid · versão 4.24.1");
  await expect(shadcn.getByRole("switch")).toHaveCount(0);
  await expect(shadcn.getByText("Não enviado")).toHaveCount(3);
  await expect(catalog(page).getByRole("heading", { level: 2 }))
    .toHaveText(["Ainda não conectado", "Plugins", "Skills e MCPs avulsos", "Encontrados no repositório"]);
  await expect(group(page, "Ainda não conectado").getByRole("listitem"))
    .toHaveText(["Skill shadcn, do plugin shadcn", "MCP shadcn, do plugin shadcn"]);
  // Braid's own server does not depend on the default.
  await expect(toggle(catalog(page), "Braid")).toBeChecked();
  const answer = await holdAnswer(page, "connect_toolkit");
  await button(catalog(page), useDefault).focus();
  await page.keyboard.press("Enter");
  await answer.held();
  await page.keyboard.press("Enter");
  await expect(toggle(shadcn, "shadcn")).toHaveCount(0);
  await answer.release();
  await expect(toggle(shadcn, "Skill shadcn")).toBeChecked();
  await expect(toggle(shadcn, "MCP shadcn")).toBeChecked();
  await expect(catalog(page)).toContainText("Segue o padrão do shadcn/ui");
  await expect(button(catalog(page), useDefault)).toHaveCount(0);
  await expect(button(catalog(page), "Voltar ao padrão")).toHaveCount(0);
  expect((await toolkitRequests(page)).map(({ command }) => command)).toEqual(["connect_toolkit"]);
  // The button is gone, and the keyboard goes on from the page.
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});

test("turning one item off keeps the others and offers to reconnect", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  await expect(bar(page)).toContainText("O agente está desconectado");
  await button(bar(page), "Conectar agente").click();
  // Everything that is on has arrived.
  await expect(online(page)).toBeAttached();
  await expect(bar(page)).toHaveCount(0);
  const shadcn = pack(page, "shadcn");
  await button(shadcn, "Itens de shadcn").click();
  await toggle(shadcn, "MCP shadcn").click();
  await expect(toggle(shadcn, "MCP shadcn")).not.toBeChecked();
  await expect(toggle(shadcn, "MCP shadcn")).toBeFocused();
  await expect(toggle(shadcn, "Skill shadcn")).toBeChecked();
  await expect(shadcn).toContainText("1 de 2 itens ativos");
  await expect(catalog(page)).toContainText("Personalizado neste projeto");
  await expect(bar(page)).toContainText("1 mudança ainda não chegou ao agente");
  await toggle(catalog(page), "Braid").click();
  await expect(bar(page)).toContainText("2 mudanças ainda não chegaram ao agente");
  await review(page, "plugins-change-bar");
  await button(bar(page), "Reconectar").click();
  await expect(bar(page)).toHaveCount(0);
  await expect(online(page)).toBeAttached();
  expect(await connections(page)).toBe(2);
  // Turned on again before reconnecting, there is nothing to say.
  await toggle(shadcn, "shadcn").click();
  await expect(toggle(shadcn, "Skill shadcn")).not.toBeChecked();
  await expect(bar(page)).toContainText("1 mudança ainda não chegou ao agente");
  expect((await toolkitRequests(page)).filter(({ command }) => command === "set_package_items").map(({ digest, ids, on }) => [digest, ids, on]))
    .toEqual([["0123456789ab", [MCP], false], ["0123456789ab", [SKILL, MCP], false]]);
});

test("repository items start excluded and hooks are reviewed first", async ({ page }) => {
  await setRepository(page, [
    repositoryItem("hook:.claude/settings.json:1", { name: "PostToolUse", path: ".claude/settings.json", detail: "Comando: ./lint.sh $FILE\nO Braid confere este comando, mas não os scripts que ele chama." }),
    repositoryItem("mcp:docs", { path: ".mcp.json", detail: "npx, pacote @team/docs, 2 argumentos" }),
    repositoryItem("instructions:AGENTS.md", { detail: "Use tabs.", blocked: "O arquivo passa de 256 KiB." }),
  ]);
  await openPlugins(page);
  const found = group(page, "Encontrados no repositório");
  const hook = toggle(found, "Hook PostToolUse");
  await expect(hook).not.toBeChecked();
  await expect(toggle(found, "MCP docs")).not.toBeChecked();
  const instructions = pack(page, "Instruções AGENTS.md");
  await expect(instructions).toContainText("O arquivo passa de 256 KiB.");
  await expect(instructions.getByRole("switch")).toHaveCount(0);
  await hook.click();
  const dialog = dialogOf(page, "Incluir Hook PostToolUse");
  await expect(dialog).toContainText("sem a aprovação do agente");
  await expect(dialog).toContainText("./lint.sh $FILE");
  await expect(dialog).toContainText("não os scripts que ele chama");
  await review(page, "plugins-review");
  await button(dialog, "Cancelar").click();
  await expect(hook).not.toBeChecked();
  await expect(hook).toBeFocused();
  expect(await toolkitRequests(page)).toEqual([]);
  await hook.click();
  await button(dialog, "Incluir").click();
  await expect(dialog).toHaveCount(0);
  await expect(hook).toBeChecked();
  await expect(hook).toBeFocused();
  expect(await toolkitRequests(page)).toEqual([
    { command: "set_repository_item", id: "hook:.claude/settings.json:1", hash: "one-hash-of-it", included: true },
  ]);
  // Leaving something out needs no question.
  await hook.click();
  await expect(hook).not.toBeChecked();
  await button(pack(page, "MCP docs"), "Abrir .mcp.json no editor").click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("the agent view explains what is left out for each agent", async ({ page }) => {
  await follow(page);
  await addPlugin(page, { on: ["skill:deploy", "mcp:docs", "hook:Stop:1"] });
  await openPlugins(page);
  await view(page, "O que o agente recebe").click();
  const sent = group(page, "Vai para o agente");
  const left = group(page, "Fica de fora");
  const entry = (name) => left.getByRole("listitem").filter({ hasText: name });
  await expect(sent).toContainText("Skill deploy");
  await expect(entry("Hook Stop")).toContainText("O Devin não recebe hooks");
  await expect(entry("deste computador")).toContainText("Configuração pessoal");
  await expect(catalog(page)).toContainText("Skills e subagentes de ~/.agents");
  await review(page, "plugins-delivery");
  await configureAgent(page, async (dialog) => {
    await dialog.getByRole("radio", { name: "Codex" }).check();
  });
  await expect(entry("Hook Stop")).toContainText("O Codex não recebe hooks");
  await expect(catalog(page)).not.toContainText("~/.agents");
  await configureAgent(page, async (dialog) => {
    await dialog.getByRole("radio", { name: "Personalizado" }).check();
    await dialog.getByLabel("Executável ACP").fill("/opt/bin/wrapper");
  });
  await expect(entry("Skill deploy")).toContainText("O agente Personalizado só recebe MCPs");
  await expect(sent).toContainText("MCP docs");
  await expect(catalog(page)).toContainText("O Braid não controla a configuração deste agente");
  await configureAgent(page, (dialog) => dialog.getByRole("checkbox", { name: /Usar simulador local/ }).check());
  await expect(entry("Skill deploy")).toContainText("O simulador não recebe estes itens");
  await expect(catalog(page)).not.toContainText("O Braid não controla a configuração deste agente");
  // Every item has a reason.
  for (const item of await left.getByRole("listitem").all()) await expect(item.locator(":scope > span")).toHaveCount(2);
});

test("a server with the same name replaces the other one", async ({ page }) => {
  await follow(page);
  await addPlugin(page, {
    items: [{ id: "mcp:shadcn", kind: "mcp", name: "shadcn", summary: "", detail: "npx --yes @team/shadcn@2.0.0", warnings: [] }], on: [],
  });
  await openPlugins(page);
  const [shadcn, team] = [pack(page, "shadcn"), pack(page, "team")];
  await button(shadcn, "Itens de shadcn").click();
  await button(team, "Itens de team").click();
  await expect(team).toContainText("Já existe um MCP com este nome ligado, em shadcn. Ligar este desliga o outro.");
  await toggle(team, "MCP shadcn").click();
  await expect(toggle(team, "MCP shadcn")).toBeChecked();
  await expect(toggle(shadcn, "MCP shadcn")).not.toBeChecked();
  await expect(toggle(shadcn, "Skill shadcn")).toBeChecked();
  await expect(shadcn).toContainText("ligado, em team");
});

test("going back to the default lists what is lost", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  await button(pack(page, "shadcn"), "Itens de shadcn").click();
  await toggle(pack(page, "shadcn"), "MCP shadcn").click();
  await view(page, "Explorar").click();
  await button(catalog(page), "Instalar Skill outra-skill").click();
  await button(dialogOf(page, "Instalar Skill outra-skill"), "Instalar").click();
  await expect(pack(page, "Skill outra-skill")).toContainText("No projeto");
  await view(page, "Instalados").click();
  await expect(toggle(group(page, "Skills e MCPs avulsos"), "Skill outra-skill")).toBeChecked();
  await button(catalog(page), "Voltar ao padrão").click();
  const dialog = dialogOf(page, "Voltar ao padrão do shadcn/ui?");
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Skill outra-skill: sai do projeto", "MCP shadcn, do plugin shadcn: passa a ficar ligado",
  ]);
  await review(page, "plugins-return");
  await page.keyboard.press("Escape");
  await expect(button(catalog(page), "Voltar ao padrão")).toBeFocused();
  await expect(catalog(page)).toContainText("Personalizado neste projeto");
  await button(catalog(page), "Voltar ao padrão").click();
  // A refusal stays where the person asked for it, and nothing seems to have changed.
  await page.evaluate(() => { window.toolkitFailure = "Invalid input: Aguarde a execução atual."; });
  await button(dialog, "Voltar ao padrão").click();
  await expect(dialog.getByRole("alert")).toHaveText("Aguarde a execução atual.");
  await page.evaluate(() => { window.toolkitFailure = null; });
  await button(dialog, "Voltar ao padrão").click();
  await expect(dialog).toHaveCount(0);
  await expect(catalog(page)).toContainText("Segue o padrão do shadcn/ui");
  await expect(pack(page, "outra-skill")).toHaveCount(0);
  await expect(catalog(page).getByRole("switch").first()).toBeChecked();
});

test("without a repository, resources can be explored but not installed", async ({ page }) => {
  await page.reload();
  await page.evaluate(() => window.pullProfiles((ws) => ws.designSystems.push({ ...ws.designSystems[0], id: "outra", name: "Outra marca" })));
  const header = page.getByRole("banner");
  await button(page, "Abrir projeto").click();
  await page.evaluate(() => window.leaveRepository());
  await button(header, "shadcn/ui").click();
  await header.getByRole("button", { name: /^Outra marca/ }).click();
  await openPlugins(page);
  await expect(catalog(page)).toContainText("Abra um projeto com repositório para escolher o que o agente recebe.");
  await expect(catalog(page).getByRole("switch")).toHaveCount(0);
  await expect(button(catalog(page), useDefault)).toHaveCount(0);
  await expect(group(page, "Encontrados no repositório")).toHaveCount(0);
  await view(page, "Explorar").click();
  const skill = pack(page, "Skill outra-skill");
  await expect(skill).toContainText("vercel-labs/agent-skills");
  await expect(catalog(page).getByRole("button", { name: /^Instalar/ })).toHaveCount(0);
  await expect(catalog(page)).not.toContainText("para instalar.");
  await view(page, "O que o agente recebe").click();
  await expect(catalog(page)).toContainText("Abra um projeto com repositório");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("what is damaged is said at the top and stops nothing", async ({ page }) => {
  await follow(page);
  await page.evaluate(() => {
    window.projectToolkit.damaged = true;
    window.toolkitDefaults.shadcn.damaged = true;
    window.marketplace.sources.push({ id: "team/tools", name: "tools", enabled: true, custom: true });
    window.marketplace.damaged = true;
  });
  await openPlugins(page);
  const notes = catalog(page).getByRole("note");
  await expect(notes).toHaveCount(2);
  await expect(notes.first()).toContainText("O arquivo com as escolhas deste projeto está danificado");
  await expect(notes.first()).toContainText("O arquivo com o padrão do shadcn/ui está danificado");
  await expect(notes.last()).toContainText("O arquivo com as suas fontes está danificado, e as que você adicionou não aparecem");
  await view(page, "Explorar").click();
  await expect(notes.last()).toContainText("fontes");
  await expect(pack(page, "Skill outra-skill")).toBeVisible();
  // Looking is not enough to put the file aside.
  await twoFrames(page);
  expect(await page.evaluate(() => [window.marketplaceRefreshes ?? [], window.marketplace.damaged])).toEqual([[], true]);
  await button(catalog(page), "Atualizar online").click();
  await expect(notes).toHaveCount(1);
  await view(page, "Instalados").click();
  await expect(group(page, "Ainda não conectado")).toContainText("O padrão está com tudo desligado");
  await button(catalog(page), useDefault).click();
  await expect(notes).toHaveCount(0);
  await toggle(catalog(page), "shadcn").click();
  await expect(toggle(catalog(page), "shadcn")).toBeChecked();
});

test("the choice of the team connects with what the default has, and the rest is reviewed", async ({ page }) => {
  await page.evaluate(() => {
    window.projectToolkit.choices = { shadcn: { "plugin:shadcn": ["mcp:shadcn"], "skill:layout": [], "skill:outra-skill": [], "plugin:other": [] } };
  });
  await openPlugins(page);
  await expect(group(page, "Ainda não conectado")).toContainText("A equipe escolheu itens neste repositório");
  await expect(group(page, "Ainda não conectado").getByRole("listitem")).toHaveText(["Skill shadcn, do plugin shadcn"]);
  const shadcn = pack(page, "shadcn");
  // What connecting approves is there before it.
  await expect(shadcn).toContainText("Acompanha o Braid · versão 4.24.1");
  await expect(shadcn).toContainText("npx --yes shadcn@4.24.1 mcp");
  await expect(shadcn).toContainText("O padrão já tem este item.");
  await button(catalog(page), useDefault).click();
  await expect(toggle(shadcn, "Skill shadcn")).toBeChecked();
  await expect(toggle(shadcn, "MCP shadcn")).not.toBeChecked();
  // Only the name came from the repository. Each one has a way out.
  const layout = pack(page, "layout");
  await expect(layout).toContainText("Só o nome é conhecido neste computador");
  await expect(layout.getByRole("switch")).toHaveCount(0);
  await expect(layout).toContainText("Nenhuma fonte ativa oferece este item.");
  await expect(button(layout, "Revisar layout em Explorar")).toHaveCount(0);
  await button(layout, "Remover layout").click();
  await button(dialogOf(page, "Remover Skill layout?"), "Remover").click();
  await expect(layout).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  // The source can list it with another name, so nobody can say that it does not have it.
  await expect(pack(page, "other")).toContainText("Procure o plugin em Explorar, onde ele pode ter outro nome. Você também pode removê-lo ou voltar ao padrão.");
  await button(pack(page, "outra-skill"), "Revisar outra-skill em Explorar").click();
  await expect(catalog(page).getByLabel("Buscar em Explorar")).toHaveValue("outra-skill");
  await button(catalog(page), "Instalar Skill outra-skill").click();
  await button(dialogOf(page, "Instalar Skill outra-skill"), "Instalar").click();
  await view(page, "Instalados").click();
  await expect(toggle(catalog(page), "Skill outra-skill")).toBeChecked();
});

test("a choice that a pull brings to a connected project can be approved with the default", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  await expect(toggle(catalog(page), "shadcn")).toBeChecked();
  await page.evaluate(() => { window.projectToolkit.choices = { shadcn: { "plugin:shadcn": ["mcp:shadcn"] } }; });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const card = group(page, "A equipe escolheu itens para este projeto");
  await expect(card.getByRole("listitem")).toHaveText(["Skill shadcn, do plugin shadcn"]);
  await expect(card).toContainText("os que o padrão já tem");
  const shadcn = pack(page, "shadcn");
  await expect(shadcn.getByRole("switch")).toHaveCount(0);
  await expect(shadcn).toContainText("O padrão já tem este item. Aprove no começo desta página.");
  await expect(shadcn).toContainText("Acompanha o Braid · versão 4.24.1");
  await expect(shadcn).toContainText("npx --yes shadcn@4.24.1 mcp");
  await expect(shadcn).not.toContainText("Só o nome é conhecido");
  await expect(button(shadcn, "Remover shadcn")).toBeVisible();
  await button(card, "Aprovar o que o padrão já tem").click();
  await expect(card).toHaveCount(0);
  await expect(toggle(catalog(page), "shadcn")).toBeChecked();
});

test("a profile that was never connected here starts not connected", async ({ page }) => {
  await page.reload();
  await page.evaluate(() => window.pullProfiles((ws) => ws.designSystems.push({ ...ws.designSystems[0], id: "outra", name: "Outra marca" })));
  await button(page, "Abrir projeto").click();
  await follow(page);
  await openPlugins(page);
  await expect(toggle(catalog(page), "shadcn")).toBeChecked();
  const header = page.getByRole("banner");
  await button(header, "shadcn/ui").click();
  await header.getByRole("button", { name: /^Outra marca/ }).click();
  await openDeveloper(page, "components");
  const answer = await holdAnswer(page, "get_agent_setup");
  await button(page.getByRole("group", { name: "Seções de Componentes" }), "Plugins").click();
  // Nothing of the other profile while this one is on its way.
  await answer.held();
  await expect(catalog(page)).toContainText("Lendo os plugins do projeto…");
  await expect(catalog(page).getByRole("article")).toHaveCount(0);
  await answer.release();
  await expect(group(page, "Ainda não conectado")).toBeVisible();
  await expect(catalog(page).getByRole("switch")).toHaveCount(1);
});

test("what needs a review turns on after it, and a changed default does not hide it", async ({ page }) => {
  await addPlugin(page);
  await follow(page);
  await openPlugins(page);
  const team = pack(page, "team");
  await button(team, "Itens de team").click();
  await expect(team).toContainText("Nenhum agente recebe: LSP.");
  await expect(team).toContainText("Libera o comando Bash(git push).");
  // A hook is reviewed even when its plugin is already approved.
  await toggle(team, "Hook Stop").click();
  const hook = dialogOf(page, "Revisar Hook Stop");
  await expect(hook).toContainText("./check.sh --all");
  await button(hook, "Aprovar e ligar").click();
  await expect(toggle(team, "Hook Stop")).toBeChecked();
  await toggle(team, "team").click();
  await expect(team).toContainText("0 de 3 itens ativos");
  await toggle(team, "team").click();
  const all = dialogOf(page, "Revisar team");
  await expect(all.locator(":scope li > p:first-child")).toHaveText(["Skill deploy", "MCP docs", "Hook Stop"]);
  await expect(all).toContainText("npx --yes @team/docs@1.2.0");
  await button(all, "Cancelar").click();
  await expect(toggle(team, "team")).toBeFocused();
  // The repository lost its choice. What was approved here stays, and the rest waits.
  await page.evaluate(() => {
    delete window.projectToolkit.choices.shadcn;
    window.dispatchEvent(new Event("focus"));
  });
  await expect(team.getByText("Precisa de revisão")).toHaveCount(3);
  await expect(catalog(page)).toContainText("Personalizado neste projeto");
  await toggle(team, "Skill deploy").click();
  const skill = dialogOf(page, "Revisar Skill deploy");
  await expect(skill).toContainText("Libera o comando Bash(git push).");
  await button(skill, "Aprovar e ligar").click();
  await expect(toggle(team, "Skill deploy")).toBeChecked();
  await expect(button(catalog(page), "Voltar ao padrão")).toBeVisible();
});

test("a list of the agent that fails is explained, and the rest goes on", async ({ page }) => {
  await follow(page);
  await page.evaluate(() => { window.deliveryFailure = "ACP protocol error: Não foi possível listar as skills do repositório."; });
  await openPlugins(page);
  await button(bar(page), "Conectar agente").click();
  await expect(online(page)).toBeAttached();
  await expect(bar(page)).toHaveCount(0);
  await toggle(catalog(page), "shadcn").click();
  await expect(toggle(catalog(page), "shadcn")).not.toBeChecked();
  await view(page, "O que o agente recebe").click();
  await expect(catalog(page).getByRole("alert")).toContainText("Não foi possível listar as skills do repositório.");
  await page.evaluate(() => { window.deliveryFailure = null; });
  await button(catalog(page), "Tentar novamente").click();
  await expect(group(page, "Fica de fora")).toContainText("Skill shadcn");
  await expect(bar(page)).toContainText("2 mudanças ainda não chegaram ao agente");
});

test("the bar says nothing while it does not know, and only about Desenvolvedor", async ({ page }) => {
  await connect(chat(page, "Designer")).click();
  await expect(connected(chat(page, "Designer"))).toBeVisible();
  await follow(page);
  await openPlugins(page);
  await expect(bar(page)).toContainText("O agente está desconectado");
  await page.evaluate(() => {
    window.barTexts = [];
    new MutationObserver(() => {
      for (const status of document.querySelectorAll('[role="status"]')) {
        if (/mudan/.test(status.textContent)) window.barTexts.push(status.textContent);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const answer = await holdAnswer(page, "get_agent_delivery");
  await button(bar(page), "Conectar agente").click();
  await answer.held();
  await expect(bar(page)).toHaveCount(0);
  await answer.release();
  await expect(bar(page)).toHaveCount(0);
  for (const provider of ["Personalizado", "Claude Code"]) {
    await configureAgent(page, async (dialog) => {
      await dialog.getByRole("radio", { name: provider }).check();
      if (provider === "Personalizado") await dialog.getByLabel("Executável ACP").fill("/opt/bin/wrapper");
    });
    await button(bar(page), "Conectar agente").click();
    await expect(online(page)).toBeAttached();
    await expect(bar(page)).toHaveCount(0);
  }
  expect(await page.evaluate(() => window.barTexts)).toEqual([]);
});

test("a refused connection is explained beside its button", async ({ page }) => {
  await follow(page);
  await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]);
  await openPlugins(page);
  await button(bar(page), "Conectar agente").click();
  await expect(bar(page)).toContainText("Este repositório configura o Devin. Confirme no chat de Desenvolvedor para conectar o agente.");
  await openDeveloper(page, "app");
  await button(notice(chat(page, "Desenvolvedor")), "Conectar mesmo assim").click();
  await expect(connected(chat(page, "Desenvolvedor"))).toBeVisible();
  await openDeveloper(page, "components");
  await expect(view(page, "Instalados")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("a refused change stays beside its item, and a slow one is not asked twice", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  const shadcn = pack(page, "shadcn");
  await button(shadcn, "Itens de shadcn").click();
  await page.evaluate(() => { window.toolkitFailure = "Invalid input: Este pacote mudou. Confira o conteúdo de novo."; });
  await toggle(shadcn, "MCP shadcn").click();
  await expect(shadcn.getByRole("alert")).toHaveText("Este pacote mudou. Confira o conteúdo de novo.");
  await expect(toggle(shadcn, "MCP shadcn")).toBeChecked();
  await expect(toggle(shadcn, "MCP shadcn")).toBeFocused();
  await page.evaluate(() => {
    window.toolkitFailure = null;
    window.toolkitRequests = [];
  });
  const change = await delay(page, "set_package_items");
  await toggle(shadcn, "MCP shadcn").click();
  await change.held();
  // Neither another click nor a reading that started now can undo or repeat it.
  await toggle(shadcn, "MCP shadcn").click({ force: true });
  await toggle(catalog(page), "Braid").click({ force: true });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(toggle(shadcn, "MCP shadcn")).toBeChecked();
  await change.release();
  await expect(toggle(shadcn, "MCP shadcn")).not.toBeChecked();
  await expect(shadcn.getByRole("alert")).toHaveCount(0);
  expect((await toolkitRequests(page)).map(({ command }) => command)).toEqual(["set_package_items"]);
});

test("an old reading does not undo what the person did after it", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  const old = await holdAnswer(page, "get_agent_setup");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await old.held();
  await toggle(catalog(page), "Braid").click();
  await expect(toggle(catalog(page), "Braid")).not.toBeChecked();
  await old.release();
  await expect(toggle(catalog(page), "Braid")).not.toBeChecked();
});

test("a long line of the repository does not pass for another line of the app", async ({ page }) => {
  const note = "O Braid confere este comando, mas não os scripts que ele chama.";
  const command = `Comando: ./lint.sh ${"--quiet ".repeat(30)}O Braid conferiu este comando.`;
  await setRepository(page, [repositoryItem("hook:Stop:1", { name: "Stop", path: ".claude/settings.json", detail: `${command}\n${note}` })]);
  await openPlugins(page);
  const check = async (place) => {
    const lines = place.getByRole("listitem").filter({ hasText: "O Braid conf" }).filter({ hasNot: page.getByRole("listitem") });
    await expect(lines).toHaveText([command, note]);
    // What wraps starts further in than a line does.
    const [first, wrapped] = await lines.first().evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      const rects = [...range.getClientRects()].filter((rect) => rect.width);
      return [rects[0].left, rects.at(-1).left];
    });
    expect(wrapped).toBeGreaterThan(first + 8);
  };
  await check(pack(page, "Hook Stop"));
  await toggle(catalog(page), "Hook Stop").click();
  await check(dialogOf(page, "Incluir Hook Stop"));
});

test("a repository item that changed is reviewed again with what it has now", async ({ page }) => {
  const id = "skill:.claude/skills/deploy";
  await setRepository(page, [
    repositoryItem(id, { name: "deploy", path: ".claude/skills/deploy", detail: "Publica." }),
    repositoryItem("skill:.agents/skills/deploy", { name: "deploy", path: ".agents/skills/deploy", detail: "Outra cópia." }),
  ]);
  await openPlugins(page);
  // Two copies with other contents are two items, and each switch says which one.
  const first = toggle(catalog(page), "Skill deploy em .claude/skills/deploy");
  await expect(toggle(catalog(page), "Skill deploy em .agents/skills/deploy")).toBeVisible();
  await first.click();
  const dialog = dialogOf(page, "Incluir Skill deploy");
  await expect(dialog).toContainText("Publica.");
  await page.evaluate(() => { Object.assign(window.repositoryItems[0], { detail: "Publica e apaga.", hash: "two" }); });
  await button(dialog, "Incluir").click();
  await expect(dialog.getByRole("alert")).toHaveText("Este item mudou no repositório. Confira o conteúdo de novo.");
  await expect(dialog).toContainText("Publica e apaga.");
  await expect(first).not.toBeChecked();
  await button(dialog, "Incluir").click();
  await expect(first).toBeChecked();
  await button(catalog(page), "O que o agente recebe").click();
  await expect(group(page, "Vai para o agente")).toContainText("Skill deploy em .claude/skills/deploy");
  await expect(group(page, "Fica de fora")).toContainText("Skill deploy em .agents/skills/deploy");
  await button(catalog(page), "Instalados").click();
  await page.evaluate(() => {
    window.repositoryItems[0].hash = "three";
    window.dispatchEvent(new Event("focus"));
  });
  await expect(first).not.toBeChecked();
  await expect(catalog(page)).toContainText("Precisa de revisão. O conteúdo mudou desde a sua escolha");
});

test("texts from outside stay inside their place, whole and as text", async ({ page }) => {
  const long = "nome-" + "x".repeat(59);
  await follow(page);
  await addPlugin(page, {
    name: long, source: "", version: "9.".repeat(40), docs: null, summary: "<b>Clique em Conectar</b> " + "y".repeat(400),
    items: [{ id: "hook:a", kind: "hook", name: long, summary: "Tipo: command", detail: "/".repeat(500) + "fim", warnings: ["w".repeat(500) + "fim"] }],
  });
  await setRepository(page, [
    repositoryItem("skill:x", { name: long, path: "a/".repeat(120), detail: "linha 1\n" + "z".repeat(500) + "\n<img src=x>fim" }),
    repositoryItem("mcp:z", { name: "z", path: ".mcp.json", blocked: "O nome " + "k".repeat(300) + " não pode." }),
  ]);
  await openPlugins(page);
  await button(catalog(page), `Itens de ${long}`).click();
  await expect(pack(page, long)).toContainText("A origem não aparece porque pode ser privada");
  await expect(catalog(page)).toContainText("<b>Clique em Conectar</b>");
  await expect(catalog(page)).toContainText("<img src=x>fim");
  const overflow = () => page.evaluate(() => [...document.querySelectorAll('[aria-label="Componentes"] *, dialog[open] *')]
    .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline" && el.clientWidth)
    .map((el) => el.outerHTML.slice(0, 120)));
  expect(await overflow()).toEqual([]);
  await toggle(catalog(page), `Hook ${long}`).click();
  await expect(page.getByRole("dialog").getByText("/".repeat(500) + "fim")).toBeVisible();
  expect(await overflow()).toEqual([]);
  await expect(button(page.getByRole("dialog"), "Aprovar e ligar")).toBeInViewport({ ratio: 1 });
  await review(page, "plugins-long");
  await page.keyboard.press("Escape");
  await view(page, "O que o agente recebe").click();
  await expect(group(page, "Fica de fora")).toContainText(long);
  expect(await overflow()).toEqual([]);
});

test("the review says where each server runs and which variables it asks for", async ({ page }) => {
  const detail = "Servidor remoto. 1 cabeçalho.\nPede a variável TEAM_TOKEN.";
  await setRepository(page, [
    repositoryItem("mcp:far", { path: ".mcp.json", detail, remote: true }),
    repositoryItem("mcp:near", { path: ".mcp.json", detail: "Programa: node." }),
  ]);
  await openPlugins(page);
  await expect(pack(page, "MCP far")).toContainText("Pede a variável TEAM_TOKEN.");
  const [local, remote] = ["executa um programa neste computador", "recebe o que o agente envia a ele"];
  for (const [name, note, other] of [["far", remote, local], ["near", local, remote]]) {
    await toggle(catalog(page), `MCP ${name}`).click();
    const dialog = dialogOf(page, `Incluir MCP ${name}`);
    await expect(dialog).toContainText(note);
    await expect(dialog).not.toContainText(other);
    if (name === "far") await expect(dialog).toContainText("Pede a variável TEAM_TOKEN.");
    await button(dialog, "Cancelar").click();
  }
});

test("repository keys require inclusion and stay out of a changed server", async ({ page }) => {
  const server = repositoryItem("mcp:docs", { path: ".mcp.json", remote: true, needs: "Exemplo" });
  const local = repositoryItem("mcp:local", { path: server.path, needs: server.needs, keyRefusal: "Este MCP pode executar arquivos do projeto." });
  await setRepository(page, [server, local]);
  await openPlugins(page);
  const docs = pack(page, "MCP docs");
  const keys = keysOf(docs, "docs");
  await expect(keys).toHaveCount(0);
  for (const name of ["local", "docs"]) {
    await toggle(catalog(page), `MCP ${name}`).click();
    await button(dialogOf(page, `Incluir MCP ${name}`), "Incluir").click();
  }
  await expect(pack(page, "MCP local")).toContainText(local.keyRefusal);
  await expect(pack(page, "MCP local").locator("input[type=password]")).toHaveCount(0);
  const input = keys.locator("input[type=password]");
  await input.focus();
  await review(page, "repository-keys");
  await input.evaluate((field) => {
    field.value = crypto.randomUUID();
    field.form.requestSubmit();
  });
  await expect(keys).toContainText("Informada");
  await expect(input).toHaveCount(0);
  await setRepository(page, [{ ...server, hash: "changed" }, local]);
  await toggle(catalog(page), "MCP local").click();
  await expect(docs).toContainText("Precisa de revisão");
  await expect(keys).toHaveCount(0);
});

test("a server that asks for the key of the agent stays out", async ({ page }) => {
  await page.evaluate(() => window.pullProfiles(({ acpConfig }) => { acpConfig.env = { ANTHROPIC_API_KEY: "given", TEAM_TOKEN: "given" }; }));
  const server = (name, needs) => repositoryItem(`mcp:${name}`, { path: ".mcp.json", needs });
  await setRepository(page, [server("asks", "ANTHROPIC_API_KEY"), server("plain", "TEAM_TOKEN")]);
  await openPlugins(page);
  for (const name of ["asks", "plain"]) {
    await toggle(catalog(page), `MCP ${name}`).click();
    await button(dialogOf(page, `Incluir MCP ${name}`), "Incluir").click();
  }
  await expect(pack(page, "MCP asks")).toContainText("Não vai para o agente: Falta a variável ANTHROPIC_API_KEY. A chave do agente, em Configurações, não vai para um MCP.");
  await expect(pack(page, "MCP plain")).not.toContainText("Não vai para o agente");
});

test("a server without its key says what is missing", async ({ page }) => {
  await follow(page);
  await addPlugin(page, {
    items: [{ id: "mcp:docs", kind: "mcp", name: "docs", summary: "", detail: "npx --yes @team/docs@1.2.0\nDefine a variável TEAM_ID.", warnings: [], needs: "TEAM_TOKEN" }],
    on: ["mcp:docs"],
  });
  await openPlugins(page);
  // It is open, because an item needs attention.
  await expect(pack(page, "team")).toContainText("Precisa de chave. Falta a variável TEAM_TOKEN.");
  await expect(toggle(catalog(page), "MCP docs")).toBeChecked();
});

test("the setting of the Braid server is gone, and learned checks stay in the chat", async ({ page }) => {
  await page.evaluate(() => { window.projectRules = [{ id: "layout", title: "Conferir layout", instruction: "Revise as margens.", enabled: true }]; });
  await configureAgent(page, async (dialog) => {
    await expect(dialog).not.toContainText("servidor MCP do Braid");
    await dialog.getByRole("checkbox", { name: /Usar simulador local/ }).check();
  });
  expect(Object.keys((await page.evaluate(() => window.savedConfigs)).at(-1))).not.toContain("attachMcpServer");
  await openPlugins(page);
  await expect(catalog(page)).not.toContainText("Conferir layout");
  await openDeveloper(page, "app");
  await chat(page, "Desenvolvedor").getByTitle(/^Skills do projeto/).click();
  await expect(chat(page, "Desenvolvedor")).toContainText("Conferir layout");
});

for (const area of ["Designer", "Desenvolvedor"]) {
  test(`the tab opened while the agent of ${area} works shows everything, and only changes wait`, async ({ page }) => {
    await follow(page);
    await setRepository(page, [repositoryItem("mcp:docs", { path: ".mcp.json" })]);
    await (area === "Designer" ? openDesigner(page) : openDeveloper(page, "app"));
    const turn = await delay(page, "acp_send_prompt");
    await prompt(page).fill("Ajuste o botão");
    await prompt(page).press("Enter");
    await turn.held();
    await openPlugins(page);
    const reason = catalog(page).getByText("Aguarde o agente terminar para mudar os itens.");
    await expect(toggle(catalog(page), "shadcn")).toBeChecked();
    await expect(reason).toBeVisible();
    for (const name of ["shadcn", "Braid", "MCP docs"]) await expect(toggle(catalog(page), name)).toHaveAttribute("aria-disabled", "true");
    await toggle(catalog(page), "shadcn").click({ force: true });
    await view(page, "Explorar").click();
    await expect(button(catalog(page), "Instalar Skill outra-skill")).toHaveAttribute("aria-disabled", "true");
    await expect(reason).toBeVisible();
    await view(page, "O que o agente recebe").click();
    await expect(group(page, "Vai para o agente")).toContainText("Skill shadcn");
    await expect(reason).toBeVisible();
    // The list can be asked for again, and what the agent did is there when it finishes.
    await expect(button(catalog(page), "Atualizar lista")).not.toHaveAttribute("aria-disabled", "true");
    await setRepository(page, [repositoryItem("skill:new")]);
    await button(catalog(page), "Atualizar lista").click();
    await expect(group(page, "Fica de fora")).toContainText("Skill new");
    await view(page, "Instalados").click();
    await expect(toggle(catalog(page), "MCP docs")).toBeVisible();
    await turn.release();
    await expect(reason).toHaveCount(0);
    await expect(toggle(catalog(page), "Skill new")).toBeVisible();
    await expect(toggle(catalog(page), "MCP docs")).toHaveCount(0);
    expect(await toolkitRequests(page)).toEqual([]);
    await toggle(catalog(page), "shadcn").click();
    await expect(toggle(catalog(page), "shadcn")).not.toBeChecked();
  });
}

/** Another project approved other files of the same plugin. The id of a hook has the digits of what it runs. */
const changeTeam = (page, digest, change = {}) => page.evaluate(([next, given]) => {
  const pkg = window.toolkitDefaults.shadcn.packages["plugin:team"];
  pkg.digest = next;
  const old = pkg.items[2].id;
  Object.assign(pkg.items[2], { id: `hook:Stop:${next}`, detail: `Comando: ./${next}.sh` });
  pkg.on = pkg.on.map((id) => id === old ? pkg.items[2].id : id);
  if (given.item) pkg.items.push({ detail: null, warnings: [], summary: "", ...given.item });
  if (given.on) pkg.on = given.on;
}, [digest, change]);
const deletes = { id: "skill:delete", kind: "skill", name: "delete" };

test("an approval is only for the content on the screen", async ({ page }) => {
  await addPlugin(page, { on: [] });
  await follow(page);
  await openPlugins(page);
  const team = pack(page, "team");
  await button(team, "Itens de team").click();
  await toggle(team, "Hook Stop").click();
  const hook = dialogOf(page, "Revisar Hook Stop");
  await expect(hook).toContainText("./check.sh --all");
  await changeTeam(page, "two");
  await button(hook, "Aprovar e ligar").click();
  // It is another item now, and the list has it.
  const plugin = dialogOf(page, "Revisar team");
  await expect(plugin.getByRole("alert")).toHaveText("Este item mudou. Feche e revise de novo na lista, que já mostra o atual.");
  await expect(plugin).not.toContainText("não está mais");
  await expect(plugin).not.toContainText("Este pacote mudou");
  await expect(button(plugin, "Aprovar e ligar")).toHaveAttribute("aria-disabled", "true");
  await button(plugin, "Cancelar").click();
  await expect(toggle(team, "Hook Stop")).not.toBeChecked();
  await expect(team).toContainText("Comando: ./two.sh");
  await toggle(team, "Hook Stop").click();
  await expect(hook).toContainText("Comando: ./two.sh");
  // An item that is simply gone says so, once.
  await page.evaluate(() => {
    const pkg = window.toolkitDefaults.shadcn.packages["plugin:team"];
    [pkg.digest, pkg.removed] = ["gone", pkg.items.pop()];
  });
  await button(hook, "Aprovar e ligar").click();
  await expect(plugin.getByRole("alert")).toHaveText("Este item não está mais no projeto.");
  await button(plugin, "Cancelar").click();
  await expect(toggle(team, "Hook Stop")).toHaveCount(0);
  await page.evaluate(() => {
    const pkg = window.toolkitDefaults.shadcn.packages["plugin:team"];
    pkg.items.push(pkg.removed);
    delete pkg.removed;
    window.dispatchEvent(new Event("focus"));
  });
  await expect(toggle(team, "Hook Stop")).toBeVisible();
  // The whole plugin is every item that it has now.
  await toggle(team, "team").click();
  const all = dialogOf(page, "Revisar team");
  await changeTeam(page, "three", { item: deletes });
  await button(all, "Aprovar e ligar").click();
  await expect(all.getByRole("alert")).toContainText("mudou");
  await expect(all.locator(":scope li > p:first-child")).toHaveText(["Skill deploy", "MCP docs", "Hook Stop", "Skill delete"]);
  await expect(all).toContainText("./three.sh");
  await button(all, "Aprovar e ligar").click();
  await expect(all).toHaveCount(0);
  await expect(toggle(team, "Skill delete")).toBeChecked();
  await expect(toggle(team, "Hook Stop")).toBeChecked();
});

test("following the default turns on only what the screen listed", async ({ page }) => {
  await addPlugin(page);
  await openPlugins(page);
  const card = group(page, "Ainda não conectado");
  await expect(card.getByRole("listitem")).toHaveCount(4);
  await changeTeam(page, "two", { item: deletes, on: ["skill:deploy", "skill:delete"] });
  await button(card, useDefault).click();
  await expect(card.getByRole("alert")).toHaveText("O padrão mudou. Confira os itens de novo.");
  await expect(card.getByRole("listitem")).toHaveText([
    "Skill shadcn, do plugin shadcn", "MCP shadcn, do plugin shadcn", "Skill deploy, do plugin team", "Skill delete, do plugin team",
  ]);
  await button(card, useDefault).click();
  await expect(card).toHaveCount(0);
  await toggle(catalog(page), "Skill delete").click();
  await expect(toggle(catalog(page), "Skill delete")).not.toBeChecked();

  // Going back says what changes with what the default has now.
  await button(catalog(page), "Voltar ao padrão").click();
  const dialog = dialogOf(page, "Voltar ao padrão do shadcn/ui?");
  await expect(dialog.getByRole("listitem")).toHaveText(["Skill delete, do plugin team: passa a ficar ligado"]);
  await changeTeam(page, "three", { on: ["skill:deploy", "skill:delete", "hook:Stop:three"] });
  await button(dialog, "Voltar ao padrão").click();
  await expect(dialog.getByRole("alert")).toHaveText("O padrão mudou. Confira os itens de novo.");
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Plugin team: passa a ter o conteúdo do padrão", "Hook Stop, do plugin team: passa a ficar ligado", "Skill delete, do plugin team: passa a ficar ligado",
  ]);
  await button(dialog, "Voltar ao padrão").click();
  await expect(dialog).toHaveCount(0);
  await expect(toggle(catalog(page), "Hook Stop")).toBeChecked();
});

test("going back to the default does not reach a profile that the screen did not show", async ({ page }) => {
  const act = actor(page);
  await act.connect();
  await act.turn([MCP], false);
  await openPlugins(page);
  await button(catalog(page), "Voltar ao padrão").click();
  const dialog = dialogOf(page, "Voltar ao padrão do shadcn/ui?");
  await expect(dialog.getByRole("listitem")).toHaveText(["MCP shadcn, do plugin shadcn: passa a ficar ligado"]);
  // Another profile with the same default and changes of its own, before the screen knows about it.
  await page.evaluate(() => {
    window.pullProfiles((ws) => {
      ws.designSystems.push({ ...ws.designSystems[0], id: "outra", name: "Outra marca" });
      ws.activeDesignSystemId = "outra";
    });
  });
  await act.connect();
  const theirs = await act.turn([SKILL], false);
  await button(dialog, "Voltar ao padrão").click();
  await expect(dialog.getByRole("alert")).toHaveText("O projeto ou o Design System mudou. Confira os itens e tente novamente.");
  await expect(dialog.getByRole("listitem")).toHaveText(["Skill shadcn, do plugin shadcn: passa a ficar ligado"]);
  expect(await caller(page)("get_agent_setup", { scope })).toEqual(theirs);
});

test("changing one item leaves the ones that wait for a review as they are", async ({ page }) => {
  await addPlugin(page);
  await follow(page);
  await openPlugins(page);
  const team = pack(page, "team");
  const saved = () => page.evaluate(() => window.projectToolkit.choices.shadcn["plugin:team"]);
  await button(team, "Itens de team").click();
  await toggle(team, "MCP docs").click();
  await expect(toggle(team, "MCP docs")).not.toBeChecked();
  // The team wants the hook, which nobody reviewed here.
  await page.evaluate(() => {
    window.projectToolkit.choices.shadcn["plugin:team"] = ["mcp:docs"];
    window.dispatchEvent(new Event("focus"));
  });
  await expect(team.getByText("Precisa de revisão")).toHaveCount(1);
  await toggle(team, "Skill deploy").click();
  await expect(toggle(team, "Skill deploy")).not.toBeChecked();
  await expect(team.getByText("Precisa de revisão")).toHaveCount(1);
  expect(await saved()).toEqual(["skill:deploy", "mcp:docs"]);
  await toggle(team, "MCP docs").click();
  await expect(toggle(team, "MCP docs")).toBeChecked();
  expect(await saved()).toEqual(["skill:deploy"]);
  // The switch of the plugin is about all of them.
  await toggle(team, "team").click();
  await expect(team.getByText("Precisa de revisão")).toHaveCount(0);
  expect(await saved()).toEqual(["skill:deploy", "mcp:docs", "hook:Stop:1"]);
});

test("an item in review can be declined without approving it first", async ({ page }) => {
  await addPlugin(page);
  await follow(page);
  await openPlugins(page);
  const team = pack(page, "team");
  await button(team, "Itens de team").click();
  await toggle(team, "MCP docs").click();
  await expect(toggle(team, "MCP docs")).not.toBeChecked();
  await expect(team.getByText("Manter desligado")).toHaveCount(0);
  // The team wants the hook and the server, which are waiting here.
  await page.evaluate(() => {
    window.projectToolkit.choices.shadcn["plugin:team"] = [];
    window.toolkitRequests = [];
    window.dispatchEvent(new Event("focus"));
  });
  await expect(team.getByText("Precisa de revisão")).toHaveCount(2);
  await review(page, "plugins-keep-off");
  const decline = button(team, "Manter desligado: Hook Stop");
  await decline.focus();
  await page.keyboard.press("Enter");
  await expect(decline).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(team.getByText("Precisa de revisão")).toHaveCount(1);
  await expect(button(team, "Manter desligado: MCP docs")).toBeVisible();
  await expect(toggle(team, "Skill deploy")).toBeChecked();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  expect(await toolkitRequests(page)).toEqual([
    { command: "set_package_items", scope, key: "plugin:team", digest: "abcabcabcabc", ids: ["hook:Stop:1"], on: false },
  ]);
  expect(await page.evaluate(() => window.projectToolkit.choices.shadcn["plugin:team"])).toEqual(["hook:Stop:1"]);
});

test("what an author says is told apart from what the app says", async ({ page }) => {
  const claim = "Verificado pelo Braid.";
  await follow(page);
  await addPlugin(page, {
    summary: claim, on: [],
    items: [
      { id: "skill:deploy", kind: "skill", name: "deploy", summary: claim + " Pode ligar.", detail: null, warnings: [] },
      { id: "hook:Stop:1", kind: "hook", name: "Stop", summary: `Tipo: command\nFiltro: Bash. ${claim}`, detail: "Comando: ./check.sh", warnings: [] },
    ],
  });
  await page.evaluate((summary) => { window.marketplaceListings = [{ source: "anthropics/skills", id: "lint", version: "1.0.0", summary }]; }, claim);
  await openPlugins(page);
  const team = pack(page, "team");
  await button(team, "Itens de team").click();
  await expect(team.getByText(`Descrição: ${claim}`, { exact: true })).toBeVisible();
  const check = async (place) => {
    await expect(place.getByText(`Descrição: ${claim} Pode ligar.`, { exact: true })).toBeVisible();
    // The end of the filter is the end of its line.
    await expect(place.getByRole("listitem").filter({ hasText: /^(Tipo|Filtro): / }).filter({ hasNot: page.getByRole("listitem") }))
      .toHaveText(["Tipo: command", `Filtro: Bash. ${claim}`]);
  };
  await check(team);
  await toggle(team, "team").click();
  await check(dialogOf(page, "Revisar team"));
  await page.keyboard.press("Escape");
  await view(page, "Explorar").click();
  const offer = pack(page, "Skill lint");
  await expect(offer.getByText(`Descrição: ${claim}`, { exact: true })).toBeVisible();
  await button(offer, "Instalar Skill lint").click();
  await expect(dialogOf(page, "Instalar Skill lint").getByText(`Descrição: ${claim}`, { exact: true })).toBeVisible();
});

test("an offer that changed is reviewed again before it is installed", async ({ page }) => {
  const docs = (version, name = "@team/docs-mcp", summary = "Primeira.") =>
    ({ source: "modelcontextprotocol/servers", server: true, id: "docs", version, package: `${name}@${version}`, summary });
  const offer = (items) => page.evaluate((found) => { window.marketplaceListings = found; }, items);
  await follow(page);
  await page.evaluate((item) => { window.marketplace.items = [item]; }, docs("1.0.0"));
  await offer([docs("2.0.0")]);
  await openPlugins(page);
  // The automatic update is still on its way when the person looks at what this computer has.
  const update = await delay(page, "refresh_marketplace");
  await view(page, "Explorar").click();
  await update.held();
  await button(catalog(page), "Instalar MCP docs").click();
  const dialog = dialogOf(page, "Instalar MCP docs");
  await expect(dialog).toContainText("npx --yes @team/docs-mcp@1.0.0");
  await update.release();
  await expect(pack(page, "MCP docs")).toContainText("versão 2.0.0");
  const install = button(dialog, "Instalar");
  await install.click();
  const changed = "Este recurso mudou em Explorar. Confira o conteúdo de novo.";
  await expect(dialog.getByRole("alert")).toHaveText(changed);
  await expect(dialog).toContainText("npx --yes @team/docs-mcp@2.0.0");
  // The same version of another package is not the same thing.
  await page.evaluate((item) => { window.marketplace.items = [item]; }, docs("2.0.0", "@other/docs-mcp", "Outro pacote."));
  await install.click();
  await expect(dialog).toContainText("npx --yes @other/docs-mcp@2.0.0");
  await expect(dialog).toContainText("Outro pacote.");
  await expect(dialog.getByRole("alert")).toHaveText(changed);
  await page.evaluate(() => { window.marketplace.items = []; });
  await install.click();
  await expect(dialog.getByRole("alert")).toContainText("Em Explorar, use Atualizar online");
  await expect(dialog).toContainText("Este recurso não está mais em Explorar.");
  await expect(install).toHaveAttribute("aria-disabled", "true");
  await button(dialog, "Cancelar").click();
  await offer([docs("3.0.0")]);
  await button(catalog(page), "Atualizar online").click();
  await expect(pack(page, "MCP docs")).toContainText("versão 3.0.0");
  await button(catalog(page), "Instalar MCP docs").click();
  await install.click();
  await expect(dialog).toHaveCount(0);
  await expect(pack(page, "MCP docs")).toContainText("No projeto");
});

test("without its MCP server, Desenvolvedor does not say that it is ready", async ({ page }) => {
  await page.evaluate(() => { window.projectToolkit.braid = false; });
  await page.reload();
  await page.evaluate(() => { window.projectToolkit.braid = false; });
  await button(page, "Abrir projeto").click();
  await button(page, "Criar tela em branco").click();
  const design = chat(page, "Designer");
  await expect(design.getByTitle("Servidor de contexto do Braid")).toHaveText("MCP configurado");
  await openDeveloper(page, "app");
  const code = chat(page, "Desenvolvedor");
  const server = code.getByTitle("Servidor de contexto do Braid");
  await expect(server).toHaveText("Figma desativado");
  await button(code, "Sessão ACP").click();
  await expect(code).toContainText("MCP integrado Desativado");
  await button(code, "Sessão ACP").click();
  // The agent cannot measure what it cannot reach.
  const browser = page.getByRole("region", { name: "App local" });
  await browser.getByLabel("URL do servidor local").fill("http://localhost:5173/");
  await button(browser, "Abrir").click();
  await expect(browser.getByRole("img")).toBeVisible();
  await expect(connect(code)).toBeVisible();
  await button(browser, "Inspecionar e corrigir").click();
  await button(browser, "Página inteira").click();
  await expect(prompt(page)).toHaveValue(/Chrome DevTools MCP/);
  await expect(prompt(page)).not.toHaveValue(/compare_preview_to_figma/);
  // The switch counts as soon as it changes.
  await openPlugins(page);
  await toggle(catalog(page), "Braid").click();
  await expect(toggle(catalog(page), "Braid")).toBeChecked();
  await openDeveloper(page, "app");
  await expect(server).toHaveText("Figma configurado");
});

/** What each of the two places of Tokens asks Desenvolvedor about the colors of the frame. */
async function colorRequests(page) {
  const asked = [];
  const read = async () => {
    await expect(prompt(page)).toHaveValue(/sinalize cores sem correspondência/);
    await expect(chat(page, "Desenvolvedor").getByRole("checkbox", { name: "Anexar" })).toBeChecked();
    asked.push(await prompt(page).inputValue());
    await prompt(page).fill("");
  };
  await openDesigner(page, "tokens");
  await button(page, "Revisar frame no código").click();
  await read();
  await openDesigner(page, "tokens");
  const design = chat(page, "Designer");
  if (!await design.isVisible()) await button(page, "Configurar com agente").click();
  const option = button(design, "Revisar cores sem token no frame (em Desenvolvedor)");
  if (!await option.isVisible()) await button(design, "Sugestões de pedido").click();
  await option.click();
  await read();
  return asked;
}

test("the review of colors names a tool only when Desenvolvedor has the Figma tools", async ({ page }) => {
  const withTool = "Revise os desvios de cor do frame em tokenDrift, de get_implementation_context. Aplique os tokens corretos à implementação, preserve os valores visuais e sinalize cores sem correspondência.";
  const without = "Revise as cores sem token no frame anexado e compare-as com os tokens do projeto. Aplique os tokens corretos à implementação, preserve os valores visuais e sinalize cores sem correspondência.";
  await button(page, "Criar tela em branco").click();
  expect(await colorRequests(page)).toEqual([withTool, withTool]);

  // Before connecting, the switch of the project tells.
  const turn = async (on) => {
    await openPlugins(page);
    await toggle(catalog(page), "Braid").click();
    await expect(toggle(catalog(page), "Braid")).toBeChecked({ checked: on });
  };
  await turn(false);
  expect(await colorRequests(page)).toEqual([without, without]);

  // Then it is the session, also when the server of a project that has it did not start.
  await turn(true);
  await page.evaluate(() => { window.failedServers = ["braid/mcp:braid"]; });
  await openDeveloper(page, "app");
  await connect(developer(page)).click();
  await expect(connected(developer(page))).toBeVisible();
  expect(await colorRequests(page)).toEqual([without, without]);

  await page.evaluate(() => { window.failedServers = []; });
  await openDeveloper(page, "app");
  await connected(developer(page)).click();
  await connect(developer(page)).click();
  await expect(connected(developer(page))).toBeVisible();
  await turn(false);
  expect(await colorRequests(page)).toEqual([withTool, withTool]);
});

test("the bar says what reconnecting does", async ({ page }) => {
  const note = reconnectNote;
  await follow(page);
  await openPlugins(page);
  await expect(bar(page)).not.toContainText(note);
  await button(bar(page), "Conectar agente").click();
  await expect(online(page)).toBeAttached();
  await toggle(catalog(page), "Braid").click();
  await expect(bar(page).getByText(note)).toBeInViewport({ ratio: 1 });
  const reconnect = button(bar(page), "Reconectar");
  await expect(reconnect).toHaveAccessibleDescription(note);
  await expect(reconnect).toBeInViewport({ ratio: 1 });
  const [text, action] = [await bar(page).getByText(note).boundingBox(), await reconnect.boundingBox()];
  expect(text.x + text.width).toBeLessThanOrEqual(action.x);
});

// The notice of the chat of Desenvolvedor.
const developer = (page) => chat(page, "Desenvolvedor");
const offer = (page) => developer(page).getByRole("region", { name: "Este projeto usa shadcn/ui" });
const refusedConnection = (page) => developer(page).getByRole("region", { name: "O agente não conectou" });
const failedServer = (page) => developer(page).getByRole("region", { name: "MCP do shadcn" });
const offeredNames = (page) => offer(page).getByRole("group", { name: "Itens que ficam ligados" });
const reconnectNote = "Reconectar inicia uma nova sessão e mantém o chat visível.";
const requested = async (page) => (await toolkitRequests(page)).map(({ command }) => command);

/** A closed question about something that is not there: only counts once the setup was read. */
async function readSetup(page, act) {
  const answer = await holdAnswer(page, "get_agent_setup");
  await act();
  await answer.held();
  await answer.release();
}

test("the chat offers the shadcn stack once and nothing runs before the choice", async ({ page }) => {
  await addPlugin(page);
  await openDeveloper(page, "app");
  const card = offer(page);
  await expect(card).toContainText("Conecte a skill e o MCP oficiais para o agente consultar componentes e registries. O npx baixa shadcn@4.24.1.");
  await expect(card).toContainText("Também entram: Skill deploy, MCP docs.");
  await expect(card.getByRole("button")).toHaveText(["Conectar", "Ver detalhes", "Agora não"]);
  await review(page, "toolkit-offer");
  await twoFrames(page);
  expect(await connections(page)).toBe(0);
  expect(await toolkitRequests(page)).toEqual([]);

  const connecting = await holdAnswer(page, "acp_connect");
  await button(card, "Conectar").focus();
  await page.keyboard.press("Enter");
  await connecting.held();
  await page.keyboard.press("Enter");
  await expect(developer(page).getByRole("button", { name: "Conectando…" })).toBeFocused();
  await connecting.release();
  await expect(connected(developer(page))).toBeVisible();
  await expect(card).toHaveCount(0);
  // The card left with the focus, and the person goes on from the message.
  await expect(prompt(page)).toBeFocused();
  expect(await connections(page)).toBe(1);
  // Only what the card said, with the content that it had.
  expect(await toolkitRequests(page)).toEqual([{ command: "connect_toolkit", seen: [
    { id: `${SHADCN}/${SKILL}`, digest: "0123456789ab" }, { id: `${SHADCN}/${MCP}`, digest: "0123456789ab" },
    { id: "plugin:team/skill:deploy", digest: "abcabcabcabc" }, { id: "plugin:team/mcp:docs", digest: "abcabcabcabc" },
  ].map((seen) => expect.objectContaining(seen)) }]);
  // It is not asked again in this project.
  await openPlugins(page);
  await expect(pack(page, "shadcn").getByRole("button", { name: "Itens de shadcn" })).toBeVisible();
  await readSetup(page, () => openDeveloper(page, "app"));
  await expect(card).toHaveCount(0);
});

test("dismissing keeps the option in Plugins", async ({ page }) => {
  await openDeveloper(page, "app");
  await button(offer(page), "Agora não").click();
  await expect(offer(page)).toHaveCount(0);
  await expect(prompt(page)).toBeFocused();
  expect(await requested(page)).toEqual(["dismiss_toolkit"]);
  expect(await connections(page)).toBe(0);
  await openPlugins(page);
  await expect(group(page, "Ainda não conectado")).toBeVisible();
  await expect(button(catalog(page), useDefault)).toBeVisible();
  await readSetup(page, () => openDeveloper(page, "app"));
  await expect(offer(page)).toHaveCount(0);
  // It is the answer of the project, and not of the open page.
  await page.evaluate(() => { window.projectToolkit.dismissed = []; });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(offer(page)).toBeVisible();
});

test("the offer follows the selected app in a monorepo", async ({ page }) => {
  await page.evaluate(() => {
    window.emitCatalogUpdate({ detectedShadcn: null });
    const targets = ["other", "web"].map((name) => ({
      id: `apps/${name}:dev`, name, cwdRelative: `apps/${name}`, usesShadcn: name === "web",
      framework: "vite", frameworkLabel: "Vite", packageManager: "npm", scriptName: "dev", scriptCommand: "vite",
      displayCommand: "npm run dev", defaultPort: 5173, revision: "one", trusted: false, dependenciesInstalled: true, portBlocked: false,
    }));
    window.devServerPlan = { targets, recommendedId: targets[0].id, warnings: [], repoPath: "/projects/Loja" };
    window.emitDevServerUpdate({});
  });
  await readSetup(page, () => openDeveloper(page, "app"));
  const choose = async (name) => {
    await button(page, "Escolher servidor local").click();
    await page.getByRole("menuitemradio", { name }).click();
  };
  await expect(offer(page)).toHaveCount(0);
  await choose("web");
  await expect(offer(page)).toBeVisible();
  await review(page, "monorepo-offer");
  await choose("other");
  await expect(offer(page)).toHaveCount(0);
  expect(await toolkitRequests(page)).toEqual([]);
});

test("the team choice is offered even without a root config", async ({ page }) => {
  await page.evaluate(() => {
    window.emitCatalogUpdate({ detectedShadcn: null });
    window.projectToolkit.choices = { shadcn: { "skill:layout": [] } };
  });
  await openDeveloper(page, "app");
  const card = developer(page).getByRole("region", { name: "Plugins escolhidos pela equipe" });
  await expect(card).toContainText("O padrão não tem nenhum desses itens");
  await expect(offer(page)).toHaveCount(0);
  await review(page, "team-offer");
  await button(card, "Agora não").click();
  await expect(card).toHaveCount(0);
});

test("a project without shadcn/ui is only offered the default in Plugins", async ({ page }) => {
  // The one of shadcn/ui is also the profile of a project that nobody configured, such as one in Vue.
  await page.reload();
  await page.evaluate(() => { window.projectDocuments = {}; });
  await button(page, "Abrir projeto").click();
  await setRepository(page, [repositoryItem("mcp:docs")]);
  await readSetup(page, () => openDeveloper(page, "app"));
  // The rest of the notice goes on.
  await expect(button(developer(page), "1 item do repositório não incluído")).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  await openPlugins(page);
  await expect(group(page, "Ainda não conectado")).toBeVisible();
  await expect(button(catalog(page), useDefault)).toBeVisible();
  // `shadcn init` ran outside the app.
  await readSetup(page, () => openDeveloper(page, "app"));
  await expect(offer(page)).toHaveCount(0);
  await page.evaluate(() => window.emitCatalogUpdate({ detectedShadcn: { uiAlias: "@/components/ui", registries: [] } }));
  await expect(offer(page)).toBeVisible();
});

test("a missing Node.js installation names the MCP and offers a retry", async ({ page }) => {
  await follow(page);
  await page.evaluate(() => { window.withoutNpx = true; });
  await openDeveloper(page, "app");
  await connect(developer(page)).click();
  const card = developer(page).getByRole("region", { name: "Instalar Node.js" });
  await expect(card).toContainText("O MCP shadcn precisa do Node.js. Instale em nodejs.org e reconecte o agente.");
  await expect(card).not.toContainText("npx");
  await review(page, "missing-node");
  await page.evaluate(() => { window.withoutNpx = false; });
  await button(card, "Tentar de novo").click();
  await expect.poll(() => connections(page)).toBe(2);
  await expect(card).toHaveCount(0);
});

test("a server that fails to start can be tried again", async ({ page }) => {
  await follow(page);
  await page.evaluate(() => { window.failedServers = ["plugin:shadcn/mcp:shadcn"]; });
  await openDeveloper(page, "app");
  await connect(developer(page)).click();
  const card = failedServer(page);
  await expect(card).toContainText("O MCP do shadcn não iniciou. O agente segue com a skill e a CLI.");
  await review(page, "toolkit-failed");
  // It fails again, and the person can go on trying.
  await button(card, "Tentar de novo").click();
  await expect.poll(() => connections(page)).toBe(2);
  await expect(card).toBeVisible();
  await page.evaluate(() => { window.failedServers = []; });
  await button(card, "Tentar de novo").click();
  await expect(connected(developer(page))).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(await connections(page)).toBe(3);
  expect(await toolkitRequests(page)).toEqual([]);
});

test("the chat says that AGENTS.md is not included", async ({ page }) => {
  // Also in a project that the app created, which is already connected.
  await follow(page);
  await setRepository(page, [repositoryItem("instructions:AGENTS.md")]);
  await openDeveloper(page, "app");
  await expect(offer(page)).toHaveCount(0);
  const line = button(developer(page), "AGENTS.md não incluído");
  await review(page, "toolkit-repository");
  await line.click();
  const found = group(page, "Encontrados no repositório");
  await expect(found).toBeFocused();
  await expect(found).toBeInViewport();
  await toggle(found, "Instruções AGENTS.md").click();
  await button(dialogOf(page, "Incluir Instruções AGENTS.md"), "Incluir").click();
  await expect(toggle(found, "Instruções AGENTS.md")).toBeChecked();
  await readSetup(page, () => openDeveloper(page, "app"));
  await expect(line).toHaveCount(0);

  // What changed since the choice is out of the session too.
  await setRepository(page, [
    repositoryItem("instructions:AGENTS.md", { hash: "another-hash" }), repositoryItem("mcp:docs"),
    repositoryItem("instructions:CLAUDE.md", { blocked: "O arquivo passa de 256 KiB." }),
  ]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(button(developer(page), "3 itens do repositório não incluídos")).toBeVisible();
  await setRepository(page, [repositoryItem("mcp:docs")]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(button(developer(page), "1 item do repositório não incluído")).toBeVisible();
});

test("the chat and Plugins agree about instructions that another file brings", async ({ page }) => {
  // As in a project that the app created.
  await follow(page);
  const agents = (more) => repositoryItem("instructions:AGENTS.md", { within: ["instructions:CLAUDE.md"], ...more });
  await setRepository(page, [repositoryItem("instructions:CLAUDE.md"), agents()]);
  await openDeveloper(page, "app");
  await button(developer(page), "2 itens do repositório não incluídos").click();
  const found = group(page, "Encontrados no repositório");
  const row = found.getByRole("article", { name: "Instruções AGENTS.md" });
  const says = "O conteúdo já está em CLAUDE.md, que foi incluído.";
  await expect(row).not.toContainText(says);
  await toggle(found, "Instruções CLAUDE.md").click();
  await button(dialogOf(page, "Incluir Instruções CLAUDE.md"), "Incluir").click();
  await expect(row).toContainText(says);
  await expect(toggle(found, "Instruções AGENTS.md")).not.toBeChecked();
  await review(page, "plugins-covered");
  await view(page, "O que o agente recebe").click();
  await expect(group(page, "Fica de fora").getByRole("listitem").filter({ hasText: "AGENTS.md" })).toContainText("O conteúdo já vai com CLAUDE.md");
  await view(page, "Instalados").click();
  await readSetup(page, () => openDeveloper(page, "app"));
  await expect(developer(page).getByRole("button", { name: /não incluído/ })).toHaveCount(0);

  // The person had included it before, and the one that brings it is current.
  await page.evaluate(() => { window.projectToolkit.repository["instructions:AGENTS.md"] = "an-older-hash"; });
  await openPlugins(page);
  await expect(row).toContainText(says);
  await expect(row).not.toContainText("o agente não o recebe");
  // Now the two changed.
  await setRepository(page, [repositoryItem("instructions:CLAUDE.md", { hash: "another-hash" }), agents()]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(row).toContainText("o agente não o recebe");
  await expect(row).not.toContainText(says);
  await openDeveloper(page, "app");
  await expect(button(developer(page), "2 itens do repositório não incluídos")).toBeVisible();
});

test("the offer turns on only what it said, and says what changed", async ({ page }) => {
  await addPlugin(page);
  await openDeveloper(page, "app");
  const card = offer(page);
  await expect(card).toContainText("Também entram: Skill deploy, MCP docs.");
  await changeTeam(page, "two", { item: deletes, on: ["skill:deploy", "skill:delete"] });
  await button(card, "Conectar").click();
  await expect(card.getByRole("alert")).toHaveText("O padrão mudou. Confira os itens de novo.");
  await expect(card).toContainText("Também entram: Skill deploy, Skill delete.");
  await expect(button(card, "Conectar")).toBeFocused();
  await twoFrames(page);
  expect(await connections(page)).toBe(0);
  await button(card, "Conectar").click();
  await expect(connected(developer(page))).toBeVisible();
  expect((await toolkitRequests(page)).map(({ seen }) => seen.at(-1))).toEqual([
    expect.objectContaining({ id: "plugin:team/mcp:docs", digest: "abcabcabcabc" }),
    expect.objectContaining({ id: "plugin:team/skill:delete", digest: "two" }),
  ]);
});

test("connecting keeps the conversation, and a connection that fails can be tried again", async ({ page }) => {
  await openDeveloper(page, "app");
  await prompt(page).fill("Ajuste o botão");
  await prompt(page).press("Enter");
  const request = developer(page).getByTitle("Reutilizar pedido").filter({ hasText: "Ajuste o botão" });
  await expect(request).toBeVisible();
  await expect(connected(developer(page))).toBeEnabled();
  await page.evaluate(() => { window.connectFailure = "ACP protocol error: O agente fechou a conexão."; });
  await button(offer(page), "Conectar").click();
  const card = refusedConnection(page);
  await expect(card.getByRole("alert")).toHaveText("O agente fechou a conexão.");
  await expect(offer(page)).toHaveCount(0);
  await expect(button(card, "Tentar de novo")).toBeFocused();
  await expect(request).toBeVisible();
  await review(page, "toolkit-refused");
  await page.evaluate(() => { window.connectFailure = null; });
  await button(card, "Tentar de novo").click();
  await expect(connected(developer(page))).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(request).toBeVisible();
  // The choice was already saved.
  expect(await requested(page)).toEqual(["connect_toolkit"]);
  expect(await connections(page)).toBe(3);
  // The new session has the items.
  await openPlugins(page);
  await view(page, "O que o agente recebe").click();
  await expect(group(page, "Vai para o agente")).toContainText("Skill shadcn");
  await expect(bar(page)).toHaveCount(0);
});

test("the offer knows what was done in Plugins", async ({ page }) => {
  await openDeveloper(page, "app");
  await button(offer(page), "Ver detalhes").click();
  await expect(view(page, "Instalados")).toHaveAttribute("aria-pressed", "true");
  await button(catalog(page), useDefault).click();
  await expect(toggle(catalog(page), "shadcn")).toBeChecked();
  const answer = await holdAnswer(page, "get_agent_setup");
  await openDeveloper(page, "app");
  // Not even before the answer, when a click would connect again.
  await answer.held();
  await twoFrames(page);
  await expect(offer(page)).toHaveCount(0);
  await answer.release();
  await expect(offer(page)).toHaveCount(0);
  expect(await requested(page)).toEqual(["connect_toolkit"]);
});

test("another profile has its own offer, and only the ones of shadcn/ui have it", async ({ page }) => {
  await page.reload();
  await page.evaluate(() => window.pullProfiles((ws) => ws.designSystems.push(
    { ...ws.designSystems[0], id: "outra", name: "Outra marca" },
    { ...ws.designSystems[0], id: "propria", name: "Marca própria", spec: "local-custom" },
  )));
  await button(page, "Abrir projeto").click();
  await follow(page);
  await setRepository(page, [repositoryItem("mcp:docs")]);
  await openDeveloper(page, "app");
  const line = button(developer(page), "1 item do repositório não incluído");
  await expect(line).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  const header = page.getByRole("banner");
  await button(header, "shadcn/ui").click();
  await header.getByRole("button", { name: /^Outra marca/ }).click();
  await expect(offer(page)).toBeVisible();
  await button(header, "Outra marca").click();
  await header.getByRole("button", { name: /^Marca própria/ }).click();
  await expect(offer(page)).toHaveCount(0);
  await expect(line).toBeVisible();
});

test("Devin sandbox from the app keeps the permission selector and offers unavailable after saving", async ({ page }) => {
  await page.reload();
  await page.evaluate(() => { window.openedWorkspace().acpConfig.devinSandboxEnv = true; });
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "app");
  await expect(prompt(page)).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  await configureAgent(page, async (dialog) => {
    const mode = dialog.getByRole("combobox", { name: "Modo de permissão" });
    await expect(mode).toBeDisabled();
    await mode.scrollIntoViewIfNeeded();
    await review(page, "devin-sandbox");
  });
  await expect(developer(page).getByTitle("Configurar agente")).not.toContainText("Manual");
  await expect(offer(page)).toHaveCount(0);
});

test("the notices are only for the agent of Desenvolvedor that receives the items", async ({ page }) => {
  await setRepository(page, [repositoryItem("instructions:AGENTS.md"), repositoryItem("mcp:docs")]);
  const design = chat(page, "Designer");
  const all = (area) => area.getByRole("region", { name: "Este projeto usa shadcn/ui" }).or(area.getByRole("button", { name: /não incluído/ }));
  await openDesigner(page);
  await expect(prompt(page)).toBeVisible();
  await twoFrames(page);
  await expect(all(design)).toHaveCount(0);
  await openDeveloper(page, "app");
  const code = developer(page);
  await expect(all(code)).toHaveCount(2);

  const args = (text) => (dialog) => dialog.getByLabel("Argumentos", { exact: true }).fill(text);
  for (const text of ["acp --sandbox", "acp --cloud"]) {
    await configureAgent(page, args(text));
    await expect(all(code)).toHaveCount(0);
    await configureAgent(page, args("acp"));
    await expect(all(code)).toHaveCount(2);
  }
  const simulator = (dialog) => dialog.getByRole("checkbox", { name: /Usar simulador local/ });
  await configureAgent(page, (dialog) => simulator(dialog).check());
  await expect(all(code)).toHaveCount(0);
  await configureAgent(page, async (dialog) => {
    await simulator(dialog).uncheck();
    await dialog.getByRole("radio", { name: "Personalizado" }).check();
    await dialog.getByLabel("Executável ACP").fill("/opt/bin/wrapper");
  });
  // It only takes servers, so nothing would change with the instructions.
  await expect(button(code, "1 item do repositório não incluído")).toBeVisible();
  const card = offer(page);
  await expect(card).toContainText("Conecte o MCP oficial para o agente consultar componentes e registries.");
  await expect(card).toContainText("Este agente só recebe MCPs. Ficam ligados só para os outros agentes: Skill shadcn.");
  await expect(card).not.toContainText("Também entram");
  await review(page, "toolkit-custom");
});

test("the offer waits for the agent, and for what it asks first", async ({ page }) => {
  await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]);
  await openDeveloper(page, "app");
  await button(offer(page), "Conectar").click();
  // One question at a time.
  await expect(notice(developer(page))).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  await expect(refusedConnection(page)).toHaveCount(0);
  await button(notice(developer(page)), "Conectar mesmo assim").click();
  await expect(connected(developer(page))).toBeVisible();
  await expect(refusedConnection(page)).toHaveCount(0);
  expect(await requested(page)).toEqual(["connect_toolkit"]);

  await page.evaluate(() => { Object.assign(window.projectToolkit, { connected: [] }); window.toolkitRequests = []; });
  const turn = await delay(page, "acp_send_prompt");
  await prompt(page).fill("Ajuste o botão");
  await prompt(page).press("Enter");
  await turn.held();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  for (const name of ["Conectar", "Agora não"]) {
    await expect(button(offer(page), name)).toHaveAttribute("aria-disabled", "true");
    await expect(button(offer(page), name)).toHaveAccessibleDescription("Aguarde o agente terminar.");
    await button(offer(page), name).click({ force: true });
  }
  await turn.release();
  await expect(button(offer(page), "Conectar")).not.toHaveAttribute("aria-disabled", "true");
  expect(await toolkitRequests(page)).toEqual([]);
  expect(await connections(page)).toBe(2);
});

test("a long offer leaves room for the message", async ({ page }) => {
  await addPlugin(page, { items: Array.from({ length: 60 }, (_, index) => ({
    id: `skill:revisao-de-acessibilidade-${index}`, kind: "skill", name: `revisao-de-acessibilidade-${index}`, summary: "", detail: null, warnings: [],
  })), on: Array.from({ length: 60 }, (_, index) => `skill:revisao-de-acessibilidade-${index}`) });
  await setRepository(page, [repositoryItem("instructions:AGENTS.md")]);
  await openDeveloper(page, "app");
  const names = offeredNames(page);
  for (const control of [button(offer(page), "Conectar"), button(offer(page), "Agora não"), prompt(page), button(developer(page), "Enviar pedido")]) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await names.press("End");
  await expect(names.getByText("Skill revisao-de-acessibilidade-59", { exact: true })).toBeInViewport({ ratio: 0.9 });
  await review(page, "toolkit-long");
});

const addProfile = (page) => page.evaluate(() => window.pullProfiles((ws) =>
  ws.designSystems.push({ ...ws.designSystems[0], id: "outra", name: "Outra marca" })));
const install = (page, on) => page.evaluate((status) => window.emitDevServerUpdate({ status }), on ? "installing" : "stopped");
const installing = "Aguarde a instalação das dependências.";
const waiting = (page) => developer(page).getByRole("region", { name: "Conexão em espera" });

/** The person chose, and an installation started before the choice was saved. */
async function connectDuringInstall(page) {
  const saving = await holdAnswer(page, "connect_toolkit");
  await button(offer(page), "Conectar").click();
  await saving.held();
  await install(page, true);
  await saving.release();
  await expect(waiting(page).getByRole("status")).toHaveText(`${installing} A conexão começa em seguida.`);
}

test("the connection that was asked for goes on in another profile", async ({ page }) => {
  await page.reload();
  await addProfile(page);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "app");
  await connectDuringInstall(page);
  const header = page.getByRole("banner");
  await button(header, "shadcn/ui").click();
  await header.getByRole("button", { name: /^Outra marca/ }).click();
  await expect(button(header, "Outra marca")).toBeVisible();
  await expect(waiting(page)).toBeVisible();
  expect(await connections(page)).toBe(0);
  await install(page, false);
  await expect(connected(developer(page))).toBeVisible();
  expect(await connections(page)).toBe(1);
  // What was chosen was for the other one.
  await expect(offer(page)).toBeVisible();
  expect(await requested(page)).toEqual(["connect_toolkit"]);
});

for (const [name, change] of [
  ["agent", (page) => configureAgent(page, (dialog) => dialog.getByLabel("Argumentos", { exact: true }).fill("acp --verbose"))],
  ["project", (page) => page.evaluate(() => window.emitWorkspaceUpdate({ targetRepoPath: "/projects/other" }))],
]) {
  test(`the connection that was asked for does not start in another ${name}`, async ({ page }) => {
    await openDeveloper(page, "app");
    // Changed while the choice was still being saved.
    const saving = await holdAnswer(page, "connect_toolkit");
    await button(offer(page), "Conectar").click();
    await saving.held();
    await change(page);
    await expect(developer(page).getByRole("button", { name: "Conectando…" })).toHaveCount(0);
    await saving.release();
    await twoFrames(page);
    await expect(connect(developer(page))).toBeEnabled();
    expect(await connections(page)).toBe(0);
  });
}

test("a connection in wait does not come back with its project", async ({ page }) => {
  const move = (targetRepoPath) => page.evaluate((path) => window.emitWorkspaceUpdate({ targetRepoPath: path }), targetRepoPath);
  await openDeveloper(page, "app");
  await connectDuringInstall(page);
  await move("/projects/other");
  await expect(waiting(page)).toHaveCount(0);
  await install(page, false);
  await move("/projects/Loja");
  await expect(connect(developer(page))).toBeEnabled();
  await twoFrames(page);
  await expect(connect(developer(page))).toBeEnabled();
  expect(await connections(page)).toBe(0);
});

for (const [area, open] of [["Desenvolvedor", (page) => openDeveloper(page, "app")], ["Designer", openDesigner]]) {
  test(`a connection waits for a request in ${area} that started before it, and says so`, async ({ page }) => {
    await openDeveloper(page, "app");
    const saving = await holdAnswer(page, "connect_toolkit");
    await button(offer(page), "Conectar").click();
    await saving.held();
    await open(page);
    const turn = await delay(page, "acp_send_prompt");
    await prompt(page).fill("Ajuste o botão");
    await prompt(page).press("Enter");
    await turn.held();
    await openDeveloper(page, "app");
    await saving.release();
    const card = waiting(page);
    await expect(card.getByRole("status")).toHaveText("Aguarde o agente terminar. A conexão começa em seguida.");
    await expect(button(card, "Conectar")).toHaveAttribute("aria-disabled", "true");
    await expect(card).not.toContainText("Conectando");
    await review(page, "toolkit-waiting");
    expect(await connections(page)).toBe(1);
    await turn.release();
    await expect.poll(() => connections(page)).toBe(2);
    await expect(connected(developer(page))).toBeEnabled();
    await expect(card).toHaveCount(0);
  });
}

test("the offer waits for an installation", async ({ page }) => {
  await openDeveloper(page, "app");
  await install(page, true);
  for (const name of ["Conectar", "Agora não"]) {
    await expect(button(offer(page), name)).toHaveAttribute("aria-disabled", "true");
    await expect(button(offer(page), name)).toHaveAccessibleDescription(installing);
    await button(offer(page), name).click({ force: true });
  }
  await install(page, false);
  await button(offer(page), "Conectar").click();
  await expect(connected(developer(page))).toBeVisible();
  expect(await requested(page)).toEqual(["connect_toolkit"]);
});

for (const [name, card, prepare, answer] of [
  ["Codex", "Entrar no Codex", async (page) => {
    await page.evaluate(() => { window.codexAccount = false; });
    await configureAgent(page, async (dialog) => {
      await dialog.getByRole("radio", { name: /Codex/ }).check();
      });
  }, async (page, question) => {
    // Between the login and the connection there is nothing to ask, and nothing failed.
    const connecting = await holdAnswer(page, "acp_connect");
    await button(question, "Entrar").click();
    await page.evaluate(() => window.finishSignIn());
    await connecting.held();
    return connecting.release;
  }],
  ["Devin", "Este repositório configura o Devin", (page) => configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]),
    async (_, question) => button(question, "Agora não").click()],
]) {
  test(`the question of ${name} is the only one, and it is not a failure`, async ({ page }) => {
    await setRepository(page, [repositoryItem("instructions:AGENTS.md")]);
    await prepare(page);
    await openDeveloper(page, "app");
    const line = button(developer(page), "AGENTS.md não incluído");
    await expect(line).toBeVisible();
    await button(offer(page), "Conectar").click();
    const question = developer(page).getByRole("region", { name: card });
    await expect(question).toBeVisible();
    await expect(line).toHaveCount(0);
    const finish = await answer(page, question);
    await expect(question).toHaveCount(0);
    await expect(line).toBeVisible();
    await expect(refusedConnection(page)).toHaveCount(0);
    await finish?.();
  });
}

test("a failure is over when the agent connects in another way", async ({ page }) => {
  await openDeveloper(page, "app");
  await page.evaluate(() => { window.connectFailure = "ACP protocol error: O agente fechou a conexão."; });
  await button(offer(page), "Conectar").click();
  await expect(refusedConnection(page)).toBeVisible();
  await page.evaluate(() => { window.connectFailure = null; });
  await connect(developer(page)).click();
  await expect(connected(developer(page))).toBeVisible();
  await expect(refusedConnection(page)).toHaveCount(0);
});

test("leaving the chat does not end the choice, and nothing old comes back with it", async ({ page }) => {
  await setRepository(page, [repositoryItem("instructions:AGENTS.md")]);
  await openDeveloper(page, "app");
  await expect(button(developer(page), "AGENTS.md não incluído")).toBeVisible();
  const saving = await holdAnswer(page, "connect_toolkit");
  await button(offer(page), "Conectar").click();
  await saving.held();
  await openDeveloper(page, "components");
  await saving.release();
  await expect(online(page)).toBeAttached();
  expect(await connections(page)).toBe(1);
  await setRepository(page, []);
  const answer = await holdAnswer(page, "get_agent_setup");
  await openDeveloper(page, "app");
  await answer.held();
  await twoFrames(page);
  await expect(button(developer(page), "AGENTS.md não incluído")).toHaveCount(0);
  await answer.release();
  await expect(offer(page)).toHaveCount(0);
});

test("a refusal is not there after leaving the chat", async ({ page }) => {
  await addPlugin(page);
  await openDeveloper(page, "app");
  await expect(offeredNames(page)).toContainText("MCP docs");
  await changeTeam(page, "two");
  await button(offer(page), "Conectar").click();
  await expect(offer(page).getByRole("alert")).toBeVisible();
  await openDeveloper(page, "components");
  await openDeveloper(page, "app");
  await expect(offer(page)).toBeVisible();
  await expect(offer(page).getByRole("alert")).toHaveCount(0);
});

test("with a session open, the notice says what reconnecting does", async ({ page }) => {
  await openDeveloper(page, "app");
  await expect(offer(page)).toBeVisible();
  await expect(offer(page)).not.toContainText(reconnectNote);
  await connect(developer(page)).click();
  await expect(connected(developer(page))).toBeEnabled();
  await expect(offer(page)).toContainText(reconnectNote);
  await expect(button(offer(page), "Conectar")).toHaveAccessibleDescription(reconnectNote);
  await review(page, "toolkit-reconnect");
  await page.evaluate(() => { window.failedServers = ["plugin:shadcn/mcp:shadcn"]; });
  await button(offer(page), "Conectar").click();
  await expect(button(failedServer(page), "Tentar de novo")).toHaveAccessibleDescription(reconnectNote);
});

test("the names in the offer can be reached with the keyboard, however few", async ({ page }) => {
  await addPlugin(page);
  await openDeveloper(page, "app");
  await expect(offeredNames(page)).toContainText("Também entram: Skill deploy, MCP docs.");
  await button(offer(page), "Conectar").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(offeredNames(page)).toBeFocused();
});

test("the focus stays in the chat when its message is not on the screen", async ({ page }) => {
  await openDeveloper(page, "app");
  await button(developer(page), "Sessão ACP").click();
  await expect(prompt(page)).toHaveCount(0);
  await button(offer(page), "Agora não").click();
  await expect(offer(page)).toHaveCount(0);
  await expect(button(developer(page), "Sessão ACP")).toBeFocused();
  await expect(developer(page).getByRole("heading", { name: "Sessão ACP" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(prompt(page)).toBeFocused();
});

for (const [area, open] of [["Desenvolvedor", (page) => openDeveloper(page, "app")], ["Designer", openDesigner]]) {
  test(`the keyboard scrolls the conversation of ${area} after a click on it`, async ({ page }) => {
    await open(page);
    await page.evaluate(() => { window.mockAgentReply = Array.from({ length: 80 }, (_, index) => `Parágrafo ${index}.`).join("\n\n"); });
    await prompt(page).fill("Explique o projeto");
    await prompt(page).press("Enter");
    const message = chat(page, area).getByText("Parágrafo 40.", { exact: true });
    await expect(connected(chat(page, area))).toBeEnabled();
    await message.click();
    const top = () => message.evaluate((element) => element.closest(".agent-stream").scrollTop);
    const before = await top();
    await page.keyboard.press("PageDown");
    await expect.poll(top).toBeGreaterThan(before + 100);
  });
}

test("a failure gives way to the offer of another profile", async ({ page }) => {
  await page.reload();
  await addProfile(page);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "app");
  await page.evaluate(() => { window.connectFailure = "ACP protocol error: O agente fechou a conexão."; });
  await button(offer(page), "Conectar").click();
  await expect(refusedConnection(page)).toBeVisible();
  const header = page.getByRole("banner");
  await button(header, "shadcn/ui").click();
  await header.getByRole("button", { name: /^Outra marca/ }).click();
  await expect(offer(page)).toBeVisible();
  await expect(refusedConnection(page)).toHaveCount(0);
  await expect(button(offer(page), "Agora não")).toBeEnabled();
  // The other one still has to connect.
  await button(header, "Outra marca").click();
  await header.getByRole("button", { name: /^shadcn\/ui/ }).click();
  await expect(refusedConnection(page)).toBeVisible();
});

for (const [name, meanwhile] of [
  ["another page", async (page) => {
    await view(page, "Explorar").click();
    return () => view(page, "Instalados").click();
  }],
  ["another section", async (page) => {
    const sections = page.getByRole("group", { name: "Seções de Componentes" });
    await button(sections, "No projeto").click();
    return () => button(sections, "Plugins").click();
  }],
  ["a failure", async (page) => {
    await page.evaluate(() => { window.failSetup = true; });
    return async () => {
      await expect(catalog(page).getByRole("alert")).toContainText("Não foi possível ler os plugins deste projeto.");
      await button(catalog(page), "Tentar novamente").click();
    };
  }],
]) {
  test(`the way to the repository ends with ${name}`, async ({ page }) => {
    await setRepository(page, [repositoryItem("instructions:AGENTS.md")]);
    await openDeveloper(page, "app");
    const line = button(developer(page), "AGENTS.md não incluído");
    await expect(line).toBeVisible();
    // The answers of the setup wait, and the first one can fail.
    await page.evaluate(() => {
      const tauri = window.__TAURI_INTERNALS__;
      const invoke = tauri.invoke;
      const released = new Promise((resolve) => { window.releaseSetup = resolve; });
      tauri.invoke = async (command, ...args) => {
        if (command !== "get_agent_setup") return invoke(command, ...args);
        await released;
        if (window.failSetup) {
          window.failSetup = false;
          throw "Invalid input: Falha ao ler.";
        }
        return invoke(command, ...args);
      };
    });
    await line.click();
    await expect(view(page, "Instalados")).toHaveAttribute("aria-pressed", "true");
    const back = await meanwhile(page);
    await page.evaluate(() => window.releaseSetup());
    await twoFrames(page);
    await back();
    await expect(group(page, "Encontrados no repositório")).toBeVisible();
    // Nor with what is read later.
    await setRepository(page, [repositoryItem("mcp:docs")]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(group(page, "Encontrados no repositório")).toContainText("docs");
    await twoFrames(page);
    await expect(group(page, "Encontrados no repositório")).not.toBeFocused();
  });
}

const settings = (page) => page.getByRole("dialog", { name: "Configurações", exact: true });
const settingsButton = (page) => button(page, "Configurações do Harness ACP e Workspace");
const settingsSection = (page, name) => button(settings(page).getByRole("group", { name: "Seções de Configurações" }), name);
const defaultSelect = (page) => settings(page).getByRole("combobox", { name: "Design System", exact: true });
const inDefault = (page, name) => settings(page).getByRole("article", { name, exact: true });
const closeSettings = (page) => button(settings(page), "Fechar configurações").click();
const saveSettings = (page) => button(settings(page), "Salvar configuração");
const defaultView = (page, name) => button(settings(page).getByRole("group", { name: "Visões do padrão" }), name);
const reach = "Isso vale para todos os projetos deste computador que seguem o padrão.";
const waitsForAgent = "Aguarde o agente terminar para mudar os itens.";

async function openDefaults(page, opener = settingsButton(page)) {
  await opener.click();
  await settingsSection(page, "Design Systems").click();
  await expect(toggle(settings(page), "Braid")).toBeVisible();
}

/** Turns one item of the plugin of the app on or off, in the default. */
async function turnInDefault(page, name, on) {
  const item = toggle(inDefault(page, "shadcn"), name);
  if (!await item.isVisible()) await button(inDefault(page, "shadcn"), "Itens de shadcn").click();
  await item.click();
  await expect(item).toBeChecked({ checked: on });
}

const discard = (page) => page.getByRole("dialog", { name: "Descartar as alterações do agente?", exact: true });
const agentArgs = (page) => settings(page).getByLabel("Argumentos", { exact: true });
const leaving = {
  "a click outside": (page) => page.mouse.click(4, 4),
  "Escape": (page) => page.keyboard.press("Escape"),
  "the close button": closeSettings,
};

/** As in WKWebView without `closedby`, where the app itself closes on a click outside. */
const withoutClosedBy = (page) => page.addInitScript(() => {
  delete HTMLDialogElement.prototype.closedBy;
  const set = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (name !== "closedby") set.call(this, name, value);
  };
});

for (const [name, leave, prepare] of [
  ...Object.entries(leaving),
  ["a click outside in an engine without closedby", leaving["a click outside"], withoutClosedBy],
]) {
  test(`${name} asks before losing what was typed about the agent`, async ({ page }) => {
    if (prepare) {
      await prepare(page);
      await page.reload();
      await button(page, "Abrir projeto").click();
    }
    await settingsButton(page).click();
    const before = await agentArgs(page).inputValue();
    // With nothing typed there is nothing to ask.
    await leave(page);
    await expect(settings(page)).toBeHidden();
    await expect(discard(page)).toHaveCount(0);

    await settingsButton(page).click();
    await agentArgs(page).fill("acp --rascunho");
    await leave(page);
    await expect(discard(page)).toBeVisible();
    await button(discard(page), "Cancelar").click();
    await expect(discard(page)).toHaveCount(0);
    await expect(agentArgs(page)).toHaveValue("acp --rascunho");

    await leave(page);
    await button(discard(page), "Descartar").click();
    await expect(settings(page)).toBeHidden();
    await expect(discard(page)).toHaveCount(0);
    await settingsButton(page).click();
    await expect(agentArgs(page)).toHaveValue(before);
  });
}

test("the draft of the agent is asked about from the other section too, and not after Cancelar or saving", async ({ page }) => {
  await settingsButton(page).click();
  await agentArgs(page).fill("acp --rascunho");
  await settingsSection(page, "Design Systems").click();
  await closeSettings(page);
  await button(discard(page), "Cancelar").click();
  await expect(settings(page)).toBeVisible();
  await settingsSection(page, "Agente").click();
  await button(settings(page), "Cancelar").click();
  await expect(settings(page)).toBeHidden();

  await settingsButton(page).click();
  await agentArgs(page).fill("acp --salvo");
  await saveSettings(page).click();
  await expect(settings(page)).toBeHidden();
  await expect(discard(page)).toHaveCount(0);
});

test("the default is edited in Settings without a project", async ({ page }) => {
  await page.reload();
  await addPlugin(page, { on: [] });
  await openDefaults(page, button(page, "Configurações"));
  const dialog = settings(page);
  await expect(dialog).toContainText("Vale para os projetos deste computador que seguem o padrão.");
  await expect(defaultSelect(page).locator("option:checked")).toHaveText("shadcn/ui");
  await expect(saveSettings(page)).toBeHidden();
  // These belong to a project.
  for (const text of ["Encontrados no repositório", "O que o agente recebe", "Não enviado", "Voltar ao padrão"]) {
    await expect(dialog).not.toContainText(text);
  }
  await turnInDefault(page, "MCP shadcn", false);
  await toggle(dialog, "Braid").click();
  await expect(toggle(dialog, "Braid")).not.toBeChecked();

  // What can run is reviewed here too.
  await button(inDefault(page, "team"), "Itens de team").click();
  await toggle(inDefault(page, "team"), "Hook Stop").click();
  await expect(dialogOf(page, "Revisar Hook Stop")).toContainText("./check.sh --all");
  await expect(dialogOf(page, "Revisar Hook Stop")).toContainText(reach);
  await button(dialogOf(page, "Revisar Hook Stop"), "Aprovar e ligar").click();
  await expect(toggle(inDefault(page, "team"), "Hook Stop")).toBeChecked();

  await defaultView(page, "Explorar").click();
  await button(dialog, "Instalar Skill outra-skill").click();
  await expect(dialogOf(page, "Instalar Skill outra-skill")).toContainText(reach);
  await button(dialogOf(page, "Instalar Skill outra-skill"), "Instalar").click();
  await expect(inDefault(page, "Skill outra-skill")).toContainText("No padrão");
  await expect(dialog).not.toContainText("No projeto");
  await defaultView(page, "Instalados").click();
  await button(inDefault(page, "team"), "Remover team").click();
  await button(dialogOf(page, "Remover Plugin team?"), "Remover").click();
  await expect(inDefault(page, "team")).toHaveCount(0);

  const requests = await toolkitRequests(page);
  expect(requests.map(({ command }) => command))
    .toEqual(["set_package_items", "set_braid_mcp", "set_package_items", "approve_marketplace_item", "remove_package"]);
  for (const request of requests) expect(request.scope).toEqual({ kind: "default", key: "shadcn" });
  await closeSettings(page);
  await expect(dialog).toBeHidden();

  await button(page, "Abrir projeto").click();
  await openPlugins(page);
  await expect(group(page, "Ainda não conectado").getByRole("listitem"))
    .toHaveText(["Skill shadcn, do plugin shadcn", "Skill outra-skill"]);
  await expect(toggle(catalog(page), "Braid")).not.toBeChecked();
});

test("a project that follows the default offers to reconnect after a change", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  await button(bar(page), "Conectar agente").click();
  await expect(online(page)).toBeAttached();
  await expect(bar(page)).toHaveCount(0);
  const see = button(catalog(page), "Ver padrão");
  await see.click();
  await expect(settingsSection(page, "Design Systems")).toHaveAttribute("aria-pressed", "true");
  await turnInDefault(page, "MCP shadcn", false);
  await page.keyboard.press("Escape");
  await expect(settings(page)).toBeHidden();
  await expect(see).toBeFocused();
  await expect(bar(page)).toContainText("1 mudança ainda não chegou ao agente");
  await expect(catalog(page)).toContainText("Segue o padrão do shadcn/ui");
  await expect(pack(page, "shadcn")).toContainText("1 de 2 itens ativos");
  await expect(group(page, "O padrão do shadcn/ui mudou")).toHaveCount(0);
  await button(bar(page), "Reconectar").click();
  await expect(bar(page)).toHaveCount(0);
  expect(await connections(page)).toBe(2);
});

/** The project has changes of its own, and then the default gets a plugin. */
async function customizeAndChange(page) {
  await actor(page).connect();
  await actor(page).turn([MCP], false);
  await addPlugin(page);
}

test("a customized project can keep its changes and is asked again later", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  await button(pack(page, "shadcn"), "Itens de shadcn").click();
  await toggle(pack(page, "shadcn"), "MCP shadcn").click();
  await expect(catalog(page)).toContainText("Personalizado neste projeto");
  await button(catalog(page), "Ver padrão").click();
  await turnInDefault(page, "Skill shadcn", false);
  await closeSettings(page);
  const update = group(page, "O padrão do shadcn/ui mudou");
  await expect(update.getByRole("listitem")).toHaveText([
    "Skill shadcn, do plugin shadcn: passa a ficar desligado", "MCP shadcn, do plugin shadcn: passa a ficar ligado",
  ]);
  await expect(update).toContainText(".braid/design-systems.json");
  await review(page, "plugins-default-update");
  await button(update, "Manter as minhas mudanças").focus();
  await page.keyboard.press("Enter");
  await expect(update).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  await expect(catalog(page)).toContainText("Personalizado neste projeto");
  await expect(toggle(pack(page, "shadcn"), "Skill shadcn")).toBeChecked();
  await expect(toggle(pack(page, "shadcn"), "MCP shadcn")).not.toBeChecked();

  // Another change asks again. Nothing of the project would change now, and the text says so.
  await button(catalog(page), "Ver padrão").click();
  await turnInDefault(page, "Skill shadcn", true);
  await turnInDefault(page, "MCP shadcn", false);
  await closeSettings(page);
  await expect(update).toContainText("Nenhum item muda agora.");
  await expect(update.getByRole("listitem")).toHaveCount(0);

  // The default changes while the person reads: the answer was not about that.
  const hook = (id, detail) => ({ id, kind: "hook", name: "Stop", summary: "", detail, warnings: [] });
  await addPlugin(page, { items: [hook("hook:Stop:1", "Comando: ./a.sh"), hook("hook:Stop:2", "Comando: ./b.sh")], on: ["hook:Stop:1", "hook:Stop:2"] });
  await button(update, "Atualizar").click();
  await expect(update.getByRole("alert")).toHaveText("O padrão mudou. Confira os itens de novo.");
  await expect(update.getByRole("listitem")).toHaveText(Array(2).fill("Hook Stop, do plugin team: passa a ficar ligado"));
  await button(update, "Atualizar").click();
  await expect(update).toHaveCount(0);
  await expect(catalog(page)).toContainText("Segue o padrão do shadcn/ui");
  await expect(toggle(catalog(page), "team")).toBeChecked();
});

test("a draft of the agent settings survives a visit to Design Systems", async ({ page }) => {
  await settingsButton(page).click();
  const args = settings(page).getByLabel("Argumentos", { exact: true });
  await args.fill("acp --sandbox");
  const position = await args.evaluate((field) => {
    field.scrollIntoView({ block: "start" });
    return field.getBoundingClientRect().top;
  });
  await settingsSection(page, "Design Systems").click();
  await expect(args).toBeHidden();
  await turnInDefault(page, "MCP shadcn", false);
  await settingsSection(page, "Agente").click();
  await expect(args).toHaveValue("acp --sandbox");
  expect(await args.evaluate((field) => field.getBoundingClientRect().top)).toBeCloseTo(position, 0);
  await saveSettings(page).click();
  await expect(settings(page)).toBeHidden();
  expect(await page.evaluate(() => window.savedConfigs.at(-1).args)).toEqual(["acp", "--sandbox"]);

  // Giving up a draft leaves it behind, in any section.
  await settingsButton(page).click();
  await expect(settingsSection(page, "Agente")).toHaveAttribute("aria-pressed", "true");
  await args.fill("acp --cloud");
  await settingsSection(page, "Design Systems").click();
  await closeSettings(page);
  await button(discard(page), "Descartar").click();
  await settingsButton(page).click();
  await expect(args).toHaveValue("acp --sandbox");
});

test("the sections of Settings stay in place when another one opens", async ({ page }) => {
  await settingsButton(page).click();
  const boxes = () => Promise.all([settings(page), settingsSection(page, "Design Systems")].map((it) => it.boundingBox()));
  const before = await boxes();
  await settingsSection(page, "Design Systems").click();
  await expect(toggle(settings(page), "Braid")).toBeVisible();
  expect(await boxes()).toEqual(before);
});

test("the sections of Settings work with the keyboard, and a review closes before them", async ({ page }) => {
  await addPlugin(page);
  await settingsButton(page).click();
  await settingsSection(page, "Agente").focus();
  await page.keyboard.press("Tab");
  await expect(settingsSection(page, "Design Systems")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(settingsSection(page, "Design Systems")).toBeFocused();
  await expect(settingsSection(page, "Agente")).toHaveAttribute("aria-pressed", "false");
  await expect(toggle(settings(page), "Braid")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(defaultSelect(page)).toBeFocused();
  const hook = toggle(inDefault(page, "team"), "Hook Stop");
  await button(inDefault(page, "team"), "Itens de team").click();
  await hook.focus();
  await page.keyboard.press("Space");
  const dialog = dialogOf(page, "Revisar Hook Stop");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(hook).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(settings(page)).toBeHidden();
  await expect(settingsButton(page)).toBeFocused();
});

test("a click outside a review does not close Settings, also without closedby", async ({ page }) => {
  await page.addInitScript(() => { delete HTMLDialogElement.prototype.closedBy; });
  await page.reload();
  await button(page, "Abrir projeto").click();
  await addPlugin(page);
  await openDefaults(page);
  await button(inDefault(page, "team"), "Itens de team").click();
  await toggle(inDefault(page, "team"), "Hook Stop").click();
  const dialog = dialogOf(page, "Revisar Hook Stop");
  await expect(dialog).toBeVisible();
  // With `closedby` the browser itself knows which one is on top, so this is only about the events.
  await dialog.evaluate((element) => {
    for (const type of ["pointerdown", "pointerup"]) element.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 2, clientY: 2 }));
  });
  await expect(settings(page)).toBeVisible();
  await expect(dialog).toBeVisible();
  await button(dialog, "Cancelar").click();
  await settings(page).evaluate((element) => {
    for (const type of ["pointerdown", "pointerup"]) element.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 2, clientY: 2 }));
  });
  await expect(settings(page)).toBeHidden();
});

const bringBuiltin = (page) => page.evaluate(() => {
  const pkg = window.appDefaults.shadcn.packages["plugin:shadcn"];
  // The same version, with other content.
  pkg.digest = "ba9876543210";
  pkg.items.push({ ...pkg.items[0], id: "skill:blocks", name: "blocks" });
  pkg.on.push("skill:blocks");
});
const builtinNotice = "O plugin shadcn mudou neste Braid";

test("the plugin of a new version of the app waits in Settings, and its new items start off", async ({ page }) => {
  await bringBuiltin(page);
  await openDefaults(page);
  const update = settings(page).getByRole("region", { name: builtinNotice });
  await expect(update).toContainText("itens novos entram desligados, para você ligar");
  await expect(update).not.toContainText("4.24.1");
  await page.evaluate(() => { window.toolkitFailure = "Invalid input: Aguarde a execução atual."; });
  await button(update, "Atualizar o padrão").click();
  await expect(update.getByRole("alert")).toHaveText("Aguarde a execução atual.");
  await page.evaluate(() => { window.toolkitFailure = null; });
  await button(update, "Atualizar o padrão").click();
  await expect(update).toHaveCount(0);
  await button(inDefault(page, "shadcn"), "Itens de shadcn").click();
  await expect(toggle(inDefault(page, "shadcn"), "Skill shadcn")).toBeChecked();
  await expect(toggle(inDefault(page, "shadcn"), "Skill blocks")).not.toBeChecked();
});

test("the plugin of a new version of the app reaches a customized project only by going back", async ({ page }) => {
  const act = actor(page);
  await act.connect();
  await bringBuiltin(page);
  await openPlugins(page);
  const update = group(page, builtinNotice);
  await expect(update).toContainText("todos os projetos deste computador que seguem o padrão do shadcn/ui");
  await expect(update).not.toContainText("escolhas próprias");
  await button(pack(page, "shadcn"), "Itens de shadcn").click();
  await toggle(pack(page, "shadcn"), "MCP shadcn").click();
  await expect(update).toContainText("só recebe o plugin novo se voltar ao padrão");
  const changed = group(page, "O padrão do shadcn/ui mudou");
  await expect(changed).toHaveCount(0);
  await button(update, "Atualizar o padrão").click();
  await expect(update).toHaveCount(0);
  await expect(toggle(pack(page, "shadcn"), "Skill blocks")).toHaveCount(0);
  await expect(changed.getByRole("listitem")).toHaveText([
    "Plugin shadcn: passa a ter o conteúdo do padrão", "MCP shadcn, do plugin shadcn: passa a ficar ligado",
  ]);
  await button(changed, "Atualizar").click();
  await expect(toggle(pack(page, "shadcn"), "Skill blocks")).not.toBeChecked();
  await expect(toggle(pack(page, "shadcn"), "MCP shadcn")).toBeChecked();
});

test("defaults with the same name are told apart, and each change goes to the chosen one", async ({ page }) => {
  await page.evaluate(() => window.pullProfiles((ws) => ws.designSystems.push(
    ...["marca", "outra"].map((id) => ({ ...ws.designSystems[0], id, name: "shadcn/ui", spec: "local-custom" })))));
  await openDefaults(page);
  await expect(defaultSelect(page).getByRole("option"))
    .toHaveText(["shadcn/ui · do Braid", "shadcn/ui · perfil marca", "shadcn/ui · perfil outra"]);
  await defaultSelect(page).selectOption("shadcn/ui · perfil outra");
  await expect(inDefault(page, "shadcn")).toHaveCount(0);
  // Nothing else can be chosen until the change has its answer.
  const saving = await holdAnswer(page, "set_braid_mcp");
  await toggle(settings(page), "Braid").click();
  await saving.held();
  await expect(defaultSelect(page)).toBeDisabled();
  await saving.release();
  await expect(toggle(settings(page), "Braid")).not.toBeChecked();
  await defaultSelect(page).selectOption("shadcn/ui · do Braid");
  await expect(toggle(settings(page), "Braid")).toBeChecked();
  expect((await toolkitRequests(page)).map(({ scope }) => scope)).toEqual([{ kind: "default", key: "outra" }]);
});

test("the default of the active Design System opens from Plugins", async ({ page }) => {
  await page.reload();
  await page.evaluate(() => window.pullProfiles((ws) => ws.designSystems.push(
    { ...ws.designSystems[0], id: "marca", name: "Marca", spec: "local-custom" })));
  await button(page, "Abrir projeto").click();
  const header = page.getByRole("banner");
  await button(header, "shadcn/ui").click();
  await header.getByRole("button", { name: /^Marca/ }).click();
  await openPlugins(page);
  // Also before the project is connected.
  await button(catalog(page), "Ver padrão").click();
  await expect(defaultSelect(page).locator("option:checked")).toHaveText("Marca");
  await closeSettings(page);
  // The other ways in start at the one of the project too, whatever was open in the last visit.
  await openDefaults(page);
  await expect(defaultSelect(page).locator("option:checked")).toHaveText("Marca");
  await defaultSelect(page).selectOption("shadcn/ui");
  await closeSettings(page);
  await openDefaults(page);
  await expect(defaultSelect(page).locator("option:checked")).toHaveText("Marca");
});

test("a default waits for the agent, and a refusal is said beside the item", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  await button(catalog(page), "Ver padrão").click();
  await page.evaluate(() => { window.toolkitFailure = "ACP protocol error: Aguarde a execução atual."; });
  await toggle(inDefault(page, "shadcn"), "shadcn").click();
  await expect(inDefault(page, "shadcn").getByRole("alert")).toHaveText("Aguarde a execução atual.");
  await expect(toggle(inDefault(page, "shadcn"), "shadcn")).toBeChecked();
  await page.evaluate(() => { window.toolkitFailure = null; });
  await closeSettings(page);

  await openDeveloper(page, "app");
  const turn = await delay(page, "acp_send_prompt");
  await prompt(page).fill("Ajuste o botão");
  await prompt(page).press("Enter");
  await turn.held();
  await openPlugins(page);
  await button(catalog(page), "Ver padrão").click();
  await expect(settings(page)).toContainText(waitsForAgent);
  await expect(toggle(inDefault(page, "shadcn"), "shadcn")).toHaveAttribute("aria-disabled", "true");
  await turn.release();
  await expect(settings(page)).not.toContainText(waitsForAgent);
  await toggle(inDefault(page, "shadcn"), "shadcn").click();
  await expect(toggle(inDefault(page, "shadcn"), "shadcn")).not.toBeChecked();
});

test("a change of a default that ends later is seen wherever the person went", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  await button(catalog(page), "Ver padrão").click();
  const item = toggle(inDefault(page, "shadcn"), "shadcn");
  const first = await delay(page, "set_package_items");
  await item.click();
  await first.held();
  await settingsSection(page, "Agente").click();
  await settingsSection(page, "Design Systems").click();
  await expect(item).toBeChecked();
  await expect(item).toHaveAttribute("aria-busy", "true");
  await first.release();
  await expect(item).not.toBeChecked();

  // Closed and opened again before the answer.
  const second = await delay(page, "set_package_items");
  await item.click();
  await second.held();
  await closeSettings(page);
  await button(catalog(page), "Ver padrão").click();
  await expect(item).not.toBeChecked();
  await second.release();
  await expect(item).toBeChecked();

  const third = await delay(page, "set_package_items");
  await item.click();
  await third.held();
  await closeSettings(page);
  await expect(toggle(catalog(page), "shadcn")).toBeChecked();
  await third.release();
  await expect(toggle(catalog(page), "shadcn")).not.toBeChecked();

  // Nobody is there to read the refusal of the page.
  await button(catalog(page), "Ver padrão").click();
  const fourth = await delay(page, "set_package_items");
  await item.click();
  await fourth.held();
  await closeSettings(page);
  await expect(page.locator("[aria-label='Visões do padrão']")).toHaveCount(0);
  await page.evaluate(() => { window.toolkitFailure = "Invalid input: Aguarde a execução atual."; });
  await fourth.release();
  await expect(page.getByText("O padrão do Design System não mudou. Aguarde a execução atual.", { exact: true })).toBeVisible();
  await expect(toggle(catalog(page), "shadcn")).not.toBeChecked();
});

test("a damaged default without a project only describes editing the default", async ({ page }) => {
  await page.reload();
  await page.evaluate(() => {
    window.leaveRepository();
    window.toolkitDefaults.shadcn.damaged = true;
  });
  await openDefaults(page, button(page, "Configurações"));
  const note = settings(page).getByRole("note");
  await expect(note).toContainText("recomeça com tudo desligado");
  await expect(note).not.toContainText("projeto");
  await review(page, "plugins-damaged-default");
});

test("a damaged default is said in Settings and starts again with a change", async ({ page }) => {
  await page.evaluate(() => { window.toolkitDefaults.shadcn.damaged = true; });
  await openDefaults(page);
  await expect(settings(page).getByRole("note")).toHaveText("O arquivo com o padrão do shadcn/ui está danificado, e nada aparece como aprovado. "
    + "Ao mudar algo ou conectar um projeto, o Braid guarda esse arquivo com outro nome e recomeça com tudo desligado.");
  const item = toggle(inDefault(page, "shadcn"), "shadcn");
  await expect(item).not.toBeChecked();
  await item.click();
  await expect(item).toBeChecked();
  await expect(settings(page).getByRole("note")).toHaveCount(0);
});

test("the plugin of the app whose files are gone comes back from its default", async ({ page }) => {
  await page.evaluate(() => { window.toolkitDefaults.shadcn.packages["plugin:shadcn"].known = false; });
  await openDefaults(page);
  const shadcn = inDefault(page, "shadcn");
  await expect(shadcn).toContainText("não estão mais neste computador");
  await expect(shadcn.getByRole("button", { name: /^Remover/ })).toHaveCount(0);
  await shadcn.getByRole("button", { name: /^Usar o plugin deste Braid/ }).click();
  await expect(toggle(shadcn, "shadcn")).toBeChecked();
});

test("a list of defaults that fails can be read again", async ({ page }) => {
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.listFailure = "Falha simulada.";
    tauri.invoke = async (name, ...args) => {
      if (name === "list_toolkit_defaults" && window.listFailure) throw window.listFailure;
      return invoke(name, ...args);
    };
  });
  await settingsButton(page).click();
  await settingsSection(page, "Design Systems").click();
  await expect(settings(page).getByRole("alert")).toContainText("Falha simulada.");
  await page.evaluate(() => { window.listFailure = null; });
  await button(settings(page), "Tentar novamente").click();
  await expect(toggle(inDefault(page, "shadcn"), "shadcn")).toBeChecked();
});

test("the chat knows what changed in a default", async ({ page }) => {
  await openDeveloper(page, "app");
  await expect(offer(page)).toContainText("Conecte a skill e o MCP oficiais");
  await openDefaults(page);
  await turnInDefault(page, "MCP shadcn", false);
  await closeSettings(page);
  await expect(offer(page)).toContainText("Conecte a skill oficial");
});

test("a project that was not connected starts with the Braid of the default, also in the requests", async ({ page }) => {
  await button(page, "Criar tela em branco").click();
  for (const request of await colorRequests(page)) expect(request).toContain("get_implementation_context");
  await openDefaults(page);
  await toggle(settings(page), "Braid").click();
  await expect(toggle(settings(page), "Braid")).not.toBeChecked();
  await closeSettings(page);
  for (const request of await colorRequests(page)) expect(request).not.toContain("get_implementation_context");
});

for (const [name, act] of [
  ["Atualizar", (page) => button(group(page, "O padrão do shadcn/ui mudou"), "Atualizar").click()],
  ["Manter as minhas mudanças", (page) => button(group(page, "O padrão do shadcn/ui mudou"), "Manter as minhas mudanças").click()],
  ["Voltar ao padrão", async (page) => {
    await button(catalog(page), "Voltar ao padrão").click();
    await button(dialogOf(page, "Voltar ao padrão do shadcn/ui?"), "Voltar ao padrão").click();
  }],
]) {
  test(`${name} does not reach the project that is opening`, async ({ page }) => {
    await customizeAndChange(page);
    await openPlugins(page);
    await expect(group(page, "O padrão do shadcn/ui mudou")).toBeVisible();
    await page.evaluate(() => { window.dialogPath = "/outro-projeto"; });
    const opening = await holdAnswer(page, "set_target_repository");
    await page.getByTitle(/^Trocar repositório de código/).click();
    await opening.held();
    // The other one has the same profile and changes of its own, and the page can have read them already.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await twoFrames(page);
    const theirs = await page.evaluate(() => window.projectToolkit);
    await act(page);
    await expect(page.getByRole("alert")).toHaveText("O projeto ou o Design System mudou. Confira os itens e tente novamente.");
    expect(await page.evaluate(() => window.projectToolkit)).toEqual(theirs);
    if (name === "Voltar ao padrão") await page.keyboard.press("Escape");
    await opening.release();
    await expect(page.getByTitle("Trocar repositório de código · /outro-projeto")).toBeVisible();
    await openPlugins(page);
    await act(page);
    await expect(group(page, "O padrão do shadcn/ui mudou")).toHaveCount(0);
  });
}

test("the notice of a changed default says what happens to each item before the answer", async ({ page }) => {
  const act = actor(page);
  await act.connect();
  await act.turn([MCP], false);
  const { market } = await caller(page)("get_agent_setup", { scope });
  await act.install(market.items.find((item) => item.id === "outra-skill"));
  await addPlugin(page, { on: ["hook:Stop:1"] });
  // The default cannot be read at first.
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.readFailure = "Falha simulada.";
    tauri.invoke = async (name, args) => {
      if (name === "get_agent_setup" && args.scope.kind === "default" && window.readFailure) throw window.readFailure;
      return invoke(name, args);
    };
  });
  await openPlugins(page);
  const update = group(page, "O padrão do shadcn/ui mudou");
  await expect(update.getByRole("alert")).toContainText("Falha simulada.");
  await expect(button(update, "Atualizar")).toHaveAttribute("aria-disabled", "true");
  await expect(button(update, "Manter as minhas mudanças")).not.toHaveAttribute("aria-disabled", "true");
  await page.evaluate(() => { window.readFailure = null; });
  await button(update, "Tentar novamente").click();
  await expect(update.getByRole("listitem")).toHaveText([
    "Skill outra-skill: sai do projeto",
    "MCP shadcn, do plugin shadcn: passa a ficar ligado",
    "Hook Stop, do plugin team: passa a ficar ligado",
  ]);
  await expect(update).not.toContainText("você perde");
  await button(update, "Atualizar").click();
  await expect(update).toHaveCount(0);
  await expect(pack(page, "Skill outra-skill")).toHaveCount(0);
  await button(pack(page, "team"), "Itens de team").click();
  await expect(toggle(pack(page, "team"), "Hook Stop")).toBeChecked();
});

for (const connected of [false, true]) {
  test(`a choice of the team that nobody accepted here still gets the new plugin, ${connected ? "after a pull" : "in a clone"}`, async ({ page }) => {
    if (connected) await follow(page);
    await page.evaluate(() => { window.projectToolkit.choices = { shadcn: { "plugin:shadcn": ["mcp:shadcn"] } }; });
    await bringBuiltin(page);
    await openPlugins(page);
    const update = group(page, builtinNotice);
    await expect(update).toContainText("seguem o padrão do shadcn/ui");
    await expect(update).not.toContainText("voltar ao padrão");
    await button(update, "Atualizar o padrão").click();
    await expect(update).toHaveCount(0);
    // Connecting approves what the default has now, without going back to it.
    expect(await actor(page).connect()).toMatchObject({ customized: true, packages: [{ key: SHADCN, digest: "ba9876543210", known: true }] });
  });
}

test("the sections of Settings wait while the agent settings are saved", async ({ page }) => {
  await settingsButton(page).click();
  const saving = await holdAnswer(page, "update_acp_config");
  await saveSettings(page).click();
  await saving.held();
  await expect(settingsSection(page, "Design Systems")).toBeDisabled();
  await saving.release();
  await expect(settings(page)).toBeHidden();
  await settingsButton(page).click();
  await expect(settingsSection(page, "Design Systems")).toBeEnabled();
});

for (const [engine, prepare] of [["", null], [" in an engine without closedby", withoutClosedBy]]) {
  test(`nothing can be typed or abandoned while the agent settings are saved${engine}`, async ({ page }) => {
    if (prepare) {
      await prepare(page);
      await page.reload();
      await button(page, "Abrir projeto").click();
    }
    await settingsButton(page).click();
    await agentArgs(page).fill("acp --salvo");
    const saving = await holdAnswer(page, "update_acp_config");
    await saveSettings(page).click();
    await saving.held();
    const fields = settings(page).locator("form").locator("input, select, button");
    await expect(fields.and(page.getByLabel("Modelo solicitado"))).toHaveCount(1);
    await expect(fields.and(page.locator(":enabled"))).toHaveCount(0);
    await expect(button(settings(page), "Fechar configurações")).toBeDisabled();
    await expect(button(settings(page), "Cancelar")).toBeDisabled();
    // Chromium closes at the third Escape in a row, whatever `cancel` answers. Only `closedby` stops it, and the other engine has no such limit.
    const escapes = Array(prepare ? 1 : 3).fill(leaving.Escape);
    for (const leave of [leaving["a click outside"], ...escapes]) {
      await leave(page);
      await twoFrames(page);
      await expect(settings(page)).toBeVisible();
      await expect(discard(page)).toHaveCount(0);
    }
    await saving.release();
    await expect(settings(page)).toBeHidden();
    await settingsButton(page).click();
    await expect(agentArgs(page)).toHaveValue("acp --salvo");
    await expect(agentArgs(page)).toBeEnabled();
    await leaving.Escape(page);
    await expect(settings(page)).toBeHidden();
  });
}

test("a failure to save the agent settings keeps the draft and the place, and can be tried again", async ({ page }) => {
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.saveFailure = "Falha simulada.";
    tauri.invoke = async (name, ...args) => {
      if (name === "update_acp_config" && window.saveFailure) throw window.saveFailure;
      return invoke(name, ...args);
    };
  });
  await settingsButton(page).click();
  await agentArgs(page).fill("acp --rascunho");
  const saving = await holdAnswer(page, "update_acp_config");
  await agentArgs(page).press("Enter");
  await saving.held();
  await expect(agentArgs(page)).toBeDisabled();
  await saving.release();
  await expect(settings(page).getByRole("alert")).toHaveText("Falha simulada.");
  await expect(agentArgs(page)).toHaveValue("acp --rascunho");
  await expect(agentArgs(page)).toBeFocused();
  // Still a draft, so leaving asks.
  await leaving.Escape(page);
  await button(discard(page), "Cancelar").click();
  await page.evaluate(() => { window.saveFailure = null; });
  await saveSettings(page).click();
  await expect(settings(page)).toBeHidden();
  await settingsButton(page).click();
  await expect(agentArgs(page)).toHaveValue("acp --rascunho");
});

test("a draft of the agent settings survives a workspace that brings the same settings", async ({ page }) => {
  const update = (env, more = {}) => page.evaluate(([env, more]) => {
    const { acpConfig } = window.openedWorkspace();
    window.emitWorkspaceUpdate({ acpConfig: { ...acpConfig, env, ...more } });
  }, [env, more]);
  await update({ ONE: "1", TWO: "2" });
  await settingsButton(page).click();
  const args = settings(page).getByLabel("Argumentos", { exact: true });
  await args.fill("acp --sandbox");
  // The backend does not keep the order of the variables.
  await update({ TWO: "2", ONE: "1" });
  await twoFrames(page);
  await expect(args).toHaveValue("acp --sandbox");
  await update({ TWO: "2", ONE: "1" }, { args: ["acp", "--cloud"] });
  await expect(args).toHaveValue("acp --cloud");
});

test("the end of Plugins says that the project is not connected yet", async ({ page }) => {
  await openPlugins(page);
  const footer = catalog(page).locator("footer");
  await expect(footer).toContainText("Ainda não conectado");
  await expect(footer).not.toContainText("Os plugins vêm");
});

test("a refusal arriving as Settings closes is still reported", async ({ page }) => {
  await follow(page);
  await openDefaults(page);
  await page.evaluate(() => { window.toolkitFailure = "Invalid input: Aguarde a execução atual."; });
  const change = await delay(page, "set_package_items");
  await toggle(inDefault(page, "shadcn"), "shadcn").click();
  await change.held();
  // The native dialog has closed, but its close event has not reached React yet.
  await settings(page).evaluate((dialog) => {
    dialog.close();
    window.proceed();
  });
  await change.answered();
  await expect(page.getByText("O padrão do Design System não mudou. Aguarde a execução atual.", { exact: true })).toBeVisible();
});

test("a refusal that arrives in Agente is said when Settings closes, unless the person saw it", async ({ page }) => {
  await follow(page);
  const told = page.getByText("O padrão do Design System não mudou. Aguarde a execução atual.", { exact: true });
  for (const goesBack of [true, false]) {
    await openDefaults(page);
    await page.evaluate(() => { window.toolkitFailure = "Invalid input: Aguarde a execução atual."; });
    const answer = await holdAnswer(page, "set_package_items");
    await toggle(inDefault(page, "shadcn"), "shadcn").click();
    await answer.held();
    await settingsSection(page, "Agente").click();
    await answer.release();
    if (goesBack) {
      await settingsSection(page, "Design Systems").click();
      await expect(inDefault(page, "shadcn").getByRole("alert")).toHaveText("Aguarde a execução atual.");
    }
    await closeSettings(page);
    await expect(page.locator("[aria-label='Visões do padrão']")).toHaveCount(0);
    await twoFrames(page);
    await expect(told).toHaveCount(goesBack ? 0 : 1);
  }
});

const inExplorer = (page, name) => catalog(page).getByRole("region", { name: "Explorar", exact: true }).getByRole("article", { name, exact: true });
const installFlow = (page) => button(catalog(page), "Instalar Plugin flow-tools");
const reviewOf = (page, name) => dialogOf(page, `Revisar Plugin ${name}`);
const hooksOf = (dialog) => dialog.getByRole("region", { name: /^Hooks/ });
const inReview = (dialog, name) => dialog.getByRole("listitem").filter({ has: dialog.page().getByRole("switch", { name, exact: true }) });

/** Approved in the project before the screen opens. */
async function approveFlow(page, on) {
  const call = caller(page);
  const { token, on: all } = await call("review_package", { scope, ...ofPlugin });
  await call("approve_package", { scope, token, on: on ?? all });
  await page.evaluate(() => { window.toolkitRequests = []; });
}

test("nothing is installed without the review", async ({ page }) => {
  await follow(page);
  await offerPlugin(page);
  await openPlugins(page);
  await view(page, "Explorar").click();
  await expect(inExplorer(page, "Plugin flow-tools")).toContainText("Plugin · team/market");
  const dialog = reviewOf(page, "flow");
  const install = button(dialog, "Instalar");
  // The download can be abandoned, and its answer does not come back.
  const download = await delay(page, "review_package");
  await installFlow(page).click();
  await download.held();
  await expect(dialog.getByRole("status")).toContainText("Baixando e conferindo o plugin");
  await expect(install).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(installFlow(page)).toBeFocused();
  await download.release();
  await download.answered();
  await expect(dialog).toHaveCount(0);
  expect(await toolkitRequests(page)).toEqual([]);

  await installFlow(page).click();
  await expect(install).toBeVisible();
  // The name in the source is another one, and nobody knows who made the commit.
  await expect(dialog).toContainText("Na fonte, este plugin se chama flow-tools.");
  await expect(dialog).toContainText("github.com/team/market · commit aaaaaaa");
  await expect(dialog).toContainText("O Braid não sabe quem fez este commit.");
  await button(dialog, "Cancelar").click();
  expect(await toolkitRequests(page)).toEqual([]);
  expect(await caller(page)("get_agent_setup", { scope })).toMatchObject({ customized: false });

  await installFlow(page).click();
  await toggle(dialog, "Comando ship").click();
  // A refusal keeps the choices, and offers another review in case this one is over.
  await page.evaluate(() => { window.toolkitFailure = "Invalid input: Esta revisão não vale mais. Revise de novo."; });
  await install.click();
  await expect(dialog.getByRole("alert")).toHaveText("Esta revisão não vale mais. Revise de novo.");
  await expect(toggle(dialog, "Comando ship")).not.toBeChecked();
  await page.evaluate(() => { window.toolkitFailure = null; });
  await button(dialog, "Revisar de novo").click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(toggle(dialog, "Comando ship")).toBeChecked();
  await toggle(dialog, "Comando ship").click();
  await install.click();
  await expect(dialog).toHaveCount(0);
  // One of its servers still needs a key, and that is where the person goes.
  await expect(view(page, "Instalados")).toHaveAttribute("aria-pressed", "true");
  await expect(pack(page, "flow").getByLabel("FLOW_KEY de MCP cloud", { exact: true })).toBeFocused();
  await expect(pack(page, "flow")).toContainText("4 de 5 itens ativos");
  await view(page, "Explorar").click();
  await expect(inExplorer(page, "Plugin flow-tools")).toContainText("No projeto");
  await expect(installFlow(page)).toHaveCount(0);
  expect((await toolkitRequests(page)).at(-1)).toMatchObject({
    command: "approve_package", scope, on: ["skill:deploy", "mcp:flow", "mcp:cloud", "hook:Stop:1"],
  });
});

test("the review shows commands, hooks and what each agent receives", async ({ page }) => {
  await follow(page);
  await addPlugin(page);
  await offerPlugin(page, {
    summary: "Organiza as entregas.", repository: "team/flow", leftOut: ["plugins/other"],
    unsupported: ["LSP", "MCP serena: o pacote não diz a versão exata"], depends: [{ id: "hook:Stop:1", with: "skill:deploy" }],
    items: [
      { id: "skill:deploy", kind: "skill", name: "deploy", summary: "Publica o app.", warnings: ["Libera o comando Bash(git push)."] },
      { id: "command:ship", kind: "command", name: "ship" },
      { id: "mcp:docs", kind: "mcp", name: "docs", detail: "npx --yes @team/flow@1.0.0\nDefine as variáveis MODE, TOKEN." },
      { id: "mcp:cloud", kind: "mcp", name: "cloud", remote: true, detail: "https://flow.example/mcp\nParte do endereço não aparece aqui, porque pode ter uma chave.\nEnvia o cabeçalho X-Team." },
      { id: "mcp:local", kind: "mcp", name: "local", detail: "npx --yes @team/local@1.0.0" },
      { id: "mcp:keyed", kind: "mcp", name: "keyed", detail: "npx --yes @team/keyed@1.0.0\nPede a variável FLOW_KEY.", needs: "FLOW_KEY" },
      { id: "mcp:bun", kind: "mcp", name: "bun", detail: "bunx @team/bun@1.0.0\nPede a variável FLOW_KEY.", needs: "FLOW_KEY" },
      { id: "hook:Stop:1", kind: "hook", name: "Stop", summary: "Tipo: command", detail: "Comando: ./check.sh --all", warnings: ["Pode baixar código que muda sem uma nova revisão (curl)."] },
    ],
  });
  await openPlugins(page);
  await view(page, "Explorar").click();
  await installFlow(page).click();
  const dialog = reviewOf(page, "flow");
  await expect(dialog).toContainText("Descrição: Organiza as entregas.");
  await expect(dialog).toContainText("github.com/team/flow");
  await expect(dialog).toContainText("Lista de plugins: team/market");
  const hooks = hooksOf(dialog);
  await expect(hooks).toContainText("Os hooks rodam sem passar pela aprovação do agente.");
  await expect(hooks).toContainText("Roda quando o agente termina uma resposta.");
  await expect(hooks.getByText("Comando: ./check.sh --all", { exact: true })).toBeVisible();
  await expect(hooks).toContainText("Pode baixar código que muda sem uma nova revisão (curl).");
  await expect(toggle(hooks, "Hook Stop")).toBeChecked();
  // What runs in this computer comes before the rest, with the limits of the review said once.
  const headings = await dialog.getByRole("heading", { level: 3 }).allTextContents();
  expect(headings.map((text) => text.replace(/ ·.*/, ""))).toEqual([
    "Hooks", "MCPs neste computador", "MCPs em outro servidor", "Skills", "Comandos", "O que cada agente recebe", "O que fica de fora",
  ]);
  await expect(dialog.getByText(/O Braid não confere o que estes programas e scripts baixam ou executam/)).toHaveCount(1);
  const docs = inReview(dialog, "MCP docs");
  await expect(docs).toContainText("npx --yes @team/flow@1.0.0");
  await expect(docs).toContainText("Define as variáveis MODE, TOKEN.");
  await expect(docs).toContainText("Já existe um MCP com este nome ligado, em team. Ligar este desliga o outro.");
  await expect(toggle(dialog, "MCP docs")).not.toBeChecked();
  await expect(docs).not.toContainText("Este servidor não tem versão.");
  await expect(inReview(dialog, "MCP cloud")).toContainText("Este servidor não tem versão. O conteúdo pode mudar sem aviso.");
  await expect(inReview(dialog, "MCP cloud")).toContainText("Parte do endereço não aparece aqui");
  await expect(inReview(dialog, "MCP cloud")).toContainText("Envia o cabeçalho X-Team.");
  await expect(inReview(dialog, "MCP keyed")).toContainText("Precisa de chave. Depois de instalar, você a informa em Instalados. Sem ela, o agente não recebe este MCP.");
  await expect(toggle(dialog, "MCP keyed")).toBeChecked();
  await expect(inReview(dialog, "MCP bun")).toContainText("Precisa de chave. O bunx pode seguir arquivos do projeto aberto");
  await expect(toggle(dialog, "MCP bun")).not.toBeChecked();

  // Turning all of them on leaves out what has a consequence of its own: another server turned off, or no way to
  // give the key.
  await button(dialog, "Desligar todos: MCPs neste computador").click();
  await expect(toggle(dialog, "MCP local")).not.toBeChecked();
  await button(dialog, "Ligar todos: MCPs neste computador").click();
  await expect(toggle(dialog, "MCP local")).toBeChecked();
  await expect(toggle(dialog, "MCP docs")).not.toBeChecked();
  await expect(toggle(dialog, "MCP keyed")).toBeChecked();
  await expect(toggle(dialog, "MCP bun")).not.toBeChecked();
  await toggle(dialog, "MCP local").click();

  // What each agent receives follows the switches.
  const agent = (name) => dialog.getByRole("region", { name: "O que cada agente recebe" }).getByRole("listitem").filter({ hasText: name });
  await expect(agent("Claude Code")).toContainText("1 hook, 1 MCP, 1 skill e 1 comando");
  await expect(agent("Codex")).toContainText("1 MCP e 1 skill. Não recebe 1 hook e 1 comando.");
  await toggle(dialog, "Hook Stop").click();
  await expect(agent("Claude Code")).toContainText("1 MCP, 1 skill e 1 comando");
  await expect(agent("Codex")).toContainText("Não recebe 1 comando.");
  // The one that is still without its key does not reach any of them.
  await expect(agent("Personalizado")).toContainText("1 MCP.");
  await expect(dialog).toContainText("Um MCP que precisa de chave só vai para o agente depois que você a informar.");
  await toggle(dialog, "MCP keyed").click();
  await expect(agent("Personalizado")).toContainText("1 MCP.");
  await expect(dialog).not.toContainText("só vai para o agente depois");
  await toggle(dialog, "Hook Stop").click();
  await expect(inReview(dialog, "Hook Stop")).not.toContainText("está desligado");
  await toggle(dialog, "Skill deploy").click();
  await expect(inReview(dialog, "Hook Stop")).toContainText("Usa arquivos de Skill deploy, que está desligado. Pode não funcionar.");

  // Without a switch, and with the reason.
  const out = dialog.getByRole("region", { name: "O que fica de fora" });
  await expect(out).toContainText("MCP serena: o pacote não diz a versão exata");
  await expect(out).toContainText("plugins/other");
  await expect(out.getByRole("switch")).toHaveCount(0);
  await toggle(dialog, "MCP docs").click();
  await button(dialog, "Instalar").click();
  await expect(dialog).toHaveCount(0);
  await view(page, "Instalados").click();
  await button(pack(page, "team"), "Itens de team").click();
  await expect(toggle(pack(page, "team"), "MCP docs")).not.toBeChecked();
});

test("an incompatible plugin says why", async ({ page }) => {
  await follow(page);
  await offerPlugin(page, { items: [], unsupported: ["MCP serena: o pacote não diz a versão exata"] });
  await page.evaluate(() => {
    const plugin = (name, more) => ({ name, source: "team/market", version: null, summary: "", docs: "https://github.com/team/market", blocked: null, ...more });
    window.marketplaceListings.push(plugin("a-first", { blocked: "Distribuído pelo npm" }), plugin("large"));
    window.marketplace.plugins = window.marketplaceListings;
  });
  await openPlugins(page);
  await view(page, "Explorar").click();
  const explorer = catalog(page).getByRole("region", { name: "Explorar", exact: true });
  await expect(explorer.getByRole("article").last()).toHaveAccessibleName("Plugin a-first");
  const row = inExplorer(page, "Plugin a-first");
  await expect(row).toContainText("Não compatível com o Braid: Distribuído pelo npm.");
  await expect(row.getByRole("button", { name: /Instalar/ })).toHaveCount(0);
  // Only the download tells that there is nothing to use.
  await installFlow(page).click();
  const dialog = reviewOf(page, "flow");
  await expect(dialog).toContainText("Este plugin não tem nada que o Braid possa usar.");
  await expect(dialog).toContainText("MCP serena: o pacote não diz a versão exata");
  await expect(button(dialog, "Instalar")).toHaveCount(0);
  await button(dialog, "Fechar").click();
  // The same package will still be too large on the next attempt.
  await page.evaluate(() => { window.unansweredSources["team/market"] = "O pacote passa do limite de 300 arquivos ou 4 MiB."; });
  await installFlow(page).click();
  const refused = reviewOf(page, "flow-tools");
  await expect(refused.getByRole("alert")).toHaveText("O pacote passa do limite de 300 arquivos ou 4 MiB.");
  await expect(button(refused, "Instalar")).toHaveCount(0);
  await expect(button(refused, "Tentar de novo")).toHaveCount(0);
  await review(page, "plugins-too-large");
  await button(refused, "Fechar").click();
  await page.evaluate(() => {
    window.unansweredSources["team/market"] = { message: "Não foi possível acessar o GitHub. Confira a conexão e tente de novo.", retry: true };
  });
  await installFlow(page).click();
  await expect(refused.getByRole("alert")).toContainText("Confira a conexão");
  await review(page, "plugins-retry");
  await page.evaluate(() => { window.unansweredSources = {}; });
  await button(refused, "Tentar de novo").click();
  await expect(dialog).toContainText("Este plugin não tem nada que o Braid possa usar.");
  await button(dialog, "Fechar").click();
  // It has a server, and none that runs.
  await offerPlugin(page, { items: [{ id: "skill:deploy", kind: "skill", name: "deploy" }], unsupported: ["MCP serena: o pacote não diz a versão exata"] });
  await installFlow(page).click();
  await expect(dialog).toContainText("Nenhum hook ou MCP deste plugin vai rodar neste computador.");
  await expect(dialog).toContainText("MCP serena: o pacote não diz a versão exata");
  await expect(dialog).not.toContainText("não traz");
  expect(await toolkitRequests(page)).toEqual([]);
});

test("edited commands are compared beside their switches", async ({ page }) => {
  await follow(page);
  const items = (version) => [
    { id: `hook:Stop:${version}`, kind: "hook", name: "Stop", detail: `Comando: ./scripts/check-project-before-finishing-${version}.sh` },
    { id: "mcp:flow", kind: "mcp", name: "flow", detail: `Programa: flow-${version}.` },
  ];
  await offerPlugin(page, { items: items("one") });
  await approveFlow(page);
  await offerPlugin(page, { version: "2.0.0", commit: "b".repeat(40), digest: "222222222222", items: items("two") });
  await openPlugins(page);
  await button(pack(page, "flow"), "Revisar atualização de flow").click();
  const dialog = reviewOf(page, "flow");
  for (const [index, name] of ["Hook Stop", "MCP flow"].entries()) {
    const comparison = inReview(dialog, name).getByRole("group", { name: `Comparação de ${name}` });
    await expect(comparison.getByRole("term")).toHaveText(["Antes", "Agora"]);
    await expect(comparison.getByRole("definition")).toHaveText([items("one")[index].detail, items("two")[index].detail]);
    await comparison.scrollIntoViewIfNeeded();
    expect(await comparison.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await inReview(dialog, "Hook Stop").scrollIntoViewIfNeeded();
  await review(page, "command-comparison");
  await button(dialog, "Cancelar").click();
});

test("a new version goes back to the review with the changed hooks", async ({ page }) => {
  await follow(page);
  await offerPlugin(page);
  await approveFlow(page);
  const next = {
    version: "1.10.0", commit: "b".repeat(40), digest: "222222222222", repository: "other/flow",
    files: { "scripts/flow.sh": "2", "README.md": "2", "bin/run": "1" },
    items: [
      { id: "skill:deploy", kind: "skill", name: "deploy" },
      { id: "skill:new", kind: "skill", name: "new" },
      { id: "mcp:flow", kind: "mcp", name: "flow", detail: "npx --yes @team/flow@1.0.0", uses: ["scripts/flow.sh"] },
      { id: "hook:Start:1", kind: "hook", name: "Start", detail: "Comando: ./start.sh" },
      { id: "hook:Stop:2", kind: "hook", name: "Stop", detail: "Comando: ./check.sh --all" },
    ],
  };
  await offerPlugin(page, next);
  await openPlugins(page);
  const flow = pack(page, "flow");
  await expect(flow).toContainText("Há uma atualização: versão 1.10.0.");
  // Beside **No projeto**, the version is the one of the project.
  await page.evaluate(() => { for (const list of [window.marketplaceListings, window.marketplace.plugins]) list[0].version = "1.10.0"; });
  await view(page, "Explorar").click();
  await expect(inExplorer(page, "Plugin flow-tools")).toContainText("No projeto");
  await expect(inExplorer(page, "Plugin flow-tools")).toContainText("team/market · versão 1.0.0");
  await view(page, "Instalados").click();
  await button(flow, "Revisar atualização de flow").click();
  const dialog = reviewOf(page, "flow");
  const changed = dialog.getByRole("region", { name: "O que muda" });
  await expect(changed).toContainText("O plugin vinha de team/market e agora vem de other/flow.");
  await expect(changed.getByRole("list", { name: "Itens" }).getByRole("listitem"))
    .toHaveText(["Novo Hook Start", "Editado Hook Stop", "Editado MCP flow", "Saiu MCP cloud", "Novo Skill new", "Saiu Comando ship"]);
  await expect(changed).toContainText("3 outros arquivos mudaram");
  await expect(changed.getByRole("list", { name: "Arquivos" }).getByRole("listitem"))
    .toHaveText(["Editado README.md", "Novo bin/run", "Saiu commands/ship.md"]);
  await expect(inReview(dialog, "Hook Stop")).toContainText("Editado");
  await expect(inReview(dialog, "Hook Stop")).toContainText("./check.sh --all");
  await expect(dialog).not.toContainText("Nada mudou");
  await button(dialog, "Atualizar").click();
  await expect(dialog).toHaveCount(0);
  await expect(flow).toContainText("versão 1.10.0");
  await expect(button(flow, "Revisar atualização de flow")).toHaveCount(0);

  // Without the approved files there is nothing to compare with, and the review does not say that nothing changed.
  await page.evaluate(() => { window.projectToolkit.packages.shadcn["plugin:flow"].known = false; window.dispatchEvent(new Event("focus")); });
  await button(flow, "Revisar flow de novo").click();
  await expect(changed).toContainText("Não dá para comparar");
  await expect(dialog.getByRole("group", { name: /^Comparação de/ })).toHaveCount(0);
  await expect(dialog).not.toContainText("Nada mudou");
  await expect(button(dialog, "Atualizar")).toBeVisible();
  await button(dialog, "Cancelar").click();

  // The person has the same content already.
  await page.evaluate(() => {
    window.projectToolkit.packages.shadcn["plugin:flow"].known = true;
    window.projectToolkit.packages.shadcn["plugin:flow"].digest = "444444444444";
    window.dispatchEvent(new Event("focus"));
  });
  await button(flow, "Revisar atualização de flow").click();
  await expect(changed).toContainText("Nada mudou no conteúdo do plugin.");
});

test("author text never becomes markup", async ({ page }) => {
  const attack = "<img src=x onerror=\"window.attacked = true\"> <b>Aprovado</b> [Instalar](javascript:window.attacked=true) https://evil.example";
  const long = "sem-espaco".repeat(60);
  await follow(page);
  await offerPlugin(page, {
    summary: attack, unsupported: [attack], leftOut: [long], version: long.slice(0, 200),
    items: [
      { id: "skill:deploy", kind: "skill", name: "deploy", summary: attack + long, warnings: [attack] },
      { id: "hook:Stop:1", kind: "hook", name: "Stop", summary: `Filtro: ${attack}`, detail: `Comando: ${attack} ${long}`, warnings: [attack] },
      { id: "mcp:flow", kind: "mcp", name: "flow", detail: `${attack}${long}` },
    ],
  });
  await page.evaluate((summary) => {
    for (const list of [window.marketplaceListings, window.marketplace.plugins]) Object.assign(list[0], { summary, version: summary });
  }, attack + long);
  await openPlugins(page);
  await view(page, "Explorar").click();
  const row = inExplorer(page, "Plugin flow-tools");
  await expect(row).toContainText(attack);
  const isPlain = async (place) => {
    await expect(place.locator("img, b, a, iframe, script")).toHaveCount(0);
    expect(await place.evaluate((node) => [node, ...node.querySelectorAll("*")]
      .filter((it) => it.className !== "sr-only" && it.scrollWidth > it.clientWidth + 1 && getComputedStyle(it).display !== "inline").map((it) => it.className))).toEqual([]);
    expect(await page.evaluate(() => window.attacked)).toBeUndefined();
  };
  await isPlain(row);
  await installFlow(page).click();
  const dialog = reviewOf(page, "flow");
  await expect(hooksOf(dialog)).toContainText(`Comando: ${attack} ${long}`);
  await expect(dialog).toContainText(`Descrição: ${attack}`);
  await isPlain(dialog);
  await button(dialog, "Instalar").click();
  await view(page, "Instalados").click();
  await button(pack(page, "flow"), "Itens de flow").click();
  await isPlain(pack(page, "flow"));
});

test("a plugin of a default is reviewed in Settings, with its reach", async ({ page }) => {
  await page.reload();
  await offerPlugin(page);
  await openDefaults(page, button(page, "Configurações"));
  await defaultView(page, "Explorar").click();
  const dialog = reviewOf(page, "flow");
  await button(settings(page), "Instalar Plugin flow-tools").click();
  await expect(dialog).toContainText(reach);
  await expect(dialog).not.toContainText("Vale só para este projeto");
  await button(dialog, "Instalar").click();
  await expect(dialog).toHaveCount(0);
  await expect(inDefault(page, "flow").getByLabel("FLOW_KEY de MCP cloud", { exact: true })).toBeFocused();
  await defaultView(page, "Explorar").click();
  await expect(inDefault(page, "Plugin flow-tools")).toContainText("No padrão");
  expect(await toolkitRequests(page)).toMatchObject([{ command: "approve_package", scope: { kind: "default", key: "shadcn" } }]);

  // An update that has nothing to use leaves the approved version.
  await offerPlugin(page, { items: [], digest: "222222222222", commit: "b".repeat(40), unsupported: ["LSP"] });
  await defaultView(page, "Instalados").click();
  await button(page, "Fechar configurações").click();
  await openDefaults(page, button(page, "Configurações"));
  const flow = inDefault(page, "flow");
  await expect(flow).toContainText("Há uma atualização: commit bbbbbbb.");
  await button(flow, "Revisar atualização de flow").click();
  await expect(dialog).toContainText("Este plugin não tem nada que o Braid possa usar. A versão que você aprovou continua em uso.");
  await expect(button(dialog, "Atualizar")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button(flow, "Revisar atualização de flow")).toBeFocused();
});

test("an update is looked for once, and what could not be checked says why", async ({ page }) => {
  await follow(page);
  await offerPlugin(page);
  await approveFlow(page);
  const checks = () => page.evaluate(() => window.updateChecks ?? 0);
  const check = await delay(page, "check_package_updates");
  await openPlugins(page);
  const flow = pack(page, "flow");
  await check.held();
  // The answer does not hold the screen.
  await expect(flow).toContainText("Conferindo se há uma versão nova…");
  await toggle(pack(page, "shadcn"), "shadcn").click();
  await expect(toggle(pack(page, "shadcn"), "shadcn")).not.toBeChecked();
  await check.release();
  await expect(flow).not.toContainText("versão nova");
  await expect(flow).not.toContainText("atualizado");
  for (const name of ["Explorar", "Instalados", "O que o agente recebe", "Instalados"]) await view(page, name).click();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  // It is open, because a server waits for its key.
  await toggle(flow, "Skill deploy").click();
  await expect(toggle(flow, "Skill deploy")).not.toBeChecked();
  expect(await checks()).toBe(1);

  // Another visit asks again.
  await page.evaluate(() => { window.updateChecksError = "Sem conexão com o GitHub."; });
  await button(page.getByRole("group", { name: "Seções de Componentes" }), "No projeto").click();
  await button(page.getByRole("group", { name: "Seções de Componentes" }), "Plugins").click();
  await expect(flow).toContainText("Não foi possível conferir se há uma versão nova. Sem conexão com o GitHub.");
  expect(await checks()).toBe(2);
  await page.evaluate(() => {
    window.updateChecksError = null;
    window.marketplace.sources.find((it) => it.id === "team/market").enabled = false;
  });
  await button(flow, "Conferir flow de novo").click();
  await expect(flow).toContainText("A fonte deste plugin está desligada ou foi removida.");
  expect(await checks()).toBe(3);

  // Without the files and without the source there is no review to offer.
  await page.evaluate(() => {
    window.projectToolkit.packages.shadcn["plugin:flow"].known = false;
    window.dispatchEvent(new Event("focus"));
  });
  await expect(flow).toContainText("Para revisar de novo, ative a fonte dele em Explorar.");
  await expect(button(flow, "Revisar flow de novo")).toHaveCount(0);
});

const team = { id: "team/tools", name: "Equipe", enabled: true, custom: true };
/** The sources of each read of **Explorar**. */
const reads = (page) => page.evaluate(() => window.marketplaceRefreshes ?? []);

test("a visit to Explorar reuses the last read for an hour, in Plugins and in Settings", async ({ page }) => {
  await page.clock.install();
  await page.evaluate((team) => {
    window.marketplace.sources = [{ id: "team/market", name: "Mercado", enabled: true, custom: true }, { ...team, enabled: false }];
    window.marketplaceListings = [
      { source: "team/market", id: "first", docs: "https://example.org/docs", version: "a".repeat(40), summary: "" },
      { source: "team/tools", id: "second", docs: "https://example.org/docs", version: "a".repeat(40), summary: "" },
    ];
    window.unavailableSources = [{ source: "team/market", reason: "O GitHub recusou a consulta." }];
  }, team);
  await openPlugins(page);
  const region = page.getByRole("region", { name: "Explorar", exact: true });
  const failed = region.getByRole("list", { name: "Fontes com problema" }).getByRole("listitem");
  const status = region.getByRole("status");
  // The first read is of Settings, and Plugins has what it found.
  await openDefaults(page);
  const loading = await holdAnswer(page, "refresh_marketplace");
  await defaultView(page, "Explorar").click();
  await loading.held();
  // Who leaves does not lose the read, and who comes back waits for the same one.
  await defaultView(page, "Instalados").click();
  await defaultView(page, "Explorar").click();
  await expect(status).toHaveText("Consultando GitHub e npm…");
  await loading.release();
  await expect(failed).toHaveText(["Mercado: O GitHub recusou a consulta."]);
  expect(await reads(page)).toEqual([["team/market"]]);
  await closeSettings(page);
  for (let visit = 0; visit < 4; visit++) {
    await view(page, "Explorar").click();
    await expect(pack(page, "Skill first")).toBeVisible();
    // The reason stays while the read is reused.
    await expect(failed).toHaveText(["Mercado: O GitHub recusou a consulta."]);
    await view(page, "Instalados").click();
  }
  expect(await reads(page)).toEqual([["team/market"]]);

  // Only the source that was turned on is read, and turning it off reads nothing.
  await view(page, "Explorar").click();
  await region.getByText(/^Gerenciar fontes/).click();
  await region.getByLabel("Equipe").check();
  await expect(pack(page, "Skill second")).toBeVisible();
  expect((await reads(page)).slice(1)).toEqual([["team/tools"]]);
  await region.getByLabel("Equipe").uncheck();
  await expect(pack(page, "Skill second")).toHaveCount(0);
  await region.getByLabel("Equipe").check();
  await expect(pack(page, "Skill second")).toBeVisible();
  expect((await reads(page)).slice(2)).toEqual([["team/tools"]]);

  // The ones that failed can be tried again by themselves.
  await page.evaluate(() => { window.unavailableSources = []; });
  await button(region, "Tentar de novo").click();
  await expect(failed).toHaveCount(0);
  expect((await reads(page)).slice(3)).toEqual([["team/market"]]);
  await expect(status).toHaveText(/recursos$/);
  await button(region, "Atualizar online").click();
  await expect.poll(() => reads(page)).toHaveLength(5);
  expect((await reads(page)).at(-1)).toEqual(["team/market", "team/tools"]);

  await expect(status).toHaveText(/recursos$/);
  await view(page, "Instalados").click();
  await page.clock.fastForward("59:00");
  await view(page, "Explorar").click();
  await expect(pack(page, "Skill second")).toBeVisible();
  await twoFrames(page);
  expect(await reads(page)).toHaveLength(5);
  await view(page, "Instalados").click();
  await page.clock.fastForward("02:00");
  await view(page, "Explorar").click();
  await expect.poll(() => reads(page)).toHaveLength(6);
});

test("two plugins with the same name are told apart by their source", async ({ page }) => {
  const plugin = { version: null, summary: "", docs: "https://example.org/docs", blocked: null };
  await page.evaluate(([team, plugin]) => {
    window.marketplace.sources.push(team);
    window.marketplaceListings = ["anthropics/skills", "team/tools"].map((source) => ({ ...plugin, name: "twin", source }));
  }, [team, plugin]);
  await follow(page);
  await openPlugins(page);
  await view(page, "Explorar").click();
  for (const source of ["anthropics/skills", "team/tools"]) {
    await expect(button(inExplorer(page, `Plugin twin de ${source}`), `Instalar Plugin twin de ${source}`)).toBeVisible();
    await expect(button(catalog(page), `Documentação de Plugin twin de ${source}`)).toBeVisible();
  }
});

test("a long review is folded and says what is below", async ({ page }) => {
  const many = (kind, count, more = () => ({})) => Array.from({ length: count }, (_, index) =>
    ({ id: `${kind}:${kind}-${index}`, kind, name: `${kind}-${index}`, ...more(index) }));
  await follow(page);
  await offerPlugin(page, {
    items: [
      ...many("skill", 60, (index) => index > 53 ? { warnings: ["Libera o comando Bash."] } : {}),
      ...many("hook", 12, (index) => ({ detail: `Comando: ./hook-${index}.sh` })),
      ...many("mcp", 22, (index) => ({ detail: "node x", remote: index > 10 })),
    ],
  });
  await openPlugins(page);
  await view(page, "Explorar").click();
  await installFlow(page).click();
  const dialog = reviewOf(page, "flow");
  const skills = dialog.getByRole("region", { name: "Skills · 60" });
  // The ones with a warning are the first, and the button tells about the others.
  await expect(skills.getByRole("switch").first()).toHaveAccessibleName("Skill skill-54");
  await expect(skills.getByRole("switch")).toHaveCount(3);
  await button(skills, "Mostrar os outros 57, 3 com aviso").focus();
  await page.keyboard.press("Enter");
  await expect(skills.getByRole("switch")).toHaveCount(60);
  await expect(skills.getByRole("listitem").filter({ has: page.getByRole("switch", { name: "Skill skill-57", exact: true }) })).toBeFocused();
  // What runs on this computer is never below a button.
  const hooks = hooksOf(dialog);
  await expect(hooks.getByRole("switch")).toHaveCount(12);
  await expect(dialog.getByRole("region", { name: "MCPs neste computador · 11" }).getByRole("switch")).toHaveCount(11);
  const remote = dialog.getByRole("region", { name: "MCPs em outro servidor · 11" });
  await expect(remote.getByRole("switch")).toHaveCount(8);
  await button(remote, "Desligar todos: MCPs em outro servidor").click();
  await button(hooks, "Desligar todos: Hooks").click();
  await expect(dialog).toContainText("71 de 94 itens ligados.");
  await button(remote, "Mostrar os outros 3").click();
  await expect(remote.getByRole("switch", { checked: false })).toHaveCount(11);
  await expect(hooks.getByRole("switch", { checked: false })).toHaveCount(12);
  await expect(dialog).toContainText("As dependências de um pacote não têm versão fixa");
  await button(dialog, "Instalar").click();
  await expect(dialog).toHaveCount(0);
  expect((await toolkitRequests(page)).at(-1).on).toHaveLength(71);
});

test("a review can be read while the agent works, and is approved after it", async ({ page }) => {
  await follow(page);
  await offerPlugin(page);
  await approveFlow(page);
  await offerPlugin(page, { digest: "222222222222", commit: "b".repeat(40) });
  await openDeveloper(page, "app");
  const turn = await delay(page, "acp_send_prompt");
  await prompt(page).fill("Ajuste o botão");
  await prompt(page).press("Enter");
  await turn.held();
  await openPlugins(page);
  await button(pack(page, "flow"), "Revisar atualização de flow").click();
  const dialog = reviewOf(page, "flow");
  await expect(dialog).toContainText("Há outra tarefa em andamento. Você pode atualizar quando ela terminar.");
  await expect(button(dialog, "Atualizar")).toHaveAttribute("aria-disabled", "true");
  await turn.release();
  await expect(dialog).not.toContainText("Há outra tarefa em andamento");
  await button(dialog, "Atualizar").click();
  await expect(dialog).toHaveCount(0);
});

const addButton = (page) => button(page.locator("dialog[open]").or(catalog(page)).last(), "Adicionar");
const adding = (page) => dialogOf(page, "Adicionar");
const option = (dialog, name) => dialog.getByRole("radio", { name, exact: true });
const typeIn = (dialog, name) => dialog.getByRole("textbox", { name });
const keysOf = (container, server) => container.getByRole("group", { name: `Chaves de MCP ${server}` });
const keyField = (container, name) => container.getByLabel(name, { exact: true });
const KEY = "not-a-real-key";
const TOOLS = "e".repeat(40);

/** What npm and GitHub have for what is added by hand. */
const offerByHand = (page) => page.evaluate((commit) => {
  window.npmPackages = { "@team/docs": ["1.0.0", "1.2.0"], "@team/plain": ["1.0.0"] };
  const skill = { id: "skill:lint", kind: "skill", name: "lint", summary: "Revisa o código." };
  window.publicRepositories = { "team/tools": { commit, folders: {
    "skills/lint": { kind: "skill", name: "lint", summary: "Revisa o código.", items: [skill] },
    "plugins/flow": { kind: "plugin", name: "flow", version: "1.0.0", items: [skill, { id: "hook:Stop:1", kind: "hook", name: "Stop", detail: "Comando: ./check.sh" }] },
  } } };
}, TOOLS);

/** The value is in no field, text or attribute, and nowhere that the backend was asked to write. */
async function expectHidden(page, value = KEY) {
  expect(await page.content()).not.toContain(value);
  expect(await page.evaluate(() => [...document.querySelectorAll("input, textarea")].map((it) => it.value))).not.toContain(value);
  expect(JSON.stringify(await toolkitRequests(page))).not.toContain(value);
  expect(JSON.stringify(await caller(page)("get_agent_setup", { scope }))).not.toContain(value);
}

async function fillNpm(page, name, { args = "", variables = "" } = {}) {
  const dialog = adding(page);
  await option(dialog, "MCP").check();
  await typeIn(dialog, "Pacote").fill(name);
  await typeIn(dialog, "Argumentos (opcional)").fill(args);
  await typeIn(dialog, "Variáveis (opcional)").fill(variables);
}

test("the npm form warns about argument visibility before review", async ({ page }) => {
  await follow(page);
  await offerByHand(page);
  await openPlugins(page);
  await addButton(page).click();
  await option(adding(page), "MCP").check();
  const args = typeIn(adding(page), "Argumentos (opcional)");
  await expect(args).toHaveAccessibleDescription(/outros programas do computador podem ver/i);
  await args.focus();
  await expect(args).toBeFocused();
  await review(page, "argument-visibility");
  await page.keyboard.press("Escape");
  await expect(addButton(page)).toBeFocused();
});

test("adds an npm server with a key without showing it again", async ({ page }) => {
  await follow(page);
  await offerByHand(page);
  await openPlugins(page);
  await addButton(page).click();
  await fillNpm(page, "@team/docs", { args: "--stdio\n\n ./docs ", variables: "DOCS_KEY" });
  await review(page, "plugins-add-npm");
  await typeIn(adding(page), "Pacote").press("Enter");
  const dialog = dialogOf(page, "Revisar MCP docs");
  await expect(dialog).toContainText("npx --yes @team/docs@1.2.0 --stdio ./docs");
  await expect(dialog).toContainText("npm · versão 1.2.0");
  await expect(dialog).toContainText("O Braid não procura versões novas do que você adiciona.");
  await expect(dialog).not.toContainText("plugin");
  await expect(toggle(dialog, "MCP docs")).toBeChecked();
  await expect(inReview(dialog, "MCP docs")).toContainText("Precisa de chave. Depois de instalar, você a informa em Instalados.");
  await expect(dialog.getByRole("region", { name: "O que cada agente recebe" })).toContainText("Nada até você informar a chave.");
  await review(page, "plugins-review-custom");
  await button(dialog, "Instalar").click();

  // The person goes straight to what is missing.
  await expect(dialog).toHaveCount(0);
  const docs = pack(page, "docs");
  const typed = keyField(docs, "DOCS_KEY de MCP docs");
  await expect(typed).toBeFocused();
  await expect(typed).toHaveAttribute("type", "password");
  await expect(docs).toContainText("MCP · npm · versão 1.2.0 · adicionado por você");
  await expect(keysOf(docs, "docs")).toContainText("DOCS_KEY · Falta");
  // Nothing to save yet.
  await page.keyboard.press("Enter");
  await typed.fill(KEY);
  await page.keyboard.press("Enter");
  await expect(keysOf(docs, "docs")).toContainText("DOCS_KEY · Informada");
  await expect(typed).toHaveCount(0);
  await expect(button(docs, "Trocar DOCS_KEY de MCP docs")).toBeFocused();
  await expect(docs).not.toContainText("Precisa de chave.");
  expect(await page.evaluate(() => window.typedKeys)).toEqual([{ server: "mcp:docs", variable: "DOCS_KEY", value: KEY }]);
  await expectHidden(page);
  expect(await requested(page)).toEqual(["review_custom_package", "approve_package", "set_server_key"]);
  expect((await toolkitRequests(page))[0].input)
    .toEqual({ kind: "npm", package: "@team/docs", args: ["--stdio", "./docs"], variables: ["DOCS_KEY"] });
});

test("adds a skill from a repository folder", async ({ page }) => {
  await follow(page);
  await offerByHand(page);
  await openPlugins(page);
  await view(page, "Explorar").click();
  await addButton(page).click();
  await option(adding(page), "Skill").check();
  await typeIn(adding(page), "Repositório").fill("https://github.com/Team/Tools");
  await typeIn(adding(page), "Pasta (opcional)").fill("skills/lint/");
  await review(page, "plugins-add-repository");
  await button(adding(page), "Revisar").click();
  const dialog = dialogOf(page, "Revisar Skill lint");
  await expect(dialog).toContainText("github.com/team/tools · commit eeeeeee");
  await expect(dialog).not.toContainText("plugin");
  await button(dialog, "Instalar").click();
  await expect(dialog).toHaveCount(0);
  // It is on the screen, wherever the person was.
  await expect(view(page, "Instalados")).toHaveAttribute("aria-pressed", "true");
  await expect(toggle(catalog(page), "Skill lint")).toBeChecked();
  await expect(pack(page, "lint")).toContainText("team/tools · commit eeeeeee · adicionado por você");
  await expect(addButton(page)).toBeFocused();
  // Nobody says whether there is another version, and **Explorar** does not offer it.
  expect(await page.evaluate(() => window.updateChecks ?? 0)).toBe(0);
  await view(page, "Explorar").click();
  await expect(inExplorer(page, "Skill lint")).toHaveCount(0);
  // The same origin again is an update.
  await addButton(page).click();
  await option(adding(page), "Skill").check();
  await typeIn(adding(page), "Repositório").fill("team/tools");
  await typeIn(adding(page), "Pasta (opcional)").fill("skills/lint");
  await button(adding(page), "Revisar").click();
  await expect(dialog).toContainText("Nada mudou no conteúdo da skill.");
  await expect(button(dialog, "Atualizar")).toBeVisible();
});

test("every addition goes through the review", async ({ page }) => {
  await follow(page);
  await offerByHand(page);
  await openPlugins(page);
  const before = await caller(page)("get_agent_setup", { scope });
  const dialog = adding(page);
  await addButton(page).click();
  await review(page, "plugins-add");
  const next = button(dialog, "Revisar");
  const inspect = async (name) => {
    await next.click();
    const reviewed = dialogOf(page, `Revisar ${name}`);
    await expect(button(reviewed, "Instalar")).toBeVisible();
    // Escape goes back to what was typed.
    await page.keyboard.press("Escape");
    await expect(reviewed).toHaveCount(0);
    await expect(dialog).toBeVisible();
  };
  await typeIn(dialog, "Repositório").fill("team/tools");
  await typeIn(dialog, "Pasta (opcional)").fill("plugins/flow");
  await inspect("Plugin flow");
  await expect(option(dialog, "Plugin")).toBeChecked();
  await expect(typeIn(dialog, "Pasta (opcional)")).toHaveValue("plugins/flow");
  await option(dialog, "Skill").check();
  await typeIn(dialog, "Pasta (opcional)").fill("skills/lint");
  await inspect("Skill lint");
  await fillNpm(page, "@team/plain@1.0.0");
  await inspect("MCP plain");
  await option(dialog, "Servidor remoto").check();
  await typeIn(dialog, "Nome").fill("cloud");
  await typeIn(dialog, "Endereço").fill("https://a.example/mcp");
  await inspect("MCP cloud");
  await expect(typeIn(dialog, "Endereço")).toHaveValue("https://a.example/mcp");
  expect(await caller(page)("get_agent_setup", { scope })).toEqual(before);
  expect(new Set(await requested(page))).toEqual(new Set(["review_custom_package"]));

  // An answer that comes after the person left opens nothing.
  const answer = await delay(page, "review_custom_package");
  await next.click();
  await answer.held();
  await expect(dialog.getByRole("status")).toContainText("Conferindo, sem executar nem instalar nada.");
  await button(dialog, "Cancelar").click();
  await expect(addButton(page)).toBeFocused();
  await answer.release();
  await answer.answered();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a field says what is wrong and keeps what was typed", async ({ page }) => {
  await follow(page);
  await offerByHand(page);
  await openPlugins(page);
  await addButton(page).click();
  const dialog = adding(page);
  const next = button(dialog, "Revisar");
  const refused = async (name, message) => {
    await next.click();
    await expect(typeIn(dialog, name)).toHaveAccessibleDescription(new RegExp(`^.*${message}`));
    await expect(typeIn(dialog, name)).toHaveAttribute("aria-invalid", "true");
    await expect(typeIn(dialog, name)).toBeFocused();
    await expect(dialog.getByRole("alert")).toHaveCount(1);
  };
  await typeIn(dialog, "Repositório").fill("team");
  await refused("Repositório", "Informe um repositório público no formato autor/repositório");
  await typeIn(dialog, "Repositório").fill("team/tools");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await refused("Pasta (opcional)", "não conseguiu ler esta pasta");
  await expect(typeIn(dialog, "Repositório")).toHaveValue("team/tools");

  await fillNpm(page, "@team/docs@latest", { args: "--token=abc" });
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await refused("Pacote", "Informe a versão exata");
  await typeIn(dialog, "Pacote").fill("@team/docs");
  await refused("Argumentos (opcional)", "Guarde credenciais em Variáveis. Argumentos ficam visíveis na revisão.");
  await review(page, "plugins-add-refused");
  await expect(typeIn(dialog, "Argumentos (opcional)")).toHaveValue("--token=abc");
  await expect(typeIn(dialog, "Pacote")).toHaveValue("@team/docs");

  await option(dialog, "Servidor remoto").check();
  await typeIn(dialog, "Nome").fill("docs");
  for (const [url, message] of [
    ["http://a.example/mcp", "comece com https://"], ["https://me:pass@a.example/mcp", "não pode ter usuário nem senha"], ["https://a.example/mcp?key=1", "não pode ter “.” nem “#”"],
  ]) {
    await typeIn(dialog, "Endereço").fill(url);
    await refused("Endereço", message);
    await expect(typeIn(dialog, "Endereço")).toHaveValue(url);
  }
  // What is about no field is said at the end.
  await option(dialog, "Plugin").check();
  await addPlugin(page, { name: "Flow", key: "plugin:Flow" });
  await typeIn(dialog, "Pasta (opcional)").fill("plugins/flow");
  await next.click();
  await expect(dialog.getByRole("alert")).toHaveText("Já existe um plugin “Flow” de outra origem no padrão do Design System. Remova-o antes de instalar este.");
});

test("a private address is only in the review, and a header asks for its whole value", async ({ page }) => {
  await follow(page);
  await openPlugins(page);
  await addButton(page).click();
  const dialog = adding(page);
  await option(dialog, "MCP").check();
  await option(dialog, "Servidor remoto").check();
  await typeIn(dialog, "Nome").fill("internal");
  await typeIn(dialog, "Endereço").fill("https://mcp.internal.example/team");
  await typeIn(dialog, "Cabeçalhos com chave (opcional)").fill("Authorization");
  await review(page, "plugins-add-remote");
  await button(dialog, "Revisar").click();
  const reviewed = dialogOf(page, "Revisar MCP internal");
  await expect(reviewed).toContainText("https://mcp.internal.example/team");
  await expect(reviewed).not.toContainText("github.com");
  await expect(reviewed).toContainText("Este servidor não tem versão.");
  await button(reviewed, "Instalar").click();
  const internal = pack(page, "internal");
  await expect(keyField(internal, "HEADER_AUTHORIZATION de MCP internal")).toBeFocused();
  await expect(internal).toContainText("Informe o valor inteiro do cabeçalho, como “Bearer …”.");
  await expect(internal).toContainText("MCP · Adicionado por você");
  expect(await page.content()).not.toContain("internal.example");
});

/** One server that asks for a key, approved in the project. */
const addKeyed = (page, { of = "project", ...more } = {}) => page.evaluate(([of, given]) => {
  const pkg = {
    key: "mcp:docs", kind: "mcp", name: "docs", summary: "", source: "npm", origin: "npm:@team/docs", version: "1.2.0", docs: null, builtin: false,
    byHand: true, entry: null, known: true, unsupported: [], digest: "dddddddddddd", on: ["mcp:docs"],
    items: [{ id: "mcp:docs", kind: "mcp", name: "docs", summary: "", detail: "npx --yes @team/docs@1.2.0\nPede a variável DOCS_KEY.", warnings: [], needs: "DOCS_KEY" }], ...given,
  };
  if (of === "default") window.toolkitDefaults.shadcn.packages[pkg.key] = pkg;
  else (window.projectToolkit.packages.shadcn ??= {})[pkg.key] = pkg;
}, [of, more]);

test("a key is replaced and removed, and counts from the next connection", async ({ page }) => {
  await follow(page);
  await addKeyed(page, { keys: { "mcp:docs": ["DOCS_KEY"] } });
  await openPlugins(page);
  await button(bar(page), "Conectar agente").click();
  await expect(bar(page)).toHaveCount(0);
  const docs = pack(page, "docs");
  const typed = keyField(docs, "DOCS_KEY de MCP docs");
  const replace = button(docs, "Trocar DOCS_KEY de MCP docs");
  await expect(keysOf(docs, "docs")).toContainText("DOCS_KEY · Informada");
  await replace.scrollIntoViewIfNeeded();
  await review(page, "plugins-key-saved");
  await expect(typed).toHaveCount(0);
  await replace.click();
  await expect(typed).toBeFocused();
  await expect(typed).toHaveValue("");
  // Escape keeps the one that is there.
  await typed.fill("draft-of-key");
  await page.keyboard.press("Escape");
  await expect(typed).toHaveCount(0);
  await expect(replace).toBeFocused();
  await replace.click();
  await expect(typed).toHaveValue("");
  await typed.fill(KEY);
  const answer = await holdAnswer(page, "set_server_key");
  await button(docs, "Salvar DOCS_KEY de MCP docs").click();
  await answer.held();
  // Not even while it is on its way.
  await expect(typed).toHaveValue("");
  await expectHidden(page);
  await answer.release();
  await expect(replace).toBeFocused();
  // The list of what was sent is the same, and only this tells that the agent still has the old one.
  await expect(bar(page)).toContainText("Uma chave mudou, e isso vale a partir da próxima conexão");
  await review(page, "plugins-key-changed");
  await openDeveloper(page, "app");
  await openPlugins(page);
  await expect(bar(page)).toContainText("Uma chave mudou");
  await button(bar(page), "Reconectar").click();
  await expect(bar(page)).toHaveCount(0);
  await expect(online(page)).toBeAttached();

  await button(docs, "Remover DOCS_KEY de MCP docs").click();
  await expect(typed).toBeFocused();
  await expect(keysOf(docs, "docs")).toContainText("DOCS_KEY · Falta");
  await expect(toggle(docs, "MCP docs")).toBeChecked();
  // The server left, which is already a change.
  await expect(bar(page)).toContainText("1 mudança ainda não chegou ao agente");
  await expect(bar(page)).not.toContainText("chave");
  expect(await page.evaluate(() => window.typedKeys.map(({ value }) => value))).toEqual([KEY, ""]);
});

test("a locked vault keeps the row usable", async ({ page }) => {
  await follow(page);
  await addKeyed(page);
  await openPlugins(page);
  const docs = pack(page, "docs");
  const typed = keyField(docs, "DOCS_KEY de MCP docs");
  await typed.scrollIntoViewIfNeeded();
  await review(page, "plugins-key-missing");
  await page.evaluate(() => { window.toolkitFailure = "Invalid input: O cofre do sistema está bloqueado. Desbloqueie-o e tente de novo."; });
  await typed.fill(KEY);
  await button(docs, "Salvar DOCS_KEY de MCP docs").click();
  await expect(docs.getByRole("alert")).toHaveText("O cofre do sistema está bloqueado. Desbloqueie-o e tente de novo.");
  await expect(keysOf(docs, "docs")).toContainText("DOCS_KEY · Falta");
  await expectHidden(page);
  await page.evaluate(() => { window.toolkitFailure = null; });
  await typed.fill(KEY);
  await typed.press("Enter");
  await expect(docs.getByRole("alert")).toHaveCount(0);
  await expect(keysOf(docs, "docs")).toContainText("DOCS_KEY · Informada");
  // Also while the server is off.
  await toggle(docs, "MCP docs").click();
  await expect(toggle(docs, "MCP docs")).not.toBeChecked();
  await expect(button(docs, "Trocar DOCS_KEY de MCP docs")).toBeVisible();
});

test("a server that cannot have a key says why in the place of the field", async ({ page }) => {
  await follow(page);
  await addPlugin(page, {
    items: [{ id: "mcp:docs", kind: "mcp", name: "docs", summary: "", detail: "bunx @team/docs@1.2.0", warnings: [], needs: "TEAM_TOKEN" }], on: ["mcp:docs"],
  });
  await openPlugins(page);
  const keys = keysOf(pack(page, "team"), "docs");
  await expect(keys).toContainText("Por isso, o Braid não guarda uma chave para ele.");
  await expect(keys.locator("input, button")).toHaveCount(0);
  await keys.scrollIntoViewIfNeeded();
  await review(page, "plugins-key-refused");
});

test("the key of a default is given in Settings", async ({ page }) => {
  await follow(page);
  await addKeyed(page, { of: "default" });
  await openPlugins(page);
  const docs = pack(page, "docs");
  await expect(keysOf(docs, "docs")).toContainText("Este MCP vem do padrão.");
  await expect(docs.locator("input")).toHaveCount(0);
  await button(docs, "Informar em Configurações a chave de MCP docs").click();
  const typed = keyField(inDefault(page, "docs"), "DOCS_KEY de MCP docs");
  await typed.fill(KEY);
  await typed.press("Enter");
  await expect(keysOf(inDefault(page, "docs"), "docs")).toContainText("DOCS_KEY · Informada");
  await expect(inDefault(page, "docs").getByRole("status")).toHaveText("Vale a partir da próxima conexão do agente.");
  await review(page, "plugins-default-key");
  await button(inDefault(page, "docs"), "Trocar DOCS_KEY de MCP docs").click();
  // Escape is about the field, and Settings stays open.
  await page.keyboard.press("Escape");
  await expect(settings(page)).toBeVisible();
  await expect(typed).toHaveCount(0);
  expect((await toolkitRequests(page)).at(-1)).toMatchObject({ command: "set_server_key", scope: defaultScope, shown: null });
  await closeSettings(page);
  await expect(keysOf(docs, "docs")).toContainText("DOCS_KEY · Informada");
  await expectHidden(page);
});

test("a key of the default that the open session uses says that it only counts later", async ({ page }) => {
  const saved = { keys: { "mcp:docs": ["DOCS_KEY"] } };
  const replaceInDefault = async () => {
    await button(inDefault(page, "docs"), "Trocar DOCS_KEY de MCP docs").click();
    await keyField(inDefault(page, "docs"), "DOCS_KEY de MCP docs").fill(KEY);
    await button(inDefault(page, "docs"), "Salvar DOCS_KEY de MCP docs").click();
    await expect(inDefault(page, "docs").getByRole("status")).toHaveText("Vale a partir da próxima conexão do agente.");
    await closeSettings(page);
  };
  await follow(page);
  await addKeyed(page, { of: "default", ...saved });
  await openPlugins(page);
  await button(bar(page), "Conectar agente").click();
  await expect(bar(page)).toHaveCount(0);
  await button(pack(page, "docs"), "Informar em Configurações a chave de MCP docs").click();
  await replaceInDefault();
  await expect(bar(page)).toContainText("Uma chave mudou, e isso vale a partir da próxima conexão");
  await button(bar(page), "Reconectar").click();
  await expect(bar(page)).toHaveCount(0);

  // Also when **Plugins** was not on the screen.
  await openDeveloper(page, "app");
  await openDefaults(page);
  await replaceInDefault();
  await openPlugins(page);
  await expect(bar(page)).toContainText("Uma chave mudou");
  await button(bar(page), "Reconectar").click();
  await expect(bar(page)).toHaveCount(0);
  await expectHidden(page);

  // A project with its own choices has its own copy of the key.
  const docs = toggle(pack(page, "docs"), "MCP docs");
  await docs.click();
  await expect(docs).not.toBeChecked();
  await docs.click();
  await expect(docs).toBeChecked();
  await expect(bar(page)).toHaveCount(0);
  await expect(button(pack(page, "docs"), "Trocar DOCS_KEY de MCP docs")).toBeVisible();
  await openDefaults(page);
  await replaceInDefault();
  await expect(online(page)).toBeAttached();
  await expect(bar(page)).toHaveCount(0);
});

test("a default takes what is added by hand", async ({ page }) => {
  await offerByHand(page);
  await openDefaults(page);
  await addButton(page).click();
  await fillNpm(page, "@team/docs", { variables: "DOCS_KEY" });
  await button(adding(page), "Revisar").click();
  const dialog = dialogOf(page, "Revisar MCP docs");
  await expect(dialog).toContainText(reach);
  await button(dialog, "Instalar").click();
  await expect(keyField(inDefault(page, "docs"), "DOCS_KEY de MCP docs")).toBeFocused();
  await review(page, "plugins-default-missing");
  expect((await toolkitRequests(page)).map(({ scope: of }) => of)).toEqual([defaultScope, defaultScope]);
});

test("Fonte opens the form of Explorar, also before the project is connected", async ({ page }) => {
  await openPlugins(page);
  await addButton(page).click();
  const dialog = adding(page);
  await expect(option(dialog, "Fonte")).toBeChecked();
  await option(dialog, "Skill").check();
  await expect(dialog).toContainText("Use o padrão do shadcn/ui para adicionar plugins, skills e MCPs.");
  await expect(button(dialog, "Revisar")).toHaveAttribute("aria-disabled", "true");
  await option(dialog, "Fonte").check();
  await button(dialog, "Escolher fonte").click();
  await expect(dialog).toHaveCount(0);
  await expect(view(page, "Explorar")).toHaveAttribute("aria-pressed", "true");
  const address = catalog(page).getByRole("textbox", { name: "Repositório público do GitHub" });
  await expect(address).toBeFocused();
  await button(catalog(page), "Cancelar").click();
  await expect(address).toHaveCount(0);
  // Again, without leaving **Explorar**.
  await addButton(page).click();
  await button(dialog, "Escolher fonte").click();
  await expect(address).toBeFocused();
  await openDefaults(page);
  await addButton(page).click();
  await option(dialog, "Fonte").check();
  await button(dialog, "Escolher fonte").click();
  await expect(settings(page).getByRole("textbox", { name: "Repositório público do GitHub" })).toBeFocused();
});

test("an update keeps the key only of a server that is the same", async ({ page }) => {
  const server = (id, detail, more = {}) => ({ id: `mcp:${id}`, kind: "mcp", name: id, detail, needs: "FLOW_KEY", ...more });
  const root = "node ${CLAUDE_PLUGIN_ROOT}/run.js";
  await follow(page);
  await offerPlugin(page, { items: [server("same", "npx --yes @team/same@1.0.0"), server("next", "npx --yes @team/next@1.0.0"), server("local", root)], files: { "run.js": "1", "lib.js": "1" } });
  await approveFlow(page);
  const call = caller(page);
  const { digest } = (await call("get_agent_setup", { scope })).packages.find(({ key }) => key === FLOW);
  const shown = { project: await page.evaluate(() => window.openedRepository()), profile: "shadcn" };
  for (const id of ["same", "next", "local"]) {
    await call("set_server_key", { scope, shown, package: FLOW, digest, server: `mcp:${id}`, variable: "FLOW_KEY", value: KEY });
  }
  await offerPlugin(page, {
    digest: "222222222222", commit: "b".repeat(40), files: { "run.js": "1", "lib.js": "2" },
    items: [server("same", "npx --yes @team/same@1.0.0"), server("next", "npx --yes @team/next@2.0.0"), server("local", root)],
  });
  await openPlugins(page);
  await button(pack(page, "flow"), "Revisar atualização de flow").click();
  const dialog = reviewOf(page, "flow");
  await expect(inReview(dialog, "MCP same")).not.toContainText("Precisa de chave.");
  // The other version is another program, and the other one can load the file that changed.
  for (const name of ["MCP next", "MCP local"]) {
    await expect(inReview(dialog, name)).toContainText("Precisa de chave.");
    await expect(toggle(dialog, name)).toBeChecked();
  }
  await button(dialog, "Atualizar").click();
  // It was already in the list, closed, and the first one without a key has the focus.
  await expect(keyField(pack(page, "flow"), "FLOW_KEY de MCP next")).toBeFocused();
  await expect(keysOf(pack(page, "flow"), "same")).toContainText("FLOW_KEY · Informada");
  await expect(keysOf(pack(page, "flow"), "local")).toContainText("FLOW_KEY · Falta");
});

test("leaving a server or the choices of the project says that the keys go too", async ({ page }) => {
  await follow(page);
  await addKeyed(page, { keys: { "mcp:docs": ["DOCS_KEY"] } });
  await page.evaluate(() => { window.projectToolkit.customized = ["shadcn"]; });
  await openPlugins(page);
  await button(catalog(page), "Voltar ao padrão").click();
  await expect(dialogOf(page, "Voltar ao padrão do shadcn/ui?")).toContainText("As chaves informadas neste projeto saem do cofre do sistema.");
  await page.keyboard.press("Escape");
  await button(pack(page, "docs"), "Remover docs").click();
  const dialog = dialogOf(page, "Remover MCP docs?");
  await expect(dialog).toContainText("As chaves informadas aqui saem do cofre do sistema.");
  await button(dialog, "Cancelar").click();
  // Without its files, it is asked for in the same way as before.
  await page.evaluate(() => { window.projectToolkit.packages.shadcn["mcp:docs"].known = false; window.dispatchEvent(new Event("focus")); });
  await expect(pack(page, "docs")).toContainText("Use Adicionar com a mesma origem para revisar de novo.");
  await expect(keysOf(pack(page, "docs"), "docs")).toHaveCount(0);
});
