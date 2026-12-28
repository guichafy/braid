import { test, expect, holdAnswer, origin, serveApp, twoFrames, openDesigner, openDeveloper, viewSelect } from "./app.mjs";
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
  const dialog = page.getByRole("dialog", { name: "Agente e contexto do projeto" });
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
  const dialog = page.getByRole("dialog", { name: "Agente e contexto do projeto" });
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

// No screen uses these commands yet. The ones that come next trust that the mock follows the rules of the app.
const scope = { kind: "project" };
const caller = (page) => (command, args) => page.evaluate(([name, given]) =>
  window.__TAURI_INTERNALS__.invoke(name, given).catch((error) => String(error)), [command, args ?? {}]);
const states = (setup) => Object.fromEntries(setup.packages.flatMap((pkg) => pkg.items.map((item) => [item.id, item.state])));

test("the commands of the setup follow the default, customize and connect like the app", async ({ page }) => {
  const call = caller(page);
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
  expect(await call("set_package_items", { scope, key: "plugin:shadcn", on: [] }))
    .toBe("Invalid input: Use o padrão do shadcn/ui para instalar.");

  setup = await call("connect_toolkit");
  expect(states(setup)).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "on" });
  setup = await call("set_package_items", { scope, key: "plugin:shadcn", on: ["skill:shadcn"] });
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
  setup = await call("follow_toolkit_default");
  expect(setup).toMatchObject({ customized: false, connected: true, braid: false });
  expect(states(setup)).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "on" });
  const offer = setup.market.items.find((item) => item.id === "outro-mcp");
  await call("approve_marketplace_item", { id: offer.id, source: offer.source, version: offer.version, scope });
  setup = await call("get_agent_setup", { scope });
  expect(states(setup)).toEqual({ "mcp:outro-mcp": "on", "skill:shadcn": "on", "mcp:shadcn": "on" });
  expect(setup.market.items.find((item) => item.id === "outro-mcp")).toMatchObject({ pinned: true, active: true });
});

test("what is turned off in the setup needs a review when the repository says otherwise", async ({ page }) => {
  const call = caller(page);
  const setup = () => call("get_agent_setup", { scope });
  const rewrite = (choices) => page.evaluate((next) => { window.projectToolkit.choices = next; }, choices);
  await call("connect_toolkit");
  await call("set_package_items", { scope, key: "plugin:shadcn", on: ["skill:shadcn"] });
  const [profile] = await page.evaluate(() => Object.keys(window.projectToolkit.choices));

  await rewrite({ [profile]: { "plugin:shadcn": [] } });
  expect(states(await setup())).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "review" });
  // Without the choice, the default does not bring it back.
  await rewrite({});
  expect(await setup()).toMatchObject({ customized: true });
  expect(states(await setup())).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "review" });
  expect((await call("acp_connect", { mode: "code" })).sent).not.toContain("plugin:shadcn/mcp:shadcn@0123456789ab");
  expect(states(await call("set_package_items", { scope, key: "plugin:shadcn", on: ["skill:shadcn", "mcp:shadcn"] })))
    .toEqual({ "skill:shadcn": "on", "mcp:shadcn": "on" });
  await call("remove_package", { scope, key: "plugin:shadcn" });
  await rewrite({});
  expect(await setup()).toMatchObject({ customized: true, packages: [] });
  expect(await call("follow_toolkit_default")).toMatchObject({ customized: false });

  // The choice of a clone says what is off in it, and connecting approves only the rest.
  await page.evaluate((id) => {
    Object.assign(window.projectToolkit, {
      connected: [], customized: [], packages: {}, choices: { [id]: { "plugin:shadcn": ["mcp:shadcn"] } },
    });
  }, profile);
  expect(states(await call("connect_toolkit"))).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "off" });
  await rewrite({ [profile]: { "plugin:shadcn": [] } });
  expect(states(await setup())).toEqual({ "skill:shadcn": "on", "mcp:shadcn": "review" });
});

test("a damaged setup of the project is shown and starts again with a change", async ({ page }) => {
  const call = caller(page);
  const setup = () => call("get_agent_setup", { scope });
  await call("connect_toolkit");
  await page.evaluate(() => { window.projectToolkit.damaged = true; });
  expect(await setup()).toMatchObject({ connected: false, notice: expect.stringContaining("danificado") });
  expect(states(await setup())).toEqual({ "skill:shadcn": "unsent", "mcp:shadcn": "unsent" });
  expect((await call("get_agent_delivery")).left).toContainEqual(expect.objectContaining({ id: "state" }));
  expect((await call("acp_connect", { mode: "code" })).sent).toEqual(["braid/mcp:braid@app"]);
  // A change that is refused does not start again.
  expect(await call("set_package_items", { scope, key: "plugin:shadcn", on: [] })).toContain("Use o padrão");
  expect((await setup()).notice).not.toBeNull();
  expect(await call("connect_toolkit")).toMatchObject({ connected: true, notice: null });
});

