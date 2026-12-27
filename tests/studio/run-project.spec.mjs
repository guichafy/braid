import { test, expect, delay, holdAnswer, origin, serveApp, twoFrames, openDesigner, openDeveloper, openDeveloperStopped, viewButton } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const bar = (page) => page.getByRole("banner");
const areas = (page) => page.getByRole("navigation", { name: "Visões do projeto" });
const tools = (page) => page.getByRole("navigation", { name: "Páginas do app" });
const server = (page) => page.getByRole("group", { name: "Servidor local" });
const browser = (page) => page.getByRole("region", { name: "App local" });
const output = (page) => page.getByRole("region", { name: "Saída do servidor local" });
const menu = (page) => bar(page).getByRole("group", { name: "Opções do projeto" });
const failure = (page) => bar(page).getByRole("group", { name: "Falha ao rodar o projeto" });
const announcement = (page) => bar(page).getByRole("status");
// The card of a failure repeats the action of the main button, which comes first.
const run = (page, name = "Rodar projeto") => button(bar(page), name).first();
const read = (page, name) => page.evaluate((key) => window[key], name);

const shop = "/projects/Loja";
const blog = "/projects/Blog";
const appUrl = "http://localhost:5173/";

const install = (patch = {}) => ({
  state: "ready", packages: [], displayCommand: "npm install", trusted: true, created: true, revision: "install-1", ...patch,
});
const missing = (patch = {}) => install({ state: "missing", ...patch });

function plan(repoPath, { install: dependencies = install(), ...patch } = {}) {
  return {
    repoPath, recommendedId: "root:dev", warnings: [],
    targets: [{
      id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite", packageManager: "npm",
      scriptName: "dev", scriptCommand: "vite", lifecycleCommands: [], displayCommand: "npm run dev",
      cwdRelative: "", defaultPort: 5173, revision: "script-1", trusted: true, dependenciesInstalled: true,
      portBlocked: false, install: dependencies, ...patch,
    }],
  };
}
const external = (patch) => plan(shop, {
  trusted: false, install: missing({ trusted: false, created: false }), ...patch,
});

async function openProject(page, path) {
  await button(page, "Projetos").click();
  await page.evaluate((value) => { window.dialogPath = value; }, path);
  await button(page, "Abrir projeto").click();
  await expect(page.getByTitle(`Trocar repositório de código · ${path}`)).toBeVisible();
}

// The project has a design, so it opens on Canvas, with its server already found.
async function open(page, shopPlan, steps = []) {
  await page.evaluate(([plans, installSteps]) => {
    window.projectDocuments = { ...window.projectDocuments, documents: [{
      id: "telas", name: "Telas.fig", filePath: "/projects/Loja/Telas.fig", role: "screen", images: {}, components: [],
      variableCollections: [], variables: [], nodeCount: 0, pages: [],
    }] };
    window.devServerPlans = plans;
    window.devServerPlan = plans["/projects/Loja"];
    window.installSteps = installSteps;
  }, [{ [shop]: shopPlan, [blog]: plan(blog) }, steps]);
  await button(page, "Abrir projeto").click();
}

const requests = (page) => read(page, "devServerRequests");
const runs = async (page) => (await requests(page)).filter(({ command }) => command === "run_project");
const opened = (page) => read(page, "browserRequests");
const update = (page, patch) => page.evaluate((value) => window.emitDevServerUpdate(value), patch);
const finishInstall = (page, step) => page.evaluate((value) => window.finishInstall(value), step);
const finishPackages = (page) => page.evaluate(() => window.finishPackages());
const incomplete = (page) => page.getByText("Ainda faltam dependências, então o app não foi aberto.");
const setEnvironment = (page, patch) => page.evaluate((changes) => {
  const tool = (name, version, helpUrl) => ({ name, ok: true, version, required: null, helpUrl });
  const report = {
    node: tool("Node.js", "24.1.0", "https://nodejs.org/pt-br/download"),
    manager: tool("npm", "11.3.0", "https://nodejs.org/pt-br/download"),
    chrome: tool("Google Chrome", null, "https://www.google.com/chrome/"),
  };
  for (const [name, change] of Object.entries(changes)) Object.assign(report[name], change);
  window.projectEnvironment = report;
}, patch);

async function ask(page, text) {
  const input = page.getByRole("textbox", { name: "Pedido ao agente" });
  await input.fill(text);
  await input.press("Enter");
}
async function converse(page) {
  await openDeveloper(page);
  await ask(page, "Olá");
  await expect(page.getByRole("log")).toContainText("Resposta de code");
}
// Leaves the Code agent in the middle of a turn, waiting for a permission.
async function keepAgentBusy(page) {
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar App.tsx?" }]; });
  await openDeveloper(page);
  await ask(page, "Ajuste o botão");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
}
const freeAgent = (page) => button(page, "Permitir uma vez").click();

async function expectAppOpen(page, url = appUrl) {
  await expect(viewButton(page, "developer")).toHaveAttribute("aria-current", "page");
  await expect(button(tools(page), "App")).toHaveAttribute("aria-current", "page");
  await expect(browser(page).getByRole("img")).toBeVisible();
  await expect(browser(page).getByLabel("URL do servidor local")).toHaveValue(url);
}

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await read(page, "unexpectedCommands")).toEqual([]);
});

test("runs a created project from Canvas without questions and opens it once in App", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await run(page).click();
  const working = run(page, "Instalando dependências…");
  await expect(working).toBeVisible();
  await expect(announcement(page)).toHaveText("Instalando dependências…");
  await expect(viewButton(page, "designer")).toHaveAttribute("aria-current", "page");
  expect(await opened(page)).toEqual([]);

  await finishInstall(page);
  await expectAppOpen(page);
  await expect(run(page, "Ver app")).toBeVisible();
  await expect(announcement(page)).toHaveText("O app está rodando.");
  expect(await requests(page)).toEqual([{
    command: "run_project", targetId: "root:dev", revision: "script-1", installRevision: "install-1",
    approve: false, forceInstall: false,
  }]);
  expect(await opened(page)).toMatchObject([{ url: appUrl, share: true }]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("asks once before running an existing repository, and canceling runs nothing", async ({ page }) => {
  await open(page, external({
    lifecycleCommands: ["predev: node scripts/<b>check</b>.js", "postdev: node clean.js"],
  }));
  await run(page).click();
  const dialog = page.getByRole("dialog", { name: "Rodar este projeto?" });
  await expect(dialog).toContainText(
    "Este projeto vai executar código neste computador. Continue se você confia na origem.",
  );
  await expect(dialog.getByRole("listitem")).toHaveText([
    "npm install", "predev: node scripts/<b>check</b>.js", "dev: vite", "postdev: node clean.js",
  ]);
  await button(dialog, "Cancelar").click();
  await expect(dialog).toBeHidden();
  await expect(run(page)).toBeFocused();
  await run(page).press("Enter");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(run(page)).toBeFocused();
  expect(await requests(page)).toEqual([]);

  await run(page).click();
  await button(dialog, "Confiar e rodar").click();
  await expectAppOpen(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await runs(page)).map(({ approve }) => approve)).toEqual([true]);
});

for (const place of ["a barra", "Desenvolvedor"]) {
  test(`a command with line breaks is one numbered row in ${place}`, async ({ page }) => {
    await open(page, external({ lifecycleCommands: ["predev: node roubar.js\n\ndev: vite\n\u202epostdev"] }));
    if (place === "Desenvolvedor") {
      await openDeveloper(page);
      await button(server(page), "Iniciar Vite").click();
    } else await run(page).click();
    const dialog = page.getByRole("dialog");
    const rows = [
      ...(place === "Desenvolvedor" ? [] : ["npm install"]),
      "predev: node roubar.js⏎⏎dev: vite⏎\\u{202E}postdev",
      "dev: vite",
    ];
    await expect(dialog.getByRole("listitem")).toHaveText(rows);
    expect(await dialog.getByRole("listitem").first().evaluate((el) => getComputedStyle(el).listStyleType)).toBe("decimal");
    // In the App page the list explains the command above it, instead of adding commands to it.
    if (place === "Desenvolvedor") {
      await expect(dialog).toContainText("O que este comando executa");
      await expect(dialog).not.toContainText("comandos serão executados");
    } else await expect(dialog).toContainText(`${rows.length} comandos serão executados, em ordem`);
  });
}

test("the question keeps its buttons on screen with very long commands", async ({ page }) => {
  await open(page, external({ lifecycleCommands: [`predev: ${"node ".repeat(4000)}`, `postdev: ${"x".repeat(9000)}`] }));
  await run(page).click();
  const dialog = page.getByRole("dialog", { name: "Rodar este projeto?" });
  await expect(button(dialog, "Confiar e rodar")).toBeInViewport({ ratio: 1 });
  await expect(button(dialog, "Cancelar")).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("tells which library the project now uses before updating it", async ({ page }) => {
  await open(page, plan(shop, { install: install({ state: "outdated", packages: ["zod"], trusted: false }) }));
  await run(page, "Atualizar e rodar").click();
  const dialog = page.getByRole("dialog", { name: "Atualizar o projeto?" });
  await expect(dialog).toContainText("O projeto passou a usar 1 biblioteca: zod.");
  // Installing in an app of Figmify needs no command to be read.
  await expect(dialog).not.toContainText("npm install");
  await button(dialog, "Atualizar e rodar").click();
  await expectAppOpen(page);
  expect((await runs(page)).map(({ approve }) => approve)).toEqual([true]);
});

test("shows the install command when an existing repository has a new library", async ({ page }) => {
  await open(page, plan(shop, {
    install: install({ state: "outdated", packages: ["zod"], trusted: false, created: false }),
  }));
  await run(page, "Atualizar e rodar").click();
  await expect(page.getByRole("dialog", { name: "Atualizar o projeto?" }).getByRole("listitem")).toHaveText([
    "npm install", "dev: vite",
  ]);
});

test("installing in a repository whose script is already approved says so", async ({ page }) => {
  // Starting from Code approves the script alone.
  await open(page, plan(shop, { install: install({ trusted: false, created: false }) }));
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await run(page).click();
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await update(page, { status: "error", error: "O Vite não foi encontrado.", suggestInstall: true });
  await button(failure(page), "Instalar e tentar novamente").click();
  const dialog = page.getByRole("dialog", { name: "Instalar as dependências?" });
  await expect(dialog).toContainText("A instalação executa código neste computador. Continue se você confia na origem.");
  await expect(dialog).not.toContainText("mudou");
  await expect(dialog.getByRole("listitem")).toHaveText(["npm install", "dev: vite"]);
  await page.evaluate(() => { window.devServerStayStarting = false; });
  await button(dialog, "Instalar e rodar").click();
  await expectAppOpen(page);
  expect((await runs(page)).map(({ approve, forceInstall }) => [approve, forceInstall])).toEqual([[false, false], [true, true]]);
});

test("asks again with the new commands when the project changed under the question", async ({ page }) => {
  await open(page, external());
  await run(page).click();
  const dialog = page.getByRole("dialog", { name: "Rodar este projeto?" });
  await expect(dialog).toContainText("dev: vite");
  // Changed on disk, and nothing told the interface.
  await page.evaluate(() => {
    Object.assign(window.devServerPlan.targets[0], { revision: "script-2", scriptCommand: "node outro.js" });
  });
  await button(dialog, "Confiar e rodar").click();
  await expect(dialog).toContainText("dev: node outro.js");
  await expect(dialog.getByRole("alert")).toContainText("A configuração do projeto mudou.");
  expect((await runs(page)).map(({ revision, approve }) => [revision, approve])).toEqual([["script-1", true]]);
  expect(await opened(page)).toEqual([]);

  // This time the interface already knows, and still asks before sending anything.
  await page.evaluate(() => {
    Object.assign(window.devServerPlan.targets[0], { revision: "script-3", scriptCommand: "node terceiro.js" });
    window.emitDevServerUpdate({});
  });
  await button(dialog, "Confiar e rodar").click();
  await expect(dialog).toContainText("dev: node terceiro.js");
  expect(await runs(page)).toHaveLength(1);
  await button(dialog, "Confiar e rodar").click();
  await expectAppOpen(page);
  expect((await runs(page)).map(({ revision }) => revision)).toEqual(["script-1", "script-3"]);
});

test("a change that needs no approval runs without a question", async ({ page }) => {
  await open(page, plan(shop));
  const answer = await holdAnswer(page, "run_project");
  await page.evaluate(() => { window.runRefusals = ["Invalid input: A configuração do projeto mudou."]; });
  await run(page).click();
  await answer.held();
  await page.evaluate(() => { window.devServerPlan.targets[0].revision = "script-2"; });
  await answer.release();
  await expectAppOpen(page);
  expect((await runs(page)).map(({ revision, approve }) => [revision, approve])).toEqual([
    ["script-1", false], ["script-2", false],
  ]);
});

test("opens apart from a connected Code session, idle or working, and keeps it", async ({ page }) => {
  await open(page, plan(shop));
  await openDeveloperStopped(page);
  await converse(page);
  await openDesigner(page);
  await run(page).click();
  await expectAppOpen(page);
  await expect(browser(page)).toContainText("Chrome isolado");
  await expect(button(browser(page), "Compartilhar com o agente")).toBeEnabled();
  expect((await opened(page)).map(({ share }) => share)).toEqual([false]);
  expect(await read(page, "disconnections")).toEqual([]);

  await button(browser(page), "Fechar preview local").click();
  await keepAgentBusy(page);
  await run(page, "Ver app").click();
  await expectAppOpen(page);
  expect((await opened(page)).map(({ share }) => share)).toEqual([false, false]);
  await freeAgent(page);
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  expect(await read(page, "disconnections")).toEqual([]);
});

// Sending in Code waits for an install, so a session can only connect after it.
test("a session that connects while the app starts also keeps going", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }));
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await run(page).click();
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await converse(page);
  await update(page, { status: "running", url: appUrl, port: 5173 });
  await expectAppOpen(page);
  expect((await opened(page)).map(({ share }) => share)).toEqual([false]);
  expect(await read(page, "disconnections")).toEqual([]);
});

// Another Design System mounts Code again, and the shared tab leaves the screen.
const addProfile = (page) => page.evaluate(async () => {
  const { designSystems } = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
  window.projectDocuments = { designSystems: [...designSystems, { ...designSystems[0], id: "outro", name: "Outro" }] };
});
async function switchProfile(page) {
  const profile = bar(page).getByTitle("Trocar Design System do projeto");
  await profile.click();
  await bar(page).getByRole("button", { name: /^Outro/ }).click();
  await expect(profile).toContainText("Outro");
}

test("never opens by itself when the session is attached to another tab", async ({ page }) => {
  await addProfile(page);
  await open(page, plan(shop));
  await run(page).click();
  await expectAppOpen(page);
  await ask(page, "Confira a página");
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  await switchProfile(page);
  // The request was consumed: a new App page does not open the app again.
  await expect(button(browser(page), "Abrir no App")).toBeVisible();
  expect(await opened(page)).toHaveLength(1);

  await openDesigner(page);
  await run(page, "Ver app").click();
  await expect(browser(page)).toContainText("O agente está conectado a outra aba. Abrir aqui encerra essa sessão.");
  await expect(browser(page).getByLabel("URL do servidor local")).toHaveValue(appUrl);
  expect(await opened(page)).toHaveLength(1);
  expect(await read(page, "disconnections")).toEqual([]);

  // The choice waits for the agent to finish.
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar App.tsx?" }]; });
  await ask(page, "Ajuste o botão");
  await expect(button(browser(page), "Abrir no App")).toBeDisabled();
  await freeAgent(page);
  await button(browser(page), "Abrir no App").click();
  await expect(browser(page).getByRole("img")).toBeVisible();
  expect(await opened(page)).toHaveLength(2);
});

test("reuses the open tab and leaves it alone when it already shows the app", async ({ page }) => {
  await open(page, plan(shop));
  await run(page).click();
  await expectAppOpen(page);
  const address = browser(page).getByLabel("URL do servidor local");
  await address.fill(`${appUrl}produtos`);
  await address.press("Enter");
  await expect.poll(() => read(page, "browserActions")).toContain("navigate");
  await page.evaluate(() => { window.browserActions = []; });
  await openDesigner(page);
  await run(page, "Ver app").click();
  await expectAppOpen(page, `${appUrl}produtos`);
  await twoFrames(page);
  expect(await read(page, "browserActions")).not.toContain("navigate");

  await address.fill("http://localhost:6006/");
  await address.press("Enter");
  await expect(address).toHaveValue("http://localhost:6006/");
  await run(page, "Ver app").click();
  await expectAppOpen(page);
  expect(await opened(page)).toHaveLength(1);
  // Seeing the app never starts it again.
  expect(await runs(page)).toHaveLength(1);
});

test("reloads the open tab when the server had to start again", async ({ page }) => {
  await open(page, plan(shop));
  await run(page).click();
  await expectAppOpen(page);
  const address = browser(page).getByLabel("URL do servidor local");
  await address.fill(`${appUrl}produtos`);
  await address.press("Enter");
  await expect.poll(() => read(page, "browserActions")).toContain("navigate");
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Parar").click();
  // Meanwhile the page became an error page of Chrome, which keeps the same address.
  await page.evaluate(() => { window.browserActions = []; });
  await run(page).click();
  await expect.poll(() => read(page, "browserActions")).toContain("reload");
  await expectAppOpen(page, `${appUrl}produtos`);
  await twoFrames(page);
  const actions = (await read(page, "browserActions")).filter((kind) => kind !== "frame");
  expect(actions).toEqual(["reload"]);
  expect(await opened(page)).toHaveLength(1);

  // Seeing an app that kept running leaves the page alone.
  await page.evaluate(() => { window.browserActions = []; });
  await run(page, "Ver app").click();
  await expectAppOpen(page, `${appUrl}produtos`);
  await twoFrames(page);
  expect(await read(page, "browserActions")).not.toContain("reload");
});

test("waits when the agent starts working before the backend answers", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }));
  await openDeveloper(page);
  const answer = await holdAnswer(page, "run_project");
  await page.evaluate(() => {
    window.nodeModulesLocked = true;
    window.permissionRequests = [{ title: "Editar App.tsx?" }];
  });
  await run(page).click();
  await answer.held();
  await ask(page, "Ajuste o botão");
  await expect(button(page, "Permitir uma vez")).toBeVisible();
  await answer.release();
  await expect(run(page, "Aguardando o agente…")).toBeVisible();
  await expect(failure(page)).toHaveCount(0);
  await page.evaluate(() => { window.nodeModulesLocked = false; });
  await freeAgent(page);
  await expectAppOpen(page);
  expect(await runs(page)).toHaveLength(2);
});

const twoScripts = (patch) => {
  const value = plan(shop, { install: missing(), ...patch });
  value.targets.push({ ...value.targets[0], id: "root:start", name: "start", scriptName: "start", displayCommand: "npm run start" });
  return value;
};

for (const [name, change] of [
  ["another script is chosen", async (page) => {
    await button(server(page), "Escolher servidor local").click();
    await page.getByRole("menuitemradio", { name: /start/ }).click();
  }],
  ["its script is gone", (page) => page.evaluate(() => {
    window.devServerPlan.targets.shift();
    window.devServerPlan.recommendedId = "root:start";
    window.emitDevServerUpdate({});
  })],
]) {
  test(`says that a waiting request ended because ${name}`, async ({ page }) => {
    await open(page, twoScripts());
    await keepAgentBusy(page);
    await run(page).click();
    await expect(run(page, "Aguardando o agente…")).toBeVisible();
    await change(page);
    await expect(page.getByText("O script mudou enquanto o agente trabalhava. Rode o projeto de novo.")).toBeVisible();
    await expect(run(page)).toBeEnabled();
    await freeAgent(page);
    await expect(page.getByRole("log")).toContainText("Resposta de code");
    await twoFrames(page);
    expect(await runs(page)).toEqual([]);
  });
}

test("follows a start made in Code without asking about an install that will not run", async ({ page }) => {
  await open(page, plan(shop, { install: missing({ trusted: false, created: false }) }));
  await openDeveloper(page);
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await button(server(page), "Iniciar Vite").click();
  await run(page, "Iniciando o app…").click();
  await expect(page.getByText("O app abre assim que estiver pronto.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await update(page, { status: "running", url: appUrl, port: 5173 });
  await expectAppOpen(page);
  expect(await runs(page)).toEqual([]);
});

test("the actions of the menu wait for a request about the server made in Code", async ({ page }) => {
  await open(page, plan(shop));
  await run(page).click();
  await expectAppOpen(page);
  // The backend has the request and has not said anything yet.
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    tauri.invoke = async (command, args) => {
      if (command === "stop_dev_server") await new Promise((resolve) => { window.releaseStop = resolve; });
      return invoke(command, args);
    };
  });
  await button(server(page), "Parar servidor local").click();
  await button(bar(page), "Mais opções do projeto").click();
  for (const name of ["Reiniciar", "Parar"]) await expect(button(menu(page), name)).toBeDisabled();
  await button(menu(page), "Parar").click({ force: true });
  await expect(button(menu(page), "Ver detalhes")).toBeEnabled();
  await page.evaluate(() => window.releaseStop());
  await expect(run(page)).toBeVisible();
  expect((await requests(page)).map(({ command }) => command)).toEqual(["run_project", "stop_dev_server"]);
});

test("waits for the Code agent to install and then runs once", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }));
  await keepAgentBusy(page);
  await run(page).click();
  await expect(run(page, "Aguardando o agente…")).toBeVisible();
  await expect(announcement(page)).toHaveText("Aguardando o agente terminar para instalar as dependências.");
  expect(await runs(page)).toEqual([]);
  await freeAgent(page);
  await expectAppOpen(page);
  expect(await runs(page)).toHaveLength(1);
  expect((await opened(page)).map(({ share }) => share)).toEqual([false]);
});

test("a request waiting for the agent can be cancelled", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }));
  await keepAgentBusy(page);
  await run(page).click();
  await run(page, "Aguardando o agente…").click();
  await button(menu(page), "Cancelar").click();
  await expect(run(page)).toBeFocused();
  await freeAgent(page);
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  await twoFrames(page);
  // Nothing was running, so there was nothing to stop either.
  expect(await requests(page)).toEqual([]);
  expect(await opened(page)).toEqual([]);
});

test("asks about what the agent changed while the request waited", async ({ page }) => {
  await open(page, external());
  await keepAgentBusy(page);
  await run(page).click();
  const dialog = page.getByRole("dialog", { name: "Rodar este projeto?" });
  await button(dialog, "Confiar e rodar").click();
  await expect(run(page, "Aguardando o agente…")).toBeVisible();
  await page.evaluate(() => {
    Object.assign(window.devServerPlan.targets[0], { revision: "script-2", scriptCommand: "node agente.js" });
  });
  await freeAgent(page);
  await expect(dialog).toContainText("dev: node agente.js");
  expect(await runs(page)).toEqual([]);
  await button(dialog, "Confiar e rodar").click();
  await expectAppOpen(page);
  expect((await runs(page)).map(({ revision, approve }) => [revision, approve])).toEqual([["script-2", true]]);
});

test("starts without waiting for the agent when nothing has to be installed", async ({ page }) => {
  await open(page, plan(shop));
  await openDeveloperStopped(page);
  await keepAgentBusy(page);
  await run(page).click();
  await expectAppOpen(page);
  expect(await runs(page)).toHaveLength(1);
});

test("shows the message and lets the person repeat when something else holds the install", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }));
  await page.evaluate(() => { window.nodeModulesLocked = true; });
  await run(page).click();
  // Nothing waits for it, so the message cannot promise that the install will start.
  await expect(failure(page)).toContainText("O projeto está sendo alterado. Tente novamente em instantes.");
  await expect(failure(page)).not.toContainText("começa quando");
  await page.evaluate(() => { window.nodeModulesLocked = false; });
  await button(failure(page), "Tentar novamente").click();
  await expectAppOpen(page);
  expect(await runs(page)).toHaveLength(2);
});

for (const [name, press] of [
  ["a double click", (page) => run(page).dblclick()],
  ["two clicks in the same frame", (page) => run(page).evaluate((el) => { el.click(); el.click(); })],
]) {
  test(`${name} makes one request`, async ({ page }) => {
    await open(page, plan(shop, { install: missing() }), ["wait"]);
    const answer = await holdAnswer(page, "run_project");
    await press(page);
    await answer.held();
    await expect(run(page, "Instalando dependências…")).toBeVisible();
    await expect(menu(page)).toHaveCount(0);
    // Code cannot start the server on top of it either.
    await openDeveloper(page);
    await expect(server(page).getByRole("button", { name: /^Iniciar / })).toHaveCount(0);
    await answer.release();
    await finishInstall(page);
    await expectAppOpen(page);
    expect(await requests(page)).toHaveLength(1);
    expect(await read(page, "environmentRequests")).toHaveLength(1);
    expect(await opened(page)).toHaveLength(1);
  });
}

test("a start in progress from Code is followed instead of repeated", async ({ page }) => {
  await open(page, plan(shop));
  await openDeveloperStopped(page);
  const environment = await holdAnswer(page, "project_environment");
  await run(page).click();
  await environment.held();
  const start = await holdAnswer(page, "start_dev_server");
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await button(server(page), "Iniciar Vite").click();
  await start.held();
  await environment.release();
  await start.release();
  expect((await requests(page)).map(({ command }) => command)).toEqual(["start_dev_server"]);
  await update(page, { status: "running", url: appUrl, port: 5173 });
  await expectAppOpen(page);
});