test("a custom agent receives only the MCP servers of the setup", async ({ page }) => {
  const call = caller(page);
  await call("connect_toolkit");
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
  expect(await reasons()).toMatchObject({ "plugin:shadcn/mcp:shadcn": "Instale o Node.js, que traz o npx, para usar este MCP." });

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
  await call("connect_toolkit");
  await page.evaluate(() => window.pullProfiles((ws) => { ws.activeDesignSystemId = "shadcn-ui"; }));
  expect(await setup()).toMatchObject({ connected: false });
  await call("connect_toolkit");
  await call("set_package_items", { scope, key: "plugin:shadcn", on: ["skill:shadcn"] });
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
  const own = { kind: "default", key: "shadcn" };
  const off = { "skill:shadcn": "off", "mcp:shadcn": "off" };
  const damage = () => page.evaluate(() => { window.toolkitDefaults.shadcn.damaged = true; });
  const actions = [
    ["connect_toolkit", {}, off],
    ["follow_toolkit_default", {}, off],
    ["set_package_items", { scope, key: "plugin:shadcn", on: ["skill:shadcn"] }, { ...off, "skill:shadcn": "on" }],
    ["set_package_items", { scope: own, key: "plugin:shadcn", on: ["skill:shadcn"] }, { ...off, "skill:shadcn": "on" }],
  ];
  for (const [command, args, expected] of actions) {
    await call("follow_toolkit_default");
    await damage();
    for (const seen of [scope, own]) {
      const setup = await call("get_agent_setup", { scope: seen });
      expect(setup.notice).toContain("padrão do shadcn/ui");
      expect(states(setup)).toEqual(off);
    }
    expect((await call("acp_connect", { mode: "code" })).sent).toEqual(["braid/mcp:braid@app"]);
    expect((await call("get_agent_delivery")).left).toContainEqual(expect.objectContaining({ id: "state" }));
    expect(await call("set_package_items", { scope, key: "plugin:shadcn", on: ["skill:other"] })).toContain("mudou");
    expect((await call("get_agent_setup", { scope })).notice).not.toBeNull();

    expect(await call(command, args)).toMatchObject({ notice: null });
    expect(states(await call("get_agent_setup", { scope }))).toEqual(expected);
    expect(states(await call("get_agent_setup", { scope: own }))).toEqual(args.scope === own ? expected : off);
  }

  // A customized project does not need it, and does not replace it without saying so.
  await call("set_package_items", { scope, key: "plugin:shadcn", on: [] });
  await damage();
  const { market } = await call("get_agent_setup", { scope });
  const offer = market.items.find((item) => item.id === "outro-mcp");
  await call("approve_marketplace_item", { id: offer.id, source: offer.source, version: offer.version, scope });
  expect(states(await call("set_package_items", { scope, key: "plugin:shadcn", on: ["skill:shadcn"] })))
    .toEqual({ ...off, "skill:shadcn": "on", "mcp:outro-mcp": "on" });
  expect((await call("get_agent_setup", { scope })).notice).toBeNull();
  expect((await call("get_agent_setup", { scope: own })).notice).toContain("padrão do shadcn/ui");
});

test("a damaged setup of the project makes Devin ask again", async ({ page }) => {
  const call = caller(page);
  await configureDevin(page, [finding(".devin/config.json", { hooks: 1 })]);
  await call("connect_toolkit");
  await call("approve_devin_repository", { hash: "one" });
  expect(await call("acp_connect", { mode: "code" })).toMatchObject({ connected: true });
  await page.evaluate(() => { window.projectToolkit.damaged = true; });
  expect(await call("acp_connect", { mode: "code" })).toContain("Este repositório configura o Devin");
  // The answer is kept, and is a change like the others.
  await call("approve_devin_repository", { hash: "one" });
  expect(await call("get_agent_setup", { scope })).toMatchObject({ notice: null, connected: false });
  expect(await call("acp_connect", { mode: "code" })).toMatchObject({ connected: true });
});