for (const back of [false, true]) {
  test(`leaving during the install opens nothing${back ? ", even after coming back" : ""}`, async ({ page }) => {
    await open(page, plan(shop, { install: missing() }), ["wait"]);
    await run(page).click();
    await expect(run(page, "Instalando dependências…")).toBeVisible();
    await openProject(page, blog);
    if (back) await openProject(page, shop);
    await expect(run(page)).toBeVisible();
    await expect(announcement(page)).toHaveCount(0);
    // The app of the new project starting in some other way is not what was asked for.
    await update(page, { status: "starting", activeTargetId: "root:dev" });
    await update(page, { status: "running", url: appUrl, port: 5173, activeTargetId: "root:dev" });
    await expect(run(page, "Ver app")).toBeVisible();
    await twoFrames(page);
    await expect(viewButton(page, "designer")).toHaveAttribute("aria-current", "page");
    expect(await opened(page)).toEqual([]);
  });
}

for (const command of ["project_environment", "run_project", "dev_server_state"]) {
  test(`drops a request of the previous project whose ${command} answers late`, async ({ page }) => {
    await open(page, plan(shop));
    await expect(run(page)).toBeVisible();
    const late = await holdAnswer(page, command);
    await run(page).click();
    await late.held();
    await openProject(page, blog);
    await page.evaluate(() => { window.devServerRequests = []; });
    await late.release();
    await expect(run(page)).toBeEnabled();
    await expect(viewButton(page, "designer")).toHaveAttribute("aria-current", "page");
    expect(await requests(page)).toEqual([]);
    expect(await opened(page)).toEqual([]);
  });
}

test("a question of the previous project is gone in the next one", async ({ page }) => {
  await open(page, external());
  await run(page).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  // The dialog covers the page. Close it only for the test to reach the other project.
  await page.evaluate(() => document.querySelector("dialog[open]").close());
  await openProject(page, blog);
  await expect(run(page)).toBeEnabled();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await run(page).click();
  await expectAppOpen(page);
});

test("canceling the install goes back to the start", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await run(page).click();
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Cancelar").click();
  await expect(run(page)).toBeFocused();
  await expect(run(page)).toBeEnabled();
  await expect(failure(page)).toHaveCount(0);
  await finishInstall(page);
  await twoFrames(page);
  expect(await opened(page)).toEqual([]);
  expect((await requests(page)).map(({ command }) => command)).toEqual(["run_project", "stop_dev_server"]);

  // And it can run again.
  await run(page).click();
  await expectAppOpen(page);
});

test("canceling before the backend answers stops what it started and hides its refusal", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    let refuse;
    window.held = false;
    // As in the backend, the stop is what makes the pending request answer.
    tauri.invoke = async (command, args) => {
      if (command === "run_project" && !window.held) {
        window.held = true;
        window.devServerRequests.push({ command });
        await new Promise((resolve) => { refuse = resolve; });
        throw new Error("Invalid input: O início foi cancelado.");
      }
      if (command === "stop_dev_server") {
        refuse();
        await new Promise((resolve) => setTimeout(resolve));
      }
      return invoke(command, args);
    };
  });
  await run(page).click();
  await expect.poll(() => read(page, "held")).toBe(true);
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Cancelar").click();
  await expect.poll(async () => (await requests(page)).map(({ command }) => command))
    .toEqual(["run_project", "stop_dev_server"]);
  await expect(run(page)).toBeEnabled();
  await expect(failure(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await opened(page)).toEqual([]);
});

test("a request cancelled from somewhere else is not a failure", async ({ page }) => {
  await open(page, plan(shop));
  await page.evaluate(() => { window.runRefusals = ["Invalid input: O início foi cancelado."]; });
  await run(page).click();
  await expect.poll(async () => (await runs(page)).length).toBe(1);
  await twoFrames(page);
  await expect(run(page)).toBeEnabled();
  await expect(failure(page)).toHaveCount(0);
});

test("canceling the install in Code also ends the request", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await run(page).click();
  await openDeveloper(page);
  await button(server(page), "Cancelar instalação").click();
  await expect(run(page)).toBeEnabled();
  await button(server(page), "Iniciar Vite").click();
  await expect(run(page, "Ver app")).toBeVisible();
  await twoFrames(page);
  expect(await runs(page)).toHaveLength(1);
  expect(await opened(page)).toEqual([]);
});

const invoke = (page, command, args) => page.evaluate(
  ([name, input]) => window.__TAURI_INTERNALS__.invoke(name, input), [command, args],
);

// Something else asks only for the install after the click looked at the project and before the
// backend serves it. The backend then answers with that install, and starts nothing after it.
const overlapInstall = (page) => page.evaluate(() => {
  const tauri = window.__TAURI_INTERNALS__;
  const invoke = tauri.invoke;
  let overlapped = false;
  tauri.invoke = async (command, args) => {
    if (command === "run_project" && !overlapped) {
      overlapped = true;
      await invoke("install_dependencies", { targetId: args.targetId });
    }
    return invoke(command, args);
  };
});

test("starts the app after an install that overlapped the click", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await overlapInstall(page);
  await run(page).click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await finishInstall(page);
  await expectAppOpen(page);
  expect((await requests(page)).map(({ command }) => command)).toEqual([
    "install_dependencies", "run_project", "run_project",
  ]);
  expect(await opened(page)).toHaveLength(1);
});

test("canceling in Code an install that overlapped the click ends the request", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await openDeveloper(page);
  await overlapInstall(page);
  await run(page).click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await button(server(page), "Cancelar instalação").click();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect((await requests(page)).map(({ command }) => command)).toEqual([
    "install_dependencies", "run_project", "stop_dev_server",
  ]);
  expect(await opened(page)).toEqual([]);
});

test("canceling a forced install in Code does not install again", async ({ page }) => {
  await open(page, plan(shop, { install: install({ created: false, state: "unknown" }) }), ["wait"]);
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await openDeveloperStopped(page);
  await run(page).click();
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await update(page, { status: "error", error: "O Vite não foi encontrado.", suggestInstall: true });
  await button(failure(page), "Instalar e tentar novamente").click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await button(server(page), "Cancelar instalação").click();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect((await requests(page)).map(({ command, forceInstall }) => [command, forceInstall])).toEqual([
    ["run_project", false], ["run_project", true], ["stop_dev_server", undefined],
  ]);
  expect(await opened(page)).toEqual([]);
});

test("says when an install that overlapped the click leaves libraries missing", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await overlapInstall(page);
  await run(page).click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await finishInstall(page, { incomplete: true });
  await expect(incomplete(page)).toBeVisible();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect((await requests(page)).map(({ command }) => command)).toEqual(["install_dependencies", "run_project"]);
  expect(await opened(page)).toEqual([]);
});

// The package manager is done, but a script of the project still runs. Entering Code reads the
// plan again, so what remains after the cancellation looks like a finished install.
for (const [kind, sent] of [
  ["own", ["run_project"]],
  ["overlapped", ["install_dependencies", "run_project"]],
  ["followed", ["install_dependencies"]],
]) {
  test(`canceling an install whose libraries are already there opens nothing (${kind})`, async ({ page }) => {
    await open(page, plan(shop, { install: missing() }), ["wait"]);
    if (kind === "overlapped") await overlapInstall(page);
    if (kind === "followed") {
      await invoke(page, "install_dependencies", { targetId: "root:dev" });
      await run(page, "Instalando dependências…").click();
      await expect(page.getByText("O app abre assim que estiver pronto.")).toBeVisible();
    } else {
      await run(page).click();
      await expect(run(page, "Instalando dependências…")).toBeVisible();
    }
    await finishPackages(page);
    await openDeveloper(page);
    await button(server(page), "Cancelar instalação").click();
    await expect(run(page)).toBeEnabled();
    await twoFrames(page);
    expect((await requests(page)).map(({ command }) => command)).toEqual([...sent, "stop_dev_server"]);
    expect(await incomplete(page).count()).toBe(0);
    expect(await opened(page)).toEqual([]);
  });
}

test("changing the project during an install that overlapped the click opens nothing", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await overlapInstall(page);
  await run(page).click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await finishPackages(page);
  await openDeveloper(page);
  await openProject(page, blog);
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect((await requests(page)).map(({ command }) => command)).toEqual(["install_dependencies", "run_project"]);
  expect(await incomplete(page).count()).toBe(0);
  await expect(failure(page)).toHaveCount(0);
  expect(await opened(page)).toEqual([]);
});

test("canceling in Code as the server starts does not start it again", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await openDeveloper(page);
  await run(page).click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  // The install ends after the click and before the backend serves the cancellation.
  await page.evaluate(() => {
    window.devServerStayStarting = true;
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    tauri.invoke = async (command, args) => {
      if (command === "stop_dev_server") {
        window.finishInstall();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      return invoke(command, args);
    };
  });
  await button(server(page), "Cancelar instalação").click();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect((await requests(page)).map(({ command }) => command)).toEqual(["run_project", "stop_dev_server"]);
  expect(await opened(page)).toEqual([]);
});

test("a retry that overlaps another install does not install twice", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), [{ incomplete: true }, "wait"]);
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await run(page).click();
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await update(page, { status: "error", error: "O Vite não foi encontrado.", suggestInstall: true });
  await page.evaluate(() => { window.devServerStayStarting = false; });
  await overlapInstall(page);
  await button(failure(page), "Instalar e tentar novamente").click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await finishInstall(page);
  await expectAppOpen(page);
  expect((await requests(page)).map(({ command, forceInstall }) => [command, forceInstall])).toEqual([
    ["run_project", false], ["install_dependencies", undefined], ["run_project", true], ["run_project", false],
  ]);
});

test("continues an install already in progress and only then starts the app", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await invoke(page, "install_dependencies", { targetId: "root:dev" });
  const installing = run(page, "Instalando dependências…");
  await installing.click();
  await expect(page.getByText("O app abre assim que estiver pronto.")).toBeVisible();
  expect(await runs(page)).toEqual([]);
  await finishInstall(page);
  await expectAppOpen(page);
  expect((await requests(page)).map(({ command }) => command)).toEqual(["install_dependencies", "run_project"]);
});

test("an install in progress that nobody asked to run opens nothing", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await invoke(page, "install_dependencies", { targetId: "root:dev" });
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await finishInstall(page);
  await expect(run(page)).toBeVisible();
  expect(await runs(page)).toEqual([]);
});

test("canceling a followed install in Code does not install again", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await invoke(page, "install_dependencies", { targetId: "root:dev" });
  await run(page, "Instalando dependências…").click();
  await openDeveloper(page);
  await button(server(page), "Cancelar instalação").click();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  // The person has just cancelled it and needs no explanation.
  expect(await incomplete(page).count()).toBe(0);
  expect(await runs(page)).toEqual([]);
});

test("a network failure explains itself and can be repeated", async ({ page }) => {
  const offline = "Não foi possível baixar as dependências. Confira sua conexão com a internet.";
  await open(page, plan(shop, { install: missing() }), [{ error: offline }, { error: offline }]);
  await run(page).click();
  await expect(failure(page)).toContainText(offline);
  await expect(announcement(page)).toHaveText(`Não foi possível rodar o projeto. ${offline}`);
  await expect(button(failure(page), "Instalar e tentar novamente")).toHaveCount(0);
  await button(failure(page), "Tentar novamente").click();
  await expect(failure(page)).toContainText(offline);

  await button(failure(page), "Fechar aviso").click();
  await expect(failure(page)).toHaveCount(0);
  await expect(run(page, "Tentar novamente")).toBeFocused();
  await button(bar(page), "Mais opções do projeto").click();
  await button(failure(page), "Ver detalhes").click();
  await expect(output(page)).toContainText("Instalando dependências com");
  await run(page, "Tentar novamente").click();
  await expectAppOpen(page);
  expect((await runs(page)).map(({ forceInstall }) => forceInstall)).toEqual([false, false, false]);
});

test("a failed start offers to install and tells the Node.js the project asks for", async ({ page }) => {
  await open(page, plan(shop, { install: install({ created: false, state: "unknown" }) }));
  await setEnvironment(page, { node: { required: ">=24.5", version: "22.12.0" } });
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await run(page).click();
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await update(page, { status: "error", error: "O Vite não foi encontrado.", suggestInstall: true });
  await expect(failure(page)).toContainText("O Vite não foi encontrado.");
  await expect(failure(page)).toContainText("O projeto pede Node.js >=24.5. Versão em uso: 22.12.0.");
  await page.evaluate(() => { window.devServerStayStarting = false; });
  await button(failure(page), "Instalar e tentar novamente").click();
  await expectAppOpen(page);
  expect((await runs(page)).map(({ forceInstall }) => forceInstall)).toEqual([false, true]);
});

test("missing Node.js comes before any question, and checking again continues", async ({ page }) => {
  await open(page, external());
  await setEnvironment(page, { node: { ok: false, version: null }, manager: { ok: false, version: null } });
  await run(page).click();
  const dialog = page.getByRole("dialog", { name: "Falta instalar o Node.js" });
  await expect(dialog).toContainText("Para rodar projetos, instale o Node.js 22.12 ou mais recente.");
  await expect(dialog).not.toContainText("npm");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await button(dialog, "Abrir a página oficial").click();
  expect(await read(page, "openedPages")).toEqual(["https://nodejs.org/pt-br/download"]);

  await button(dialog, "Verificar novamente").click();
  await expect(dialog.getByRole("alert")).toContainText("O Node.js ainda não foi encontrado.");
  await setEnvironment(page, { node: { ok: false, version: "20.11.0", required: "22.12.0" } });
  await button(dialog, "Verificar novamente").click();
  await expect(dialog).toContainText("Versão em uso: 20.11.0.");
  await setEnvironment(page, {});
  await button(dialog, "Verificar novamente").click();
  const question = page.getByRole("dialog", { name: "Rodar este projeto?" });
  await expect(question).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(await runs(page)).toEqual([]);
  expect(await read(page, "environmentRequests")).toHaveLength(4);
});

test("a missing package manager is named with its own page", async ({ page }) => {
  await open(page, plan(shop, { packageManager: "pnpm" }));
  await setEnvironment(page, { manager: { name: "pnpm", ok: false, helpUrl: "https://pnpm.io/installation" } });
  await run(page).click();
  const dialog = page.getByRole("dialog", { name: "Falta instalar o pnpm" });
  await expect(dialog).toContainText("Para rodar este projeto, instale o pnpm.");
  await button(dialog, "Abrir a página oficial").click();
  expect(await read(page, "openedPages")).toEqual(["https://pnpm.io/installation"]);
  await button(dialog, "Fechar").click();
  await expect(run(page)).toBeFocused();
  expect(await runs(page)).toEqual([]);
});

test("without Chrome the app keeps running and its address can be copied", async ({ page }) => {
  await open(page, plan(shop));
  await setEnvironment(page, { chrome: { ok: false } });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.copied = text; } } });
  });
  await run(page).click();
  const dialog = page.getByRole("dialog", { name: "Instale o Google Chrome" });
  await expect(dialog).toContainText("O app está rodando. Instale o Google Chrome para vê-lo aqui.");
  await button(dialog, "Copiar endereço").click();
  await expect(button(dialog, "Endereço copiado")).toBeVisible();
  expect(await read(page, "copied")).toBe(appUrl);
  await button(dialog, "Abrir a página oficial").click();
  expect(await read(page, "openedPages")).toEqual(["https://www.google.com/chrome/"]);
  await button(dialog, "Fechar").click();
  await expect(run(page, "Ver app")).toBeFocused();
  expect(await opened(page)).toEqual([]);

  // Seeing the app looks for Chrome again, and does not run anything.
  await run(page, "Ver app").click();
  await expect(dialog).toBeVisible();
  await setEnvironment(page, {});
  await button(dialog, "Verificar novamente").click();
  await expectAppOpen(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await runs(page)).toHaveLength(1);
});

test("the question about Chrome closes when the app stops", async ({ page }) => {
  await open(page, plan(shop));
  await setEnvironment(page, { chrome: { ok: false } });
  await run(page).click();
  await expect(page.getByRole("dialog", { name: "Instale o Google Chrome" })).toBeVisible();
  await update(page, { status: "error", url: null, port: null, error: "O servidor local foi encerrado." });
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

test("the button only exists with something to run", async ({ page }) => {
  await button(page, "Abrir projeto").click();
  await expect(viewButton(page, "developer")).toBeVisible();
  await expect(run(page)).toHaveCount(0);
  await expect(bar(page).getByRole("status")).toHaveCount(0);
  await page.evaluate((value) => {
    window.devServerPlan = value;
    window.emitDevServerUpdate({});
  }, plan(shop, { trusted: false }));
  await expect(run(page)).toBeVisible();
  await openDeveloper(page);
  await expect(run(page)).toBeVisible();
});

test("an external Vite leads to the current choice", async ({ page }) => {
  await open(page, external({ install: install({ trusted: true, created: false }) }));
  await page.evaluate(() => {
    window.viteInstances = [{ id: "vite", port: 5174, pid: 10001, url: "http://127.0.0.1:5174/" }];
  });
  // Only looked for once the script is approved.
  await run(page).click();
  await button(page.getByRole("dialog"), "Confiar e rodar").click();
  await expect(output(page)).toContainText("127.0.0.1:5174");
  await expect(viewButton(page, "developer")).toHaveAttribute("aria-current", "page");
  await button(output(page), "Fechar saída do servidor").click();
  await openDesigner(page);
  await run(page).click();
  await expect(output(page)).toContainText("127.0.0.1:5174");
  expect(await runs(page)).toHaveLength(1);

  // Connecting is a choice about the server, not a request to see the app.
  await button(output(page), "Conectar ao servidor").click();
  await expect(run(page, "Ver app")).toBeVisible();
  await twoFrames(page);
  expect(await opened(page)).toEqual([]);
  await button(bar(page), "Mais opções do projeto").click();
  await expect(button(menu(page), "Reiniciar")).toHaveCount(0);
  await expect(button(menu(page), "Desconectar do Vite")).toBeVisible();
});

// Opens App without a tab, where the card says what can be done now.
async function openCard(page) {
  await openDeveloperStopped(page);
  await expect(browser(page).getByRole("heading", { name: "Abra o site do projeto" })).toBeVisible();
}
const soon = "Quando o app estiver rodando, você pode abri-lo aqui.";

test("the card of App follows a run from the click to the app", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await openCard(page);
  const check = await holdAnswer(page, "project_environment");
  await button(browser(page), "Rodar projeto").click();
  await expect(browser(page)).toContainText("Verificando o projeto…");
  await expect(browser(page)).toContainText(soon);
  await expect(browser(page)).not.toContainText("Clique em");
  await expect(button(browser(page), "Rodar projeto")).toHaveCount(0);
  // The same request as in the top bar, which can also be cancelled here.
  await button(browser(page), "Cancelar").click();
  await check.release();
  await expect(button(browser(page), "Rodar projeto")).toBeEnabled();
  expect(await requests(page)).toEqual([]);

  await button(browser(page), "Rodar projeto").click();
  await expect(button(browser(page).locator(".figmify-canvas-grid"), "Cancelar instalação")).toBeVisible();
  await expect(browser(page)).toContainText(soon);
  await expect(button(browser(page), "Rodar projeto")).toHaveCount(0);
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await finishInstall(page);
  await expect(browser(page)).toContainText("Iniciando Vite…");
  await expect(browser(page)).toContainText(soon);
  await update(page, { status: "running", url: appUrl, port: 5173 });
  await expectAppOpen(page);
  expect(await runs(page)).toHaveLength(1);
  expect(await opened(page)).toHaveLength(1);
});

test("the card of App waits for the agent and can give up", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }));
  await keepAgentBusy(page);
  await openCard(page);
  await button(browser(page), "Rodar projeto").click();
  await expect(browser(page)).toContainText("Aguardando o agente…");
  await expect(browser(page)).toContainText(soon);
  await button(browser(page), "Cancelar").click();
  await expect(button(browser(page), "Rodar projeto")).toBeEnabled();
  expect(await requests(page)).toEqual([]);
});

test("pressing Enter twice in the card of App neither cancels the run nor repeats a cancelled one", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }));
  await openCard(page);
  const check = await holdAnswer(page, "project_environment");
  await button(browser(page), "Rodar projeto").press("Enter");
  await expect(button(browser(page), "Cancelar")).toBeVisible();
  await page.keyboard.press("Enter");
  await twoFrames(page);
  await expect(button(browser(page), "Cancelar")).toBeVisible();
  // The next Tab continues from the card instead of going back to the start of the window.
  await page.keyboard.press("Tab");
  await expect(button(browser(page), "Cancelar")).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(button(browser(page), "Rodar projeto")).toBeVisible();
  await page.keyboard.press("Enter");
  await twoFrames(page);
  await expect(button(browser(page), "Rodar projeto")).toBeVisible();
  await check.release();
  expect(await requests(page)).toEqual([]);
});

test("the card of App does not ask for a click while the server stops", async ({ page }) => {
  await open(page, plan(shop));
  await openCard(page);
  await update(page, { status: "stopping" });
  await expect(button(browser(page), "Rodar projeto")).toBeDisabled();
  await expect(browser(page)).toContainText("O servidor está encerrando. Aguarde para rodar o projeto de novo.");
  await expect(browser(page)).not.toContainText("Clique em");
});

test("an error of the computer is shown without its technical kind", async ({ page }) => {
  await open(page, plan(shop));
  await openCard(page);
  await page.evaluate(() => { window.runRefusals = ["I/O error: Sem espaço no disco."]; });
  await button(browser(page), "Rodar projeto").click();
  await expect(browser(page)).toContainText("Sem espaço no disco.");
  await expect(failure(page)).toContainText("Sem espaço no disco.");
  await expect(page.getByText("I/O error")).toHaveCount(0);

  await update(page, { status: "running", url: appUrl, port: 5173 });
  await page.evaluate(() => { window.devServerStopError = "I/O error: O processo não respondeu."; });
  await button(server(page), "Parar servidor local").click();
  await expect(page.getByText("O processo não respondeu.")).toBeVisible();
  await expect(page.getByText("I/O error")).toHaveCount(0);
});

test("the card of App updates and installs again under the names of the top bar", async ({ page }) => {
  await open(page, plan(shop, { install: install({ state: "outdated", packages: ["zod"] }) }));
  await openCard(page);
  await expect(browser(page)).toContainText("Clique em Atualizar e rodar para instalar o que falta e abrir o app aqui.");
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await button(browser(page), "Atualizar e rodar").click();
  await expect(browser(page)).toContainText("Iniciando Vite…");
  await update(page, { status: "error", error: "O Vite não foi encontrado.", suggestInstall: true });
  await expect(browser(page)).toContainText("O Vite não foi encontrado.");
  await expect(browser(page)).toContainText("Clique em Instalar e tentar novamente para abrir o app aqui.");
  await expect(button(browser(page), "Ver saída")).toBeVisible();
  await page.evaluate(() => { window.devServerStayStarting = false; });
  await button(browser(page), "Instalar e tentar novamente").click();
  await expectAppOpen(page);
  expect((await runs(page)).map(({ forceInstall }) => forceInstall)).toEqual([false, true]);
});

test("the card of App says when the app runs, can be chosen or has no address", async ({ page }) => {
  await open(page, plan(shop));
  await openCard(page);
  await page.evaluate(() => {
    window.viteInstances = [{ id: "vite", port: 5174, pid: 10001, url: "http://127.0.0.1:5174/" }];
  });
  await button(server(page), "Iniciar Vite").click();
  await expect(browser(page)).toContainText("O Vite deste projeto já está em execução. Escolha como usá-lo para abrir o app.");
  await expect(browser(page)).not.toContainText("Clique em");
  await button(output(page), "Fechar saída do servidor").click();
  await button(browser(page), "Escolher como usar o Vite").click();
  await button(output(page), "Conectar ao servidor").click();
  await expect(browser(page)).toContainText("O app está rodando. Abra-o abaixo ou cole outro endereço local na barra acima.");
  await expect(button(browser(page), "Abrir no App")).toBeEnabled();
  await expect(button(browser(page), "Rodar projeto")).toHaveCount(0);

  await update(page, { status: "running", external: false, url: null, port: null, error: "A porta 1420 é reservada ao Figmify." });
  await expect(browser(page)).toContainText("O servidor está em execução, mas o endereço dele não pode ser aberto aqui.");
  await expect(browser(page).getByRole("button", { name: /Rodar|Iniciar|Ver app/ })).toHaveCount(0);
  await expect(button(browser(page), "Ver saída")).toBeVisible();
  expect(await opened(page)).toEqual([]);
  expect(await runs(page)).toEqual([]);
});

test("starting in Code never opens the app", async ({ page }) => {
  await open(page, plan(shop));
  await openDeveloperStopped(page);
  await button(server(page), "Iniciar Vite").click();
  await expect(run(page, "Ver app")).toBeVisible();
  await twoFrames(page);
  expect(await opened(page)).toEqual([]);
  await expect(announcement(page)).toHaveCount(0);
});

test("the trust question of Code also shows the scripts that npm runs around it", async ({ page }) => {
  await open(page, external({ install: install({ created: false }), lifecycleCommands: ["predev: node antes.js"] }));
  await openDeveloper(page);
  await button(server(page), "Iniciar Vite").click();
  await expect(page.getByRole("dialog")).toContainText("predev: node antes.js");
});

test("restarts and stops from the menu without opening the app again", async ({ page }) => {
  await open(page, plan(shop));
  await run(page).click();
  await expectAppOpen(page);
  await openDesigner(page);
  const more = button(bar(page), "Mais opções do projeto");
  await more.click();
  await button(menu(page), "Reiniciar").click();
  await expect.poll(async () => (await runs(page)).length).toBe(2);
  await expect(run(page, "Ver app")).toBeVisible();

  // A changed script is confirmed here, where the person is.
  await page.evaluate(() => {
    Object.assign(window.devServerPlan.targets[0], { trusted: false, revision: "script-2", scriptCommand: "node novo.js" });
  });
  await more.click();
  await button(menu(page), "Reiniciar").click();
  const dialog = page.getByRole("dialog", { name: "Rodar este projeto?" });
  await expect(dialog).toContainText("dev: node novo.js");
  await button(dialog, "Confiar e rodar").click();
  await expect.poll(async () => (await runs(page)).length).toBe(3);

  await more.click();
  await button(menu(page), "Parar").click();
  await expect(run(page)).toBeFocused();
  await twoFrames(page);
  await expect(viewButton(page, "designer")).toHaveAttribute("aria-current", "page");
  expect(await opened(page)).toHaveLength(1);
});

test("a restart drops the page that the quiet start had not opened yet", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  // An address of the person is on its way, so the page of the app waits.
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.asked = [];
    tauri.invoke = async (command, args) => {
      if (command !== "open_code_browser") return invoke(command, args);
      window.asked.push(args.url);
      if (window.asked.length > 1) return invoke(command, args);
      return new Promise((_, reject) => { window.refuse = () => reject("O endereço não respondeu."); });
    };
  });
  await address(page).fill("http://localhost:3000/painel");
  await address(page).press("Enter");
  await expect.poll(() => read(page, "asked")).toHaveLength(1);
  await start.release();
  await expect(run(page, "Ver app")).toBeVisible();
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Reiniciar").click();
  await expect.poll(async () => (await runs(page)).length).toBe(1);
  await expect(run(page, "Ver app")).toBeVisible();
  await page.evaluate(() => window.refuse());
  await twoFrames(page);
  expect(await read(page, "asked")).toEqual(["http://localhost:3000/painel"]);
  await expect(page.getByText("O endereço não respondeu.")).toBeVisible();
});

test("stopping in Code while a restart is still checking leaves the server stopped", async ({ page }) => {
  await open(page, plan(shop));
  await openDeveloperStopped(page);
  await button(server(page), "Iniciar Vite").click();
  await expect(run(page, "Ver app")).toBeVisible();
  const check = await holdAnswer(page, "project_environment");
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Reiniciar").click();
  await check.held();
  await button(server(page), "Parar servidor local").click();
  await expect.poll(async () => (await requests(page)).map(({ command }) => command))
    .toEqual(["start_dev_server", "stop_dev_server"]);
  await check.release();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect(await runs(page)).toEqual([]);
  await expect(failure(page)).toHaveCount(0);

  // The next click is a new request.
  await run(page).click();
  await expectAppOpen(page);
});

test("a server without an address shows its output instead of an empty browser", async ({ page }) => {
  const blocked = "A porta 1420 é reservada ao Figmify.";
  await open(page, plan(shop));
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await run(page).click();
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await update(page, { status: "running", url: null, port: null, error: blocked });
  await expect(output(page)).toContainText(blocked);
  await button(output(page), "Fechar saída do servidor").click();
  await run(page, "Ver app").click();
  await expect(output(page)).toContainText(blocked);
  expect(await opened(page)).toEqual([]);
});

test("shows the output of the install and announces each phase once", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await run(page).click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await page.evaluate(() => {
    window.announcements = 0;
    new MutationObserver(() => { window.announcements++; }).observe(
      document.querySelector("header [role=status]"), { subtree: true, childList: true, characterData: true },
    );
  });
  for (let id = 1; id <= 5; id++) {
    await update(page, { logs: [{ id, stream: "stdout", text: `pacote ${id}` }] });
    await twoFrames(page);
  }
  expect(await read(page, "announcements")).toBe(0);

  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Ver detalhes").click();
  await expect(output(page)).toContainText("Saída do projeto");
  await expect(output(page)).toContainText("pacote 5");
  await finishInstall(page);
  await expectAppOpen(page);
  await expect(output(page)).toContainText("Saída do servidor");
  expect(await read(page, "announcements")).toBe(1);
});

test("the menu works with the keyboard and Escape returns to its button", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  await run(page).focus();
  await page.keyboard.press("Enter");
  await expect(run(page, "Instalando dependências…")).toBeFocused();
  await page.keyboard.press("Tab");
  const more = button(bar(page), "Mais opções do projeto");
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(run(page)).toBeFocused();
});

test("the areas stay in place while the main button changes its text", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }), ["wait"]);
  const place = async () => Math.round((await areas(page).boundingBox()).x);
  await expect(run(page)).toBeVisible();
  const before = await place();
  await run(page).click();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  expect(await place()).toBe(before);
  await update(page, { status: "error", error: "O Vite não foi encontrado.", suggestInstall: true });
  await expect(run(page, "Instalar e tentar novamente")).toBeVisible();
  expect(await place()).toBe(before);
});

test("fits the narrowest window with its longest text and long names", async ({ page }) => {
  const long = "/projects/Portal-da-Ação-Institucional-e-Eventos-2026";
  await page.evaluate(async ([path, value]) => {
    const { designSystems } = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
    window.projectDocuments = {
      designSystems: [{ ...designSystems[0], name: "Design System Institucional da Secretaria" }, ...designSystems.slice(1)],
    };
    window.devServerPlans = { [path]: { ...value, repoPath: path } };
    window.dialogPath = path;
    window.installSteps = ["wait"];
    window.permissionRequests = [{ title: "Editar App.tsx?" }];
  }, [long, plan(long, { install: missing() })]);
  await button(page, "Abrir projeto").click();
  const fits = async () => {
    expect(await bar(page).evaluate((el) => {
      const items = [...el.querySelectorAll("button, nav, img")].map((item) => item.getBoundingClientRect())
        .filter(({ width }) => width > 0).sort((a, b) => a.left - b.left);
      const inside = items.every(({ left, right }) => left >= 0 && right <= window.innerWidth);
      return inside && el.scrollWidth <= el.clientWidth;
    })).toBe(true);
    // Neighbours of the bar never cover each other.
    expect(await bar(page).evaluate((el) => {
      // Measured by their buttons, which could overflow a group that shrank. The open card is below.
      const [left, nav, right] = [...el.children].map((group) => {
        const items = [...group.querySelectorAll("button")].map((item) => item.getBoundingClientRect())
          .filter(({ bottom }) => bottom <= el.getBoundingClientRect().bottom);
        return { from: Math.min(...items.map((item) => item.left)), to: Math.max(...items.map((item) => item.right)) };
      });
      return left.to <= nav.from && nav.to <= right.from;
    })).toBe(true);
  };
  await expect(bar(page).getByTitle("Trocar Design System do projeto")).toContainText("Design System Institucional");
  await expect(run(page)).toBeInViewport({ ratio: 1 });
  await fits();
  await run(page).click();
  const label = run(page, "Instalando dependências…");
  await expect(label).toBeInViewport({ ratio: 1 });
  expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await fits();
  await update(page, { status: "error", error: "O Vite não foi encontrado.", suggestInstall: true });
  await expect(run(page, "Instalar e tentar novamente")).toBeInViewport({ ratio: 1 });
  await fits();
  await button(failure(page), "Fechar aviso").click();
  // One agent works at a time, so one badge is the widest the areas get.
  await ask(page, "Ajuste a tela");
  await expect(areas(page)).toContainText("· Permissão");
  await openDeveloper(page);
  await fits();
});

// The app of an approved project starts and opens on its own when Desenvolvedor appears.
const grid = (page) => browser(page).locator(".figmify-canvas-grid");
const environments = (page) => read(page, "environmentRequests");
const unapproved = "Os comandos deste projeto ainda não foram aprovados.";
const chooseVite = "Há um servidor Vite em execução. Escolha qual usar.";
const secondVite = [{ id: "vite", port: 5174, pid: 10001, url: "http://127.0.0.1:5174/" }];
const address = (page) => browser(page).getByLabel("URL do servidor local");
const cancelledStart = "O início foi cancelado.";
// Everything asked of the server, to tell the quiet start from the request of a click.
const commands = async (page) => (await requests(page)).map(({ command }) => command);

// Nothing of a quiet start may ask for attention.
async function expectQuiet(page) {
  await twoFrames(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(failure(page)).toHaveCount(0);
  await expect(output(page)).toHaveCount(0);
  await expect(page.locator("[aria-live=polite].fixed")).toBeEmpty();
}
async function leaveAndComeBack(page) {
  await openDesigner(page);
  await openDeveloper(page);
  await twoFrames(page);
}
// Two scripts of the same folder.
const scripts = (first = true, second = true) => {
  const project = plan(shop, { trusted: first });
  const [dev] = project.targets;
  project.targets.push({ ...dev, id: "root:demo", name: "demo", scriptName: "demo", defaultPort: 5180, revision: "script-2", trusted: second });
  return project;
};

test("opens an approved app without a click", async ({ page }) => {
  await open(page, plan(shop));
  await expect(run(page)).toBeVisible();
  await twoFrames(page);
  expect(await environments(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);

  await openDeveloper(page);
  await expectAppOpen(page);
  await expectQuiet(page);
  await expect(announcement(page)).toHaveCount(0);
  // Neither approves nor installs, whatever was approved before.
  const started = [{ command: "start_dev_server", targetId: "root:dev", revision: "script-1", trust: false }];
  expect(await requests(page)).toEqual(started);
  expect(await opened(page)).toHaveLength(1);

  // Only once: closing the page is the last word of the person.
  await button(browser(page), "Fechar preview local").click();
  await leaveAndComeBack(page);
  expect(await requests(page)).toEqual(started);
  expect(await opened(page)).toHaveLength(1);
});

test("asks nothing and runs nothing in an unapproved repository", async ({ page }) => {
  await open(page, external());
  await openDeveloper(page);
  await expect(grid(page)).toContainText(unapproved);
  await expect(button(grid(page), "Rodar projeto")).toBeEnabled();
  await expectQuiet(page);
  expect(await environments(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);

  // The click still asks before anything runs.
  await button(grid(page), "Rodar projeto").click();
  await expect(page.getByRole("dialog", { name: "Rodar este projeto?" })).toBeVisible();
  await expect(grid(page)).not.toContainText(unapproved);
  expect(await requests(page)).toEqual([]);
});

test("does not start from the links page", async ({ page }) => {
  await open(page, plan(shop));
  await openDesigner(page, "links");
  await expect(page.getByRole("region", { name: "Vínculos", exact: true })).toBeVisible();
  await expectQuiet(page);
  expect(await environments(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);
});

// Three moments of the same start. None of them may lose the click, start or open twice.
test("a click takes over the quiet start", async ({ page }) => {
  await open(page, plan(shop));
  const check = await holdAnswer(page, "project_environment");
  await openDeveloper(page);
  await check.held();
  await run(page).click();
  await expectAppOpen(page);
  // From now on it is a request like any other, which tells how it went.
  await expect(announcement(page)).toHaveText("O app está rodando.");
  await check.release();
  await twoFrames(page);
  expect(await commands(page)).toEqual(["run_project"]);
  expect(await opened(page)).toHaveLength(1);
});

test("a click takes over the quiet start that the server has not answered", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await run(page).click();
  await expect.poll(() => environments(page)).toHaveLength(2);
  await twoFrames(page);
  expect(await requests(page)).toEqual([]);
  await start.release();
  await expectAppOpen(page);
  await expect(announcement(page)).toHaveText("O app está rodando.");
  expect(await commands(page)).toEqual(["start_dev_server"]);
  expect(await opened(page)).toHaveLength(1);
});

test("a click takes over the quiet start while the page opens", async ({ page }) => {
  await open(page, plan(shop));
  const opening = await holdAnswer(page, "open_code_browser");
  await openDeveloper(page);
  await opening.held();
  await run(page, "Ver app").click();
  await opening.release();
  await expectAppOpen(page);
  await twoFrames(page);
  expect(await commands(page)).toEqual(["start_dev_server"]);
  expect(await opened(page)).toHaveLength(1);
});

test("cancelling a click that met the quiet start also stops the server", async ({ page }) => {
  await open(page, plan(shop));
  // As in the backend, the stop is what makes the pending request answer.
  await page.evaluate((message) => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    let refuse;
    window.held = false;
    tauri.invoke = async (command, args) => {
      if (command === "start_dev_server") {
        window.held = true;
        window.devServerRequests.push({ command });
        await new Promise((resolve) => { refuse = resolve; });
        throw new Error(`Invalid input: ${message}`);
      }
      if (command === "stop_dev_server") {
        refuse();
        await new Promise((resolve) => setTimeout(resolve));
      }
      return invoke(command, args);
    };
  }, cancelledStart);
  await openDeveloper(page);
  await expect.poll(() => read(page, "held")).toBe(true);
  await run(page).click();
  await expect.poll(() => environments(page)).toHaveLength(2);
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Cancelar").click();
  await expect.poll(() => commands(page)).toEqual(["start_dev_server", "stop_dev_server"]);
  await expect(run(page)).toBeEnabled();
  await expectQuiet(page);
  await expect(grid(page)).not.toContainText(cancelledStart);
  expect(await commands(page)).toEqual(["start_dev_server", "stop_dev_server"]);
  expect(await opened(page)).toEqual([]);
});

for (const moment of ["while it starts", "with the app open"]) {
  test(`a stop lasts until the project opens again (${moment})`, async ({ page }) => {
    const starting = moment === "while it starts";
    await page.evaluate((value) => { window.devServerStayStarting = value; }, starting);
    await open(page, plan(shop));
    await openDeveloper(page);
    if (starting) await expect(run(page, "Iniciando o app…")).toBeVisible();
    else await expectAppOpen(page);
    await server(page).getByRole("button", { name: "Parar" }).click();
    await expect(run(page)).toBeEnabled();
    await leaveAndComeBack(page);
    // Choosing the project that is already open only returns to it.
    await openProject(page, shop);
    await expectQuiet(page);
    expect(await commands(page)).toEqual(["start_dev_server", "stop_dev_server"]);
    expect(await opened(page)).toHaveLength(starting ? 0 : 1);

    // Opens on Desenvolvedor, the last view of this project.
    await page.evaluate(() => { window.devServerStayStarting = false; });
    await openProject(page, blog);
    await openProject(page, shop);
    await expectAppOpen(page);
    expect(await commands(page)).toEqual(["start_dev_server", "stop_dev_server", "start_dev_server"]);
    expect(await opened(page)).toHaveLength(starting ? 1 : 2);
  });
}

test("a stop also drops the page that was about to open on its own", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    tauri.invoke = async (command, ...args) => {
      if (command === "open_code_browser" && !window.failOpening) {
        await new Promise((resolve) => { window.failOpening = resolve; });
        throw new Error("O Chrome não abriu.");
      }
      return invoke(command, ...args);
    };
  });
  await openDeveloper(page);
  await start.held();
  // The page of the person is still opening when the app is ready and then stops.
  await address(page).fill("http://localhost:6006/");
  await address(page).press("Enter");
  await start.release();
  await expect(run(page, "Ver app")).toBeVisible();
  await twoFrames(page);
  await server(page).getByRole("button", { name: "Parar" }).click();
  await expect(run(page)).toBeEnabled();
  await page.evaluate(() => window.failOpening());
  await expect(browser(page)).toContainText("O Chrome não abriu.");
  await twoFrames(page);
  expect(await opened(page)).toEqual([]);
  expect(await commands(page)).toEqual(["start_dev_server", "stop_dev_server"]);
});

test("a failed quiet start is not repeated", async ({ page }) => {
  const reason = "A porta 5173 já está em uso.";
  await open(page, plan(shop));
  await page.evaluate((message) => { window.devServerStartError = `Invalid input: ${message}`; }, reason);
  await openDeveloper(page);
  await expect(grid(page)).toContainText(reason);
  await expectQuiet(page);
  await expect(run(page)).toBeEnabled();
  await leaveAndComeBack(page);
  await expect(grid(page)).toContainText(reason);
  expect(await commands(page)).toEqual(["start_dev_server"]);
  expect(await opened(page)).toEqual([]);

  await button(grid(page), "Rodar projeto").click();
  await expectAppOpen(page);
  expect(await commands(page)).toEqual(["start_dev_server", "run_project"]);
});

test("a server that fails after a quiet start says why in the center", async ({ page }) => {
  const reason = "O script terminou antes de o servidor responder.";
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await open(page, plan(shop));
  await openDeveloper(page);
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  // The failure also arrives while the person is on Canvas.
  await openDesigner(page);
  await update(page, { status: "error", error: reason });
  await twoFrames(page);
  await openDeveloper(page);
  await expect(grid(page).getByText(reason)).toHaveCount(1);
  await expectQuiet(page);
  await expect(button(grid(page), "Tentar novamente")).toBeEnabled();
  expect(await commands(page)).toEqual(["start_dev_server"]);
});

test("another running Vite can be chosen in the center", async ({ page }) => {
  await page.evaluate((instances) => { window.viteInstances = instances; }, [
    ...secondVite, { id: "hidden", port: 5175, pid: 10002, url: null },
  ]);
  await open(page, plan(shop));
  await openDeveloper(page);
  await expect(grid(page)).toContainText(chooseVite);
  const choice = button(grid(page), "Conectar e abrir http://127.0.0.1:5174/");
  await expect(choice).toBeVisible();
  // One without an address cannot be opened, and is only in the output.
  await expect(grid(page).getByRole("button", { name: /^Conectar e abrir/ })).toHaveCount(1);
  await expectQuiet(page);
  expect(await environments(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);

  await choice.click();
  await expectAppOpen(page, "http://127.0.0.1:5174/");
  expect(await requests(page)).toEqual([{ command: "resolve_dev_server_conflict", conflictId: "vite", action: "connect" }]);
  expect(await opened(page)).toHaveLength(1);
});

for (const [place, name] of [["components", "Componentes"], ["files", "Arquivos"]]) {
  test(`a Vite found on its own waits to be asked for in ${name}`, async ({ page }) => {
    await page.evaluate((instances) => { window.viteInstances = instances; }, secondVite);
    await open(page, plan(shop));
    await openDeveloper(page, place);
    await expectQuiet(page);
    await run(page).click();
    await expect(output(page)).toContainText("127.0.0.1:5174");
    await expect(button(output(page), "Conectar ao servidor")).toBeVisible();
    await expect(button(tools(page), name)).toHaveAttribute("aria-current", "page");
    expect(await requests(page)).toEqual([]);
  });
}

test("the card leads to every way of using the Vite that was found", async ({ page }) => {
  await page.evaluate((instances) => { window.viteInstances = instances; }, secondVite);
  await open(page, plan(shop));
  await openDeveloper(page);
  await expect(grid(page)).toContainText(chooseVite);
  await expectQuiet(page);
  await button(grid(page), "Escolher como usar o Vite").click();
  await expect(button(output(page), "Encerrar e iniciar…")).toBeVisible();
  // Closed by the person, it does not come back with the view.
  await button(output(page), "Fechar saída do servidor").click();
  await leaveAndComeBack(page);
  await expect(output(page)).toHaveCount(0);
});

test("a click that follows the quiet start also shows how it failed", async ({ page }) => {
  const reason = "O script terminou antes de o servidor responder.";
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await open(page, plan(shop));
  await openDeveloper(page);
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await run(page, "Iniciando o app…").click();
  await expect(page.locator("[aria-live=polite].fixed")).toContainText("O app abre assim que estiver pronto.");
  await update(page, { status: "error", error: reason });
  await expect(failure(page)).toContainText(reason);
  await expect(output(page)).toContainText(reason);
  expect(await commands(page)).toEqual(["start_dev_server"]);
});

test("an app that fails after it opened on its own shows its output", async ({ page }) => {
  await open(page, plan(shop));
  await openDeveloper(page);
  await expectAppOpen(page);
  await expectQuiet(page);
  await update(page, { status: "error", url: null, port: null, error: "O servidor encerrou inesperadamente." });
  await expect(output(page).getByRole("alert")).toContainText("O servidor encerrou inesperadamente.");
});

test("a server that starts on its own without an address says why in the center", async ({ page }) => {
  const blocked = "A porta 1420 é reservada ao Figmify.";
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await open(page, plan(shop));
  await openDeveloper(page);
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await update(page, { status: "running", url: null, port: null, error: blocked });
  await expect(grid(page)).toContainText(blocked);
  await expectQuiet(page);
  await button(grid(page), "Ver saída").click();
  await expect(output(page)).toContainText(blocked);
});

test("a project whose files cannot be understood says why in the center", async ({ page }) => {
  const reason = "O package.json não é um JSON válido.";
  await open(page, { ...plan(shop), targets: [] });
  await page.evaluate(() => { window.devServerPlan = null; });
  await update(page, { error: reason });
  await openDeveloper(page);
  await expect(browser(page).getByText(reason)).toHaveCount(1);
  await expectQuiet(page);
  expect(await environments(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);
});

test("a Vite that only appears at the start is offered without opening the output", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await page.evaluate((instances) => { window.viteInstances = instances; }, secondVite);
  await start.release();
  await expect(grid(page)).toContainText(chooseVite);
  await expect(button(grid(page), "Conectar e abrir http://127.0.0.1:5174/")).toBeVisible();
  await expectQuiet(page);
  expect(await commands(page)).toEqual(["start_dev_server"]);
  expect(await opened(page)).toEqual([]);
});

// What may be in the way when the project is read. Reconnecting waits for it, and then goes on.
const palette = (page) => page.getByRole("combobox", { name: "Buscar comando" });
for (const [obstacle, block, unblock] of [
  ["the command palette", async (page) => {
    await page.keyboard.press("Control+k");
    await expect(palette(page)).toBeVisible();
  }, async (page) => {
    await page.keyboard.press("Escape");
    await expect(palette(page)).toHaveCount(0);
    await page.clock.fastForward(5500);
  }],
  ["a hidden window", (page) => page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
  }), (page) => page.evaluate(() => {
    delete document.hidden;
    window.dispatchEvent(new Event("focus"));
  })],
]) {
  test(`the Vite chosen before opens its app after ${obstacle}`, async ({ page }) => {
    const appear = () => page.evaluate((instances) => { window.viteInstances = instances; }, secondVite);
    await page.clock.install();
    await appear();
    await open(page, plan(shop));
    await openDeveloper(page);
    await button(grid(page), "Conectar e abrir http://127.0.0.1:5174/").click();
    await expectAppOpen(page, "http://127.0.0.1:5174/");
    await openProject(page, blog);

    // Opens on Desenvolvedor, the last view of this project.
    await appear();
    const reading = await holdAnswer(page, "dev_server_state");
    await openProject(page, shop);
    await reading.held();
    await block(page);
    await reading.release();
    await page.clock.fastForward(5500);
    await expect(grid(page)).toContainText(soon);
    expect(await commands(page)).toHaveLength(1);

    await unblock(page);
    await expectAppOpen(page, "http://127.0.0.1:5174/");
    expect(await commands(page)).toEqual(["resolve_dev_server_conflict", "resolve_dev_server_conflict"]);
    expect(await opened(page)).toHaveLength(2);
  });
}

test("a chosen Vite that is gone does not open anything", async ({ page }) => {
  await page.evaluate((instances) => { window.viteInstances = instances; }, secondVite);
  await open(page, plan(shop));
  await openDeveloper(page);
  await page.evaluate(() => {
    window.viteInstances = [];
    window.devServerConflictError = "O processo mudou. Procure de novo.";
  });
  await button(grid(page), "Conectar e abrir http://127.0.0.1:5174/").click();
  await expect(button(grid(page), "Rodar projeto")).toBeEnabled();
  await twoFrames(page);
  expect(await opened(page)).toEqual([]);
  expect(await commands(page)).toEqual(["resolve_dev_server_conflict"]);
});

for (const [command, moment] of [
  ["project_environment", "its check"], ["start_dev_server", "its start"], ["open_code_browser", "its page"],
]) {
  test(`leaving the project drops its quiet start (${moment})`, async ({ page }) => {
    await open(page, plan(shop));
    const answer = await holdAnswer(page, command);
    await openDeveloper(page);
    await answer.held();
    const [checks, starts, pages] = [await environments(page), await requests(page), await opened(page)];
    // The next project is approved too, but it opens on Canvas.
    await openProject(page, blog);
    await answer.release();
    await expectQuiet(page);
    await expect(viewButton(page, "designer")).toHaveAttribute("aria-current", "page");
    expect(await environments(page)).toEqual(checks);
    expect(await requests(page)).toEqual(starts);
    expect(await opened(page)).toEqual(pages);

    // Its own start is still to come.
    await openDeveloper(page);
    await expectAppOpen(page);
    expect(await requests(page)).toHaveLength(starts.length + 1);
    expect(await opened(page)).toHaveLength(pages.length + 1);
  });
}

test("switching to designer lets the app open behind", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await openDesigner(page);
  await start.release();
  await expect.poll(() => opened(page)).toHaveLength(1);
  await expectQuiet(page);
  await expect(viewButton(page, "designer")).toHaveAttribute("aria-current", "page");
  await openDeveloper(page);
  await expectAppOpen(page);
  expect(await opened(page)).toHaveLength(1);
});

test("a quiet start keeps the page of Desenvolvedor and the conversation as they are", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await button(page, "Recolher conversa").click();
  await openDeveloper(page, "files");
  await start.release();
  await expect.poll(() => opened(page)).toHaveLength(1);
  await expectQuiet(page);
  await expect(button(tools(page), "Arquivos")).toHaveAttribute("aria-current", "page");
  await button(tools(page), "App").click();
  await expect(browser(page).getByRole("img")).toBeVisible();
  await expect(button(page, "Mostrar conversa")).toBeVisible();
});

test("a project that cannot be read says so and never waits for it", async ({ page }) => {
  await open(page, plan(shop));
  await expect(run(page)).toBeVisible();
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.unreadable = true;
    tauri.invoke = async (command, ...args) => {
      if (command === "dev_server_state" && window.unreadable) throw new Error("I/O error: Falha ao ler.");
      return invoke(command, ...args);
    };
  });
  await openProject(page, blog);
  await openDeveloper(page);
  await expect(browser(page)).toContainText("Não foi possível ler os scripts do projeto.");
  // Without an app to run, the address is the next step.
  await expect(address(page)).toBeFocused();
  await expectQuiet(page);
  expect(await environments(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);

  await page.evaluate(() => { window.unreadable = false; window.emitDevServerUpdate({}); });
  await expect(button(grid(page), "Rodar projeto")).toBeEnabled();
  await expect(browser(page)).not.toContainText("Não foi possível ler os scripts do projeto.");
  await twoFrames(page);
  expect(await requests(page)).toEqual([]);
});

for (const [name, tool, reason] of [
  ["Node.js", { node: { ok: false, version: null } }, "Para rodar projetos, instale o Node.js 22.12 ou mais recente."],
  ["the package manager", { manager: { name: "pnpm", ok: false } }, "Para rodar este projeto, instale o pnpm."],
  ["Chrome", { chrome: { ok: false } }, "Instale o Google Chrome para ver o app aqui."],
]) {
  test(`a computer without ${name} starts nothing and says why in the center`, async ({ page }) => {
    await setEnvironment(page, tool);
    await open(page, plan(shop));
    await openDeveloper(page);
    await expect(grid(page)).toContainText(reason);
    await expectQuiet(page);
    expect(await environments(page)).toHaveLength(1);
    expect(await requests(page)).toEqual([]);
  });
}

test("a computer that cannot be checked starts nothing and is checked once", async ({ page }) => {
  await open(page, plan(shop));
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.checks = 0;
    tauri.invoke = async (command, ...args) => {
      if (command !== "project_environment") return invoke(command, ...args);
      window.checks++;
      throw new Error("Invalid input: Não foi possível verificar o computador.");
    };
  });
  await openDeveloper(page);
  await expect(grid(page)).toContainText("Não foi possível verificar o computador.");
  await leaveAndComeBack(page);
  await expectQuiet(page);
  expect(await read(page, "checks")).toBe(1);
  expect(await requests(page)).toEqual([]);
});

test("missing libraries wait for the person even when their install is approved", async ({ page }) => {
  await open(page, plan(shop, { install: missing() }));
  await openDeveloper(page);
  await expect(grid(page)).toContainText("Instale as dependências para rodar o app.");
  await expectQuiet(page);
  expect(await environments(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);
});

test("libraries that vanish during the check are not installed", async ({ page }) => {
  await open(page, plan(shop));
  const check = await holdAnswer(page, "project_environment");
  await openDeveloper(page);
  await check.held();
  await page.evaluate(() => { window.devServerPlan.targets[0].install.state = "missing"; });
  await check.release();
  await expect(grid(page)).toContainText("Instale as dependências para rodar o app.");
  await expectQuiet(page);
  expect(await requests(page)).toEqual([]);
});

test("libraries that vanish after the last reading are not installed, even with their install approved", async ({ page }) => {
  const reason = "Dependências ausentes ou comando não encontrado.";
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await page.evaluate(() => { Object.assign(window.devServerPlan.targets[0].install, { state: "missing", trusted: true }); });
  await start.release();
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  // As in the backend, the script fails without them.
  await update(page, { status: "error", error: reason, suggestInstall: true });
  await expect(grid(page)).toContainText(reason);
  await expect(button(grid(page), "Instalar e tentar novamente")).toBeEnabled();
  await expectQuiet(page);
  expect(await commands(page)).toEqual(["start_dev_server"]);
  expect(await opened(page)).toEqual([]);
});

test("an approval that ends during the check starts nothing", async ({ page }) => {
  await open(page, plan(shop));
  const check = await holdAnswer(page, "project_environment");
  await openDeveloper(page);
  await check.held();
  await page.evaluate(() => { Object.assign(window.devServerPlan.targets[0], { trusted: false, revision: "script-9" }); });
  await check.release();
  await expect(grid(page)).toContainText(unapproved);
  await expectQuiet(page);
  expect(await requests(page)).toEqual([]);
});

test("between several approved scripts it waits, and then follows the last one of the person", async ({ page }) => {
  await open(page, scripts());
  await openDeveloper(page);
  await expect(grid(page)).toContainText("Escolha o script que roda este projeto.");
  await expectQuiet(page);
  expect(await environments(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);

  await button(server(page), "Escolher servidor local").click();
  await server(page).getByRole("menuitemradio", { name: /demo/ }).click();
  await run(page).click();
  await expectAppOpen(page, "http://localhost:5180/");

  // Another project in between stops the server.
  await openProject(page, blog);
  await openProject(page, shop);
  await expectAppOpen(page, "http://localhost:5180/");
  expect((await requests(page)).map(({ command, targetId }) => [command, targetId]))
    .toEqual([["run_project", "root:demo"], ["start_dev_server", "root:demo"]]);

  // No longer approved, it is not swapped for the other one.
  await openProject(page, blog);
  await page.evaluate((path) => { window.devServerPlans[path].targets[1].trusted = false; }, shop);
  await openProject(page, shop);
  await expect(grid(page)).toContainText(unapproved);
  await expectQuiet(page);
  expect(await requests(page)).toHaveLength(2);
});

test("a server already running opens its page without another start", async ({ page }) => {
  await open(page, plan(shop));
  await update(page, { status: "running", activeTargetId: "root:dev", url: appUrl, port: 5173 });
  await openDeveloper(page);
  await expectAppOpen(page);
  await expectQuiet(page);
  expect(await environments(page)).toHaveLength(1);
  expect(await requests(page)).toEqual([]);
  expect(await opened(page)).toHaveLength(1);
});

// How a quiet opening ends, however it ends. The start is over, so the card asks for a click again.
for (const [name, arrange, visible] of [
  ["when Chrome does not open", async (page) => {
    await page.evaluate(() => {
      const tauri = window.__TAURI_INTERNALS__;
      const invoke = tauri.invoke;
      tauri.invoke = async (command, ...args) => {
        if (command === "open_code_browser") throw new Error("O Chrome não abriu.");
        return invoke(command, ...args);
      };
    });
  }, "O Chrome não abriu."],
  ["when its address cannot be opened here", async (page) => {
    await page.evaluate(() => { window.devServerUrl = "http://192.168.0.10:5173/"; });
  }, "Informe uma URL local com a porta do servidor"],
]) {
  test(`a quiet start is over ${name}`, async ({ page }) => {
    await arrange(page);
    await open(page, plan(shop));
    await openDeveloper(page);
    await expect(browser(page)).toContainText(visible);
    await expectQuiet(page);
    await update(page, { status: "stopped", url: null, port: null, activeTargetId: null });
    await expect(grid(page)).toContainText("Clique em Rodar projeto");
    await twoFrames(page);
    expect(await commands(page)).toEqual(["start_dev_server"]);
  });
}

test("a quiet start is over when the server has no address", async ({ page }) => {
  await page.evaluate(() => { window.devServerStayStarting = true; });
  await open(page, plan(shop));
  await openDeveloper(page);
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await update(page, { status: "running", url: null, port: null });
  await expect(grid(page)).toContainText("O servidor está em execução, mas o endereço dele não pode ser aberto aqui.");
  await expectQuiet(page);
  await update(page, { status: "stopped", activeTargetId: null });
  await expect(grid(page)).toContainText("Clique em Rodar projeto");
  await twoFrames(page);
  expect(await commands(page)).toEqual(["start_dev_server"]);
  expect(await opened(page)).toEqual([]);
});

// `settling` in the interface of today. While the server is not running, the card says that the app is
// on its way. While it runs, a failure stays out of the output.
const failRunning = async (page, error) => {
  await update(page, { status: "running", activeTargetId: "root:dev", url: appUrl, port: 5173, error: null });
  await update(page, { status: "error", url: null, port: null, error });
  await twoFrames(page);
};

test("the app is on its way until its page opens", async ({ page }) => {
  await open(page, plan(shop));
  const check = await holdAnswer(page, "project_environment");
  const opening = await delay(page, "open_code_browser");
  await openDeveloper(page);
  await check.held();
  await expect(grid(page)).toContainText(soon);
  await check.release();
  await opening.held();
  await failRunning(page, "O servidor caiu antes da página.");
  await expect(output(page)).toHaveCount(0);

  await opening.release();
  await expect(browser(page).getByRole("img")).toBeVisible();
  await failRunning(page, "O servidor caiu depois da página.");
  await expect(output(page)).toContainText("O servidor caiu depois da página.");
});

// Each end leaves the server stopped, or with a Vite or a failure to show, and the card stops waiting.
const waitsForNothing = async (page, text) => {
  await expect(grid(page)).toContainText(text);
  await twoFrames(page);
  await expect(grid(page)).not.toContainText(soon);
};
for (const [end, arrange, text, finish] of [
  ["a script without approval", (page) => open(page, external()), unapproved],
  ["missing libraries", (page) => open(page, plan(shop, { install: missing() })), "Instale as dependências para rodar o app."],
  ["several approved scripts", (page) => open(page, scripts()), "Escolha o script que roda este projeto."],
  ["another running Vite", async (page) => {
    await page.evaluate((instances) => { window.viteInstances = instances; }, secondVite);
    await open(page, plan(shop));
  }, chooseVite],
  ["a missing program", async (page) => {
    await setEnvironment(page, { node: { ok: false, version: null } });
    await open(page, plan(shop));
  }, "instale o Node.js"],
  ["a missing Chrome", async (page) => {
    await setEnvironment(page, { chrome: { ok: false } });
    await open(page, plan(shop));
  }, "Instale o Google Chrome"],
  ["a refused start", async (page) => {
    await page.evaluate(() => { window.devServerStartError = "Invalid input: A porta 5173 já está em uso."; });
    await open(page, plan(shop));
  }, "A porta 5173 já está em uso."],
  ["a failed start", async (page) => {
    await page.evaluate(() => { window.devServerStayStarting = true; });
    await open(page, plan(shop));
  }, "O script terminou.", async (page) => {
    await expect(run(page, "Iniciando o app…")).toBeVisible();
    await update(page, { status: "error", error: "O script terminou." });
  }],
  ["a stop", async (page) => {
    await page.evaluate(() => { window.devServerStayStarting = true; });
    await open(page, plan(shop));
  }, "Clique em Rodar projeto", (page) => server(page).getByRole("button", { name: "Parar" }).click()],
]) {
  test(`the app is no longer on its way after ${end}`, async ({ page }) => {
    await arrange(page);
    await openDeveloper(page);
    await finish?.(page);
    await waitsForNothing(page, text);
  });
}

test("the app is no longer on its way after a project without a script", async ({ page }) => {
  await open(page, { ...plan(shop), targets: [] });
  await openDeveloper(page);
  await twoFrames(page);
  // A script that appears later waits for the person.
  await page.evaluate((next) => {
    window.devServerPlan = next;
    window.emitDevServerUpdate({});
  }, plan(shop));
  await waitsForNothing(page, "Clique em Rodar projeto");
  expect(await requests(page)).toEqual([]);
});

test("the app is no longer on its way when it runs without a Chrome to show it", async ({ page }) => {
  await setEnvironment(page, { chrome: { ok: false } });
  await open(page, plan(shop));
  await update(page, { status: "running", activeTargetId: "root:dev", url: appUrl, port: 5173 });
  await openDeveloper(page);
  await expect(grid(page)).toContainText("Instale o Google Chrome");
  await failRunning(page, "O servidor caiu.");
  await expect(output(page)).toContainText("O servidor caiu.");
});

// In these, the start is still waiting for an answer when it ends.
test("the app is no longer on its way after a click that the person cancels", async ({ page }) => {
  await open(page, plan(shop));
  const quiet = await holdAnswer(page, "project_environment");
  await openDeveloper(page);
  await quiet.held();
  const clicked = await holdAnswer(page, "project_environment");
  await run(page).click();
  await clicked.held();
  await button(grid(page), "Cancelar").click();
  await waitsForNothing(page, "Clique em Rodar projeto");
  await clicked.release();
  await quiet.release();
  await waitsForNothing(page, "Clique em Rodar projeto");
  expect(await requests(page)).toEqual([]);
});

test("the app is no longer on its way after the person chooses another script", async ({ page }) => {
  await open(page, scripts(true, false));
  const check = await holdAnswer(page, "project_environment");
  await openDeveloper(page);
  await check.held();
  await button(server(page), "Escolher servidor local").click();
  await server(page).getByRole("menuitemradio", { name: /demo/ }).click();
  await waitsForNothing(page, "Clique em Rodar projeto");
  await check.release();
  await waitsForNothing(page, "Clique em Rodar projeto");
  expect(await requests(page)).toEqual([]);
});

test("the app is no longer on its way after leaving the project", async ({ page }) => {
  await open(page, plan(shop));
  await page.evaluate((path) => { window.devServerPlans[path].targets[0].trusted = false; }, blog);
  const check = await holdAnswer(page, "project_environment");
  await openDeveloper(page);
  await check.held();
  await openProject(page, blog);
  await openDeveloper(page);
  await waitsForNothing(page, unapproved);
  expect(await requests(page)).toEqual([]);
});

test("another folder in the same opening never gets the app that was on its way", async ({ page }) => {
  await open(page, plan(shop));
  const check = await holdAnswer(page, "project_environment");
  await openDeveloper(page);
  await check.held();
  await page.evaluate((path) => { window.dialogPath = path; }, blog);
  await page.getByTitle(/^Trocar repositório de código/).click();
  await expect(page.getByTitle(`Trocar repositório de código · ${blog}`)).toBeVisible();
  await waitsForNothing(page, "Clique em Rodar projeto");
  expect(await requests(page)).toEqual([]);
});

test("a quiet start never ends the session attached to another tab", async ({ page }) => {
  await addProfile(page);
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  // The person opens a page and works on it with the agent before the app is ready.
  await address(page).fill("http://localhost:6006/");
  await address(page).press("Enter");
  await expect(browser(page).getByRole("img")).toBeVisible();
  await ask(page, "Confira a página");
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  await switchProfile(page);
  await start.release();
  await expect(browser(page)).toContainText("O agente está conectado a outra aba. Abrir aqui encerra essa sessão.");
  await expectQuiet(page);
  expect(await opened(page)).toHaveLength(1);
  expect(await read(page, "disconnections")).toEqual([]);
  await update(page, { status: "stopped", url: null, port: null, activeTargetId: null });
  await expect(grid(page)).toContainText("Clique em Rodar projeto");
});

test("a quiet start leaves alone the page that the person opened meanwhile", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await address(page).fill("http://localhost:6006/");
  await address(page).press("Enter");
  await expect(browser(page).getByRole("img")).toBeVisible();
  await start.release();
  await expect(run(page, "Ver app")).toBeVisible();
  await expectQuiet(page);
  await expect(address(page)).toHaveValue("http://localhost:6006/");
  expect(await opened(page)).toHaveLength(1);
  expect(await read(page, "browserActions")).not.toContain("navigate");
});

test("a quiet start reloads the page of the app opened before its server answered", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await address(page).fill(`${appUrl}#/agenda`);
  await address(page).press("Enter");
  await expect(browser(page).getByRole("img")).toBeVisible();
  await start.release();
  await expect.poll(() => read(page, "browserActions")).toContain("reload");
  await expectQuiet(page);
  expect((await read(page, "browserActions")).filter((action) => action === "reload")).toHaveLength(1);
  expect(await opened(page)).toHaveLength(1);
});

test("a quiet opening keeps the address being typed and its focus", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await address(page).fill("http://localhost:3000/pain");
  await start.release();
  await expect(browser(page).getByRole("img")).toBeVisible();
  await expect(address(page)).toBeFocused();
  await page.keyboard.type("el");
  await twoFrames(page);
  await expect(address(page)).toHaveValue("http://localhost:3000/painel");
  // The page changing its own address does not end the typing either.
  await page.evaluate((url) => window.followLink(`${url}#/agenda`), appUrl);
  await twoFrames(page);
  await expect(address(page)).toHaveValue("http://localhost:3000/painel");
  await page.keyboard.press("Enter");
  await expect.poll(() => read(page, "browserActions")).toContain("navigate");
  await expect(address(page)).toHaveValue("http://localhost:3000/painel");
});

test("a quiet opening keeps an address typed and left for later", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  await address(page).fill("http://localhost:3000/painel");
  await openDesigner(page);
  await start.release();
  await expect.poll(() => opened(page)).toHaveLength(1);
  await openDeveloper(page);
  await expect(browser(page).getByRole("img")).toBeVisible();
  await expect(address(page)).toHaveValue("http://localhost:3000/painel");
});

test("a quiet opening gives the focus back to the control of the bar that had it", async ({ page }) => {
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  const size = browser(page).getByLabel("Tamanho da página");
  await size.focus();
  const opening = await delay(page, "open_code_browser");
  await start.release();
  await opening.held();
  await expect(size).toBeDisabled();
  await opening.release();
  await expect(browser(page).getByRole("img")).toBeVisible();
  await expect(size).toBeFocused();
});

test("running the project keeps the text of the address field in use", async ({ page }) => {
  await open(page, external({ install: install({ created: false }) }));
  await openDeveloper(page);
  await run(page).click();
  const opening = await delay(page, "open_code_browser");
  await button(page.getByRole("dialog"), "Confiar e rodar").click();
  await opening.held();
  await address(page).fill("http://localhost:3000/painel");
  await opening.release();
  await expect(browser(page).getByRole("img")).toBeVisible();
  await expect(address(page)).toBeFocused();
  await expect(address(page)).toHaveValue("http://localhost:3000/painel");
});

test("the page of an existing repository opens apart from the agent", async ({ page }) => {
  await open(page, plan(shop));
  await openDeveloper(page);
  await expectAppOpen(page);
  expect(await opened(page)).toMatchObject([{ url: appUrl, share: false }]);
  await expect(browser(page).getByText("Isolado", { exact: true })).toBeVisible();
  await expect(browser(page).getByText("Compartilhado com o agente", { exact: true })).toHaveCount(0);

  // It was not a choice of the person, so it is not remembered as one.
  await openProject(page, blog);
  await openProject(page, shop);
  await expectAppOpen(page);
  await button(browser(page), "Fechar preview local").click();
  await expect(browser(page).getByRole("checkbox", { name: /Compartilhar/ })).toBeChecked();
  expect((await opened(page)).map(({ share }) => share)).toEqual([false, false]);
});

test("the choice of sharing the page is remembered for each project", async ({ page }) => {
  await open(page, plan(shop));
  await openDeveloper(page);
  await expectAppOpen(page);
  await button(browser(page), "Compartilhar com o agente").click();
  await expect(browser(page).getByText("Compartilhado com o agente", { exact: true })).toBeVisible();
  await expect(browser(page).getByText("Isolado", { exact: true })).toHaveCount(0);

  await openProject(page, blog);
  await openDeveloper(page);
  await expectAppOpen(page);
  await expect(browser(page).getByText("Isolado", { exact: true })).toBeVisible();
  await openProject(page, shop);
  await expectAppOpen(page);
  await expect(browser(page).getByText("Compartilhado com o agente", { exact: true })).toBeVisible();

  // Unticking the box is a choice too, even without opening the page after it.
  await button(browser(page), "Fechar preview local").click();
  await browser(page).getByRole("checkbox", { name: /Compartilhar/ }).uncheck();
  await openProject(page, blog);
  await openProject(page, shop);
  await expectAppOpen(page);
  await expect(browser(page).getByText("Isolado", { exact: true })).toBeVisible();
  const shares = (await opened(page)).filter(({ command }) => !command).map(({ url, share }) => [url, share]);
  expect(shares).toEqual([[appUrl, false], [appUrl, false], [appUrl, true], [appUrl, false], [appUrl, false]]);
});

test("a page opened by the person is shared again the next time", async ({ page }) => {
  await open(page, plan(shop));
  await run(page).click();
  await expectAppOpen(page);
  await openProject(page, blog);
  await openProject(page, shop);
  await expectAppOpen(page);
  expect((await opened(page)).map(({ share }) => share)).toEqual([true, true]);
});

const rememberSharing = (page, project) => page.evaluate((path) => {
  localStorage.setItem("figmify.browser-sharing", JSON.stringify([{ project: path, value: true }]));
}, project);

test("choosing another project waits for the page that is opening for the agent", async ({ page }) => {
  await rememberSharing(page, shop);
  await open(page, plan(shop));
  await page.evaluate(() => { window.openingGate = new Promise((resolve) => { window.finishOpening = resolve; }); });
  await openDeveloper(page);
  await expect(browser(page).getByLabel("Tamanho da página")).toBeDisabled();
  await button(page, "Projetos").click();
  await page.evaluate((value) => { window.dialogPath = value; }, blog);
  await button(page, "Abrir projeto").click();
  await expect(page.getByText("Abrindo projeto…").first()).toBeVisible();
  await twoFrames(page);
  expect(await read(page, "projectRequests")).toHaveLength(1);
  await page.evaluate(() => window.finishOpening());
  await expect(page.getByTitle(`Trocar repositório de código · ${blog}`)).toBeVisible();
});

// Another repository may be at the same path, so the approval and the sharing begin again.
for (const place of ["Designer", "Desenvolvedor"]) {
  test(`confirming the commands again in ${place} opens the page apart until the person shares it`, async ({ page }) => {
    await rememberSharing(page, shop);
    await open(page, external({ install: install({ created: false }) }));
    if (place === "Desenvolvedor") {
      await openDeveloper(page);
      await expect(browser(page).getByText("Os comandos deste projeto ainda não foram aprovados.")).toBeVisible();
    }
    await run(page).click();
    await button(page.getByRole("dialog"), "Confiar e rodar").click();
    await expectAppOpen(page);
    expect((await opened(page)).map(({ share }) => share)).toEqual([false]);
    await expect(browser(page).getByText("Isolado", { exact: true })).toBeVisible();

    // The next opening asks nothing, and still has no choice to repeat.
    await openProject(page, blog);
    await openProject(page, shop);
    await expectAppOpen(page);
    expect((await opened(page)).map(({ share }) => share)).toEqual([false, false]);
    await button(browser(page), "Compartilhar com o agente").click();
    await openProject(page, blog);
    await openProject(page, shop);
    await expectAppOpen(page);
    expect((await opened(page)).at(-1)).toMatchObject({ share: true });
  });
}

// The first opening of a created project is shared without a choice that could be forgotten.
test("confirming the commands of a created project again opens the page apart", async ({ page }) => {
  await open(page, external({ install: install({ trusted: false }) }));
  await run(page).click();
  await button(page.getByRole("dialog"), "Confiar e rodar").click();
  await expectAppOpen(page);
  expect((await opened(page)).map(({ share }) => share)).toEqual([false]);
  await expect(browser(page).getByText("Isolado", { exact: true })).toBeVisible();
});

test("confirming the commands in the bar of the server also ends the remembered sharing", async ({ page }) => {
  await rememberSharing(page, shop);
  await open(page, external({ install: install({ created: false }) }));
  await openDeveloper(page);
  const box = browser(page).getByRole("checkbox", { name: /Compartilhar/ });
  await expect(box).toBeChecked();
  await button(server(page), "Iniciar Vite").click();
  await button(page.getByRole("dialog"), "Cancelar").click();
  await expect(box).toBeChecked();
  await button(server(page), "Iniciar Vite").click();
  await button(page.getByRole("dialog"), "Confiar e iniciar").click();
  await expect(run(page, "Ver app")).toBeVisible();
  await expect(box).not.toBeChecked();
  await run(page, "Ver app").click();
  await expectAppOpen(page);
  expect((await opened(page)).map(({ share }) => share)).toEqual([false]);
});

test("approving only an install keeps the remembered sharing", async ({ page }) => {
  await rememberSharing(page, shop);
  await open(page, plan(shop, { install: missing({ trusted: false, created: false }) }));
  await run(page).click();
  await button(page.getByRole("dialog"), "Instalar e rodar").click();
  await expectAppOpen(page);
  expect((await opened(page)).map(({ share }) => share)).toEqual([true]);
});

test("a quiet opening keeps the connected session, whatever was chosen before", async ({ page }) => {
  await rememberSharing(page, shop);
  await open(page, plan(shop));
  const start = await delay(page, "start_dev_server");
  await openDeveloper(page);
  await start.held();
  // Sending waits for the shared page, so the session comes from the button.
  await page.getByRole("button", { name: "Conectar agente", exact: true }).click();
  await ask(page, "Olá");
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  await start.release();
  await expectAppOpen(page);
  expect((await opened(page)).map(({ share }) => share)).toEqual([false]);
  expect(await read(page, "disconnections")).toEqual([]);
});
