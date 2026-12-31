import { test, expect, delay, holdAnswer, origin, serveApp, twoFrames, openDesigner, openDeveloper, viewSelect, chooseDesign } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const bar = (page) => page.getByRole("banner");
const canvasTools = (page) => page.getByRole("navigation", { name: "Ferramentas de Designer" });
const tools = (page) => page.getByRole("navigation", { name: "Páginas do app" });
const server = (page) => page.getByRole("group", { name: "Servidor local" });
const browser = (page) => page.getByRole("region", { name: "App local" });
const menu = (page) => bar(page).getByRole("group", { name: "Opções do projeto" });
const failure = (page) => bar(page).getByRole("group", { name: "Falha ao rodar o projeto" });
const run = (page, name = "Rodar projeto") => button(bar(page), name).first();
const read = (page, name) => page.evaluate((key) => window[key], name);
const commands = async (page) => (await read(page, "devServerRequests")).map(({ command }) => command);
const opened = (page) => read(page, "browserRequests");
const finishInstall = (page, step) => page.evaluate((value) => window.finishInstall(value), step);

const vitrine = "/projects/Vitrine";
const busy = "Invalid input: O agente está alterando o projeto. A instalação começa quando ele terminar.";

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await page.evaluate(() => {
    window.dialogPath = "/projects";
    window.installSteps = ["wait"];
  });
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await read(page, "unexpectedCommands")).toEqual([]);
});

async function create(page) {
  await chooseDesign(page, "Em branco");
  await page.getByLabel("Nome do projeto").fill("Vitrine");
  await page.getByLabel("Local da nova pasta").click();
  await button(page, "Criar projeto").click();
  await expect(page.getByTitle(`Trocar repositório de código · ${vitrine}`)).toBeVisible();
}

test("Projects shows the Braid identity and restores its appearance on reload", async ({ page }) => {
  const home = page.getByRole("dialog", { name: "Projetos" });
  await expect(home.getByText("braid", { exact: true })).toBeVisible();
  await expect(home.getByText("Design, código e deploy. Entrelaçados.")).toBeVisible();
  await expect.poll(() => home.locator("header img").evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await button(home, "Ativar modo escuro").click();
  expect(await page.evaluate(() => localStorage.getItem("braid.theme"))).toBe("dark");
  await page.reload();
  await expect(button(home, "Ativar modo escuro")).toHaveAttribute("aria-pressed", "true");
  await expect(home).toHaveCSS("font-family", /Braid Inter/);
});

test("the form says what will be created before it is", async ({ page }) => {
  await chooseDesign(page, "Em branco");
  const form = page.locator("form", { hasText: "Nome do projeto" });
  await expect(form).toContainText("O Braid cria um app React e instala as dependências. A instalação usa a internet.");
  const details = form.locator("details");
  await expect(details.getByText("TypeScript")).toBeHidden();
  await form.getByText("Ver detalhes").click();
  for (const text of ["React", "Vite", "TypeScript", "npm", "src/components", "src/styles", "src/mocks", "api"]) {
    await expect(details.getByText(text, { exact: true })).toBeVisible();
  }
  expect(await commands(page)).toEqual([]);
});

test("the file and the folder are announced with what was chosen", async ({ page }) => {
  await chooseDesign(page, "Importar do Figma");
  const file = page.getByRole("button", { name: /^Arquivo do Figma/ });
  const folder = page.getByRole("button", { name: /^Local da nova pasta/ });
  await expect(file).toHaveAccessibleName("Arquivo do Figma Selecionar arquivo .fig");
  await expect(folder).toHaveAccessibleName("Local da nova pasta Escolher pasta de destino");
  await folder.click();
  await expect(folder).toHaveAccessibleName("Local da nova pasta /projects");
  await page.evaluate(() => { window.dialogPath = "/downloads/Loja.fig"; });
  await file.click();
  await expect(file).toHaveAccessibleName("Arquivo do Figma Loja.fig");
});

test("the form follows the stack of the chosen Design System", async ({ page }) => {
  await page.evaluate(async () => {
    const { designSystems } = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
    const [base] = structuredClone(designSystems);
    designSystems.splice(0, 1,
      { ...base, id: "shadcn-ui", primitives: "radix-ui" },
      { ...base, id: "shadcn-base-ui", primitives: "base-ui" },
      { ...base, id: "minha-marca", name: "Minha marca", isBuiltin: false, spec: "npm-package" },
    );
  });
  await chooseDesign(page, "Em branco");
  await page.getByText("Ver detalhes").click();
  const tools = page.getByRole("list", { name: "Tecnologias" }).getByRole("listitem");
  const systems = page.getByLabel("Design System", { exact: true });
  await expect(systems.getByRole("option")).toHaveText(["shadcn/ui", "Minha marca"]);
  const skill = page.getByText("Quando o Claude Code a carrega, ele pode executar npx shadcn@latest sem perguntar.");
  await expect(skill).toBeVisible();
  await expect(button(page, "Radix UI")).toBeHidden();
  await expect(button(page, "Base UI")).toBeHidden();
  await page.getByRole("dialog", { name: "Projeto em branco" }).getByText("Opções avançadas", { exact: true }).click();
  await expect(button(page, "Radix UI")).toHaveAttribute("aria-pressed", "true");
  await expect(tools).toHaveText(["React", "Vite", "TypeScript", "Tailwind CSS", "Radix UI", "npm"]);
  await button(page, "Base UI").click();
  await expect(systems).toHaveValue("shadcn-base-ui");
  await expect(tools).toHaveText(["React", "Vite", "TypeScript", "Tailwind CSS", "Base UI", "npm"]);
  await systems.selectOption("minha-marca");
  await expect(page.getByRole("group", { name: "Biblioteca inicial" })).toHaveCount(0);
  await expect(tools).toHaveText(["React", "Vite", "TypeScript", "Tailwind CSS", "npm"]);
  await expect(skill).toHaveCount(0);
  await systems.selectOption("shadcn-ui");
  await page.getByRole("dialog", { name: "Projeto em branco" }).getByText("Opções avançadas", { exact: true }).click();
  await button(page, "Base UI").click();
  await page.getByLabel("Nome do projeto").fill("Vitrine");
  await page.getByLabel("Local da nova pasta").click();
  await button(page, "Criar projeto").click();
  await expect(profileButton(page)).toHaveText("shadcn/ui");
  expect(await active(page)).toBe("shadcn-base-ui");
});

async function open(page, path) {
  await button(page, "Projetos").click();
  await page.evaluate((value) => { window.dialogPath = value; }, path);
  await button(page, "Abrir projeto").click();
  await expect(page.getByTitle(`Trocar repositório de código · ${path}`)).toBeVisible();
}

async function expectAppOpenOnce(page) {
  await expect(viewSelect(page)).toHaveValue("code");
  await expect(browser(page).getByRole("img")).toBeVisible();
  await expect(run(page, "Ver app")).toBeVisible();
  await twoFrames(page);
  expect(await opened(page)).toHaveLength(1);
}

async function expectNothingOpened(page) {
  await twoFrames(page);
  await expect(viewSelect(page)).toHaveValue("canvas");
  await expect(failure(page)).toHaveCount(0);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  expect(await opened(page)).toEqual([]);
}

test("a created project opens on Canvas and installs once, without starting or opening anything", async ({ page }) => {
  await create(page);
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await expectNothingOpened(page);
  await finishInstall(page);
  await expect(run(page)).toBeEnabled();
  await expectNothingOpened(page);
  expect(await commands(page)).toEqual(["install_dependencies"]);

  // Its folder may lose the libraries later. Opening it again never installs.
  await page.evaluate((path) => { window.devServerPlans[path].targets[0].install.state = "missing"; }, vitrine);
  await open(page, "/projects/Blog");
  await open(page, vitrine);
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect(await commands(page)).toEqual(["install_dependencies"]);
});

test("the creation is complete even when the install fails", async ({ page }) => {
  const offline = "Não foi possível baixar as bibliotecas. Verifique a internet e tente novamente.";
  await page.evaluate((error) => { window.installSteps = [{ error }]; }, offline);
  await create(page);
  const retry = run(page, "Tentar novamente");
  await expect(retry).toHaveAttribute("title", offline);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expectNothingOpened(page);

  // Nobody asked to run it yet, so the explanation speaks of the install.
  await button(bar(page), "Mais opções do projeto").click();
  await expect(failure(page)).toContainText("Não foi possível instalar as dependências");
  await expect(failure(page)).toContainText(offline);
  await button(failure(page), "Tentar novamente").click();
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["install_dependencies", "run_project"]);
});

test("an incomplete computer installs nothing and explains it only when asked", async ({ page }) => {
  await page.evaluate(() => {
    const tool = (name, ok, helpUrl) => ({ name, ok, version: null, required: null, helpUrl });
    window.projectEnvironment = {
      node: tool("Node.js", false, "https://nodejs.org/pt-br/download"),
      manager: tool("npm", false, "https://nodejs.org/pt-br/download"),
      chrome: tool("Google Chrome", true, "https://www.google.com/chrome/"),
    };
  });
  await create(page);
  await expect(run(page, "Tentar novamente")).toBeVisible();
  await expectNothingOpened(page);
  expect(await commands(page)).toEqual([]);

  await run(page, "Tentar novamente").click();
  const dialog = page.getByRole("dialog", { name: "Falta instalar o Node.js" });
  await expect(dialog).toBeVisible();
  await page.evaluate(() => { window.projectEnvironment = null; window.installSteps = []; });
  await button(dialog, "Verificar novamente").click();
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["run_project"]);
});

test("a computer that cannot be checked installs nothing", async ({ page }) => {
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    tauri.invoke = async (command, ...args) => {
      if (command === "project_environment") throw new Error("Invalid input: Não foi possível verificar o computador.");
      return invoke(command, ...args);
    };
  });
  await create(page);
  await expect(run(page, "Tentar novamente")).toHaveAttribute("title", "Não foi possível verificar o computador.");
  await expectNothingOpened(page);
  expect(await commands(page)).toEqual([]);
});

test("a created project whose approval was not recorded asks for it when it runs", async ({ page }) => {
  await page.evaluate((path) => {
    window.devServerPlans = { [path]: {
      repoPath: path, recommendedId: "root:dev", warnings: [],
      targets: [{
        id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite", packageManager: "npm",
        scriptName: "dev", scriptCommand: "vite", lifecycleCommands: [], displayCommand: "npm run dev", cwdRelative: "",
        defaultPort: 5173, revision: "script-1", trusted: false, dependenciesInstalled: false, portBlocked: false,
        install: {
          state: "missing", packages: [], displayCommand: "npm install --no-audit --no-fund",
          trusted: false, created: false, revision: "install-1",
        },
      }],
    } };
    window.installSteps = [];
  }, vitrine);
  await create(page);
  await expect(run(page)).toBeEnabled();
  await expectNothingOpened(page);
  await run(page).click();
  await button(page.getByRole("dialog", { name: "Rodar este projeto?" }), "Confiar e rodar").click();
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["run_project"]);
});

// Three moments of the same install. None of them may lose the click or install twice.
test("a click before the background install begins opens the app once", async ({ page }) => {
  const install = await delay(page, "install_dependencies");
  await create(page);
  await install.held();
  await run(page).click();
  await expect.poll(() => read(page, "environmentRequests")).toHaveLength(2);
  await twoFrames(page);
  expect(await commands(page)).toEqual([]);
  await install.release();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await finishInstall(page);
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["install_dependencies", "run_project"]);
});

test("a click before the background install answers opens the app once", async ({ page }) => {
  const answer = await holdAnswer(page, "install_dependencies");
  await create(page);
  await answer.held();
  await run(page, "Instalando dependências…").click();
  await expect.poll(() => read(page, "environmentRequests")).toHaveLength(2);
  await finishInstall(page);
  await twoFrames(page);
  await answer.release();
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["install_dependencies", "run_project"]);
});

for (const moment of ["right after it begins", "near its end"]) {
  test(`a click during the background install ${moment} opens the app once`, async ({ page }) => {
    await create(page);
    const installing = run(page, "Instalando dependências…");
    await expect(installing).toBeVisible();
    if (moment === "near its end") await page.evaluate(() => window.finishPackages());
    await installing.click();
    await expect(page.getByText("O app abre assim que estiver pronto.")).toBeVisible();
    await finishInstall(page);
    await expectAppOpenOnce(page);
    expect(await commands(page)).toEqual(["install_dependencies", "run_project"]);
  });
}

test("a click continues when the background install that it met was refused", async ({ page }) => {
  await page.evaluate((message) => { window.runRefusals = [message]; window.installSteps = []; }, busy);
  const answer = await holdAnswer(page, "install_dependencies");
  await create(page);
  await answer.held();
  await run(page).click();
  await expect.poll(() => read(page, "environmentRequests")).toHaveLength(2);
  await answer.release();
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["install_dependencies", "run_project"]);
});

test("a click says why when nothing can be installed", async ({ page }) => {
  await page.evaluate(() => { window.nodeModulesLocked = true; });
  const answer = await holdAnswer(page, "install_dependencies");
  await create(page);
  await answer.held();
  await run(page).click();
  await expect.poll(() => read(page, "environmentRequests")).toHaveLength(2);
  await answer.release();
  await expect(failure(page)).toContainText("Não foi possível rodar o projeto");
  await expect(failure(page)).toContainText("O projeto está sendo alterado. Tente novamente em instantes.");
  expect(await commands(page)).toEqual(["install_dependencies", "run_project"]);
  expect(await opened(page)).toEqual([]);
});

test("a refused background install that nobody waits for only offers to try again", async ({ page }) => {
  await page.evaluate(() => { window.nodeModulesLocked = true; });
  await create(page);
  await expect(run(page, "Tentar novamente"))
    .toHaveAttribute("title", "O projeto está sendo alterado. Tente novamente em instantes.");
  await expectNothingOpened(page);
  expect(await commands(page)).toEqual(["install_dependencies"]);
});

test("a click continues when there is nothing left to install", async ({ page }) => {
  const install = await delay(page, "install_dependencies");
  await create(page);
  await install.held();
  await run(page).click();
  await expect.poll(() => read(page, "environmentRequests")).toHaveLength(2);
  // Someone installed in a terminal meanwhile.
  await page.evaluate(() => { window.devServerPlan.targets[0].install.state = "ready"; });
  await install.release();
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["install_dependencies", "run_project"]);
});

test("cancelling the background install from the top bar opens nothing and is not an error", async ({ page }) => {
  await create(page);
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Cancelar").click();
  await expect(run(page)).toBeEnabled();
  await expectNothingOpened(page);
  expect(await commands(page)).toEqual(["install_dependencies", "stop_dev_server"]);
});

test("cancelling the background install in Code opens nothing and is not an error", async ({ page }) => {
  await create(page);
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await openDeveloper(page);
  await button(server(page), "Cancelar instalação").click();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  await expect(failure(page)).toHaveCount(0);
  expect(await opened(page)).toEqual([]);
  expect(await commands(page)).toEqual(["install_dependencies", "stop_dev_server"]);
});

for (const stage of ["checking", "waiting"]) {
  test(`cancelling a click that met the background install also cancels it (${stage})`, async ({ page }) => {
    // As in the backend, the stop is what makes the pending install answer.
    await page.evaluate(() => {
      const tauri = window.__TAURI_INTERNALS__;
      const invoke = tauri.invoke;
      let refuse;
      tauri.invoke = async (command, args) => {
        if (command === "install_dependencies") {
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
    await create(page);
    await expect.poll(() => commands(page)).toEqual(["install_dependencies"]);
    const check = stage === "checking" ? await holdAnswer(page, "project_environment") : null;
    await run(page).click();
    if (check) await check.held();
    else await expect.poll(() => read(page, "environmentRequests")).toHaveLength(2);
    await twoFrames(page);
    await button(bar(page), "Mais opções do projeto").click();
    await button(menu(page), "Cancelar").click();
    await expect.poll(() => commands(page)).toEqual(["install_dependencies", "stop_dev_server"]);
    await check?.release();
    await expect(run(page)).toBeEnabled();
    await expectNothingOpened(page);
    expect(await commands(page)).toEqual(["install_dependencies", "stop_dev_server"]);
  });
}

for (const answered of [false, true]) {
  test(`changing the project during the background install shows nothing of it (${answered ? "answered" : "waiting"})`, async ({ page }) => {
    const answer = answered ? null : await holdAnswer(page, "install_dependencies");
    await create(page);
    await expect(run(page, "Instalando dependências…")).toBeVisible();
    await run(page, "Instalando dependências…").click();
    await page.evaluate((path) => {
      window.devServerPlans[path] = structuredClone(window.devServerPlans["/projects/Vitrine"]);
      Object.assign(window.devServerPlans[path], { repoPath: path });
      window.devServerPlans[path].targets[0].install.state = "ready";
      // Approved, it would start its own app.
      window.devServerPlans[path].targets[0].trusted = false;
      window.projectDocuments = { documents: window.projectDocuments?.documents ?? [] };
    }, "/projects/Blog");
    await open(page, "/projects/Blog");
    await answer?.release();
    await expect(run(page)).toBeEnabled();
    await twoFrames(page);
    await expect(failure(page)).toHaveCount(0);
    expect(await opened(page)).toEqual([]);
    expect(await commands(page)).toEqual(["install_dependencies"]);
  });
}

test("leaving before the computer was checked installs nothing in either project", async ({ page }) => {
  // The answer of the first project is a failure that the second one could show as its own, since it
  // also has libraries to install.
  await page.evaluate(() => {
    const tool = (name, ok) => ({ name, ok, version: null, required: null, helpUrl: "https://nodejs.org/pt-br/download" });
    window.projectEnvironment = {
      node: tool("Node.js", false), manager: tool("npm", false), chrome: tool("Google Chrome", true),
    };
  });
  const check = await holdAnswer(page, "project_environment");
  await create(page);
  await check.held();
  await page.evaluate((path) => {
    window.devServerPlans[path] = { ...structuredClone(window.devServerPlans["/projects/Vitrine"]), repoPath: path };
  }, "/projects/Blog");
  await open(page, "/projects/Blog");
  await expect(run(page)).toBeEnabled();
  await check.release();
  await twoFrames(page);
  await expect(run(page)).toBeVisible();
  await expect(run(page, "Tentar novamente")).toHaveCount(0);
  await expect(failure(page)).toHaveCount(0);
  expect(await commands(page)).toEqual([]);
});

// The agent of Code and the install both change node_modules, and the person asked only for the first.
async function askInCode(page, text = "Ajuste o botão") {
  await openDeveloper(page);
  const input = page.getByRole("textbox", { name: "Pedido ao agente" });
  await input.fill(text);
  await input.press("Enter");
}
const permit = (page) => button(page, "Permitir uma vez");
async function createWithBusyAgent(page) {
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar App.tsx?" }]; });
  const check = await holdAnswer(page, "project_environment");
  await create(page);
  await check.held();
  // Sending waits for the page to be shared, unless a session is already connected.
  await openDeveloper(page);
  await button(page, "Conectar agente").click();
  await askInCode(page);
  await expect(permit(page)).toBeVisible();
  await check.release();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect(await commands(page)).toEqual([]);
}

test("the background install waits for an agent that is connecting", async ({ page }) => {
  const check = await holdAnswer(page, "project_environment");
  const connection = await holdAnswer(page, "acp_connect");
  await create(page);
  await check.held();
  // Sending waits for the app to open, but the person may still connect.
  await openDeveloper(page);
  await button(page, "Conectar agente").click();
  await connection.held();
  await check.release();
  await twoFrames(page);
  expect(await commands(page)).toEqual([]);
  await connection.release();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await finishInstall(page);
  // Tarefas is on screen, so the app starts after it, apart from the session.
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["install_dependencies", "start_dev_server"]);
  expect(await opened(page)).toMatchObject([{ share: false }]);
});

test("the background install waits for an agent that is working", async ({ page }) => {
  await createWithBusyAgent(page);
  await expect(browser(page)).toContainText("Quando o app estiver rodando, você pode abri-lo aqui.");
  await permit(page).click();
  await expect(page.getByRole("log")).toContainText("Resposta de code");
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  expect(await commands(page)).toEqual(["install_dependencies"]);
  await finishInstall(page);
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["install_dependencies", "start_dev_server"]);
});

test("the background install begins again when an agent that connects gets in its way", async ({ page }) => {
  await page.evaluate((message) => { window.runRefusals = [message]; }, busy);
  const install = await delay(page, "install_dependencies");
  const connection = await holdAnswer(page, "acp_connect");
  await create(page);
  await install.held();
  await openDeveloper(page);
  await button(page, "Conectar agente").click();
  await connection.held();
  await install.release();
  await expect(run(page)).toBeEnabled();
  await twoFrames(page);
  expect(await commands(page)).toEqual(["install_dependencies"]);
  await connection.release();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  expect(await commands(page)).toEqual(["install_dependencies", "install_dependencies"]);
});

// The project cannot be changed during a turn, so the first chance is when the install begins again.
test("changing the project after the background install waited for the agent installs nothing", async ({ page }) => {
  await createWithBusyAgent(page);
  await expect(button(page, "Projetos")).toBeDisabled();
  const check = await holdAnswer(page, "project_environment");
  await permit(page).click();
  await check.held();
  // It lacks the same libraries, but nobody created it now.
  await page.evaluate(([from, to]) => {
    window.devServerPlans[to] = { ...structuredClone(window.devServerPlans[from]), repoPath: to };
  }, [vitrine, "/projects/Blog"]);
  await open(page, "/projects/Blog");
  await expect(run(page)).toBeEnabled();
  await check.release();
  expect(await commands(page)).toEqual([]);
});

test("a click while the background install waits for the agent takes over", async ({ page }) => {
  await page.evaluate(() => { window.installSteps = []; });
  await createWithBusyAgent(page);
  await run(page).click();
  await expect(run(page, "Aguardando o agente…")).toBeVisible();
  await permit(page).click();
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["run_project"]);
});

test("Code does not send while the background install is about to begin", async ({ page }) => {
  const install = await delay(page, "install_dependencies");
  await create(page);
  await install.held();
  await askInCode(page);
  await twoFrames(page);
  await expect(page.getByRole("textbox", { name: "Pedido ao agente" })).toHaveValue("Ajuste o botão");
  await expect(page.getByText("Aguarde a instalação das dependências.")).toBeVisible();
  expect(await read(page, "prompts")).toEqual([]);
  await install.release();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
});

const noApp = "Esta pasta não tem um app web que o Braid consiga iniciar. Crie um projeto novo ou abra a pasta de um app web.";
const blog = "/projects/Blog";
const codeTool = (page, name) => tools(page).getByRole("button", { name: new RegExp(`^${name}`) });
const plan = (path, state = "ready") => ({
  repoPath: path, recommendedId: "root:dev", warnings: [],
  targets: [{
    id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite", packageManager: "npm",
    scriptName: "dev", scriptCommand: "vite", lifecycleCommands: [], displayCommand: "npm run dev", cwdRelative: "",
    defaultPort: 5173, revision: "script-1", trusted: false, dependenciesInstalled: state === "ready", portBlocked: false,
    install: {
      state, packages: [], displayCommand: "npm install --no-audit --no-fund",
      trusted: false, created: false, revision: "install-1",
    },
  }],
});

async function openFrom(page, path, { app = true, design = false, state = "ready" } = {}) {
  await page.evaluate(([folder, value, fig]) => {
    window.dialogPath = folder;
    window.devServerPlans = { [folder]: value };
    window.projectDocuments = { documents: fig ? [{
      id: "login", name: "Login.fig", filePath: `${folder}/Login.fig`, role: "screen", images: {}, components: [],
      variableCollections: [], variables: [], nodeCount: 0, pages: [],
    }] : [] };
  }, [path, app ? plan(path, state) : null, design]);
  await button(page, "Abrir projeto").click();
  await expect(page.getByTitle(`Trocar repositório de código · ${path}`)).toBeVisible();
}

// Entering Code reads the project again, so every answer waits.
async function holdReading(page) {
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    const read = new Promise((resolve) => { window.readProject = resolve; });
    tauri.invoke = async (command, ...args) => {
      if (command === "dev_server_state") await read;
      return invoke(command, ...args);
    };
  });
  return () => page.evaluate(() => window.readProject());
}

async function expectNothingRan(page) {
  await twoFrames(page);
  expect(await commands(page)).toEqual([]);
  expect(await opened(page)).toEqual([]);
  expect(await read(page, "prompts")).toEqual([]);
  expect(await read(page, "environmentRequests")).toEqual([]);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

test("a web repository without a design opens in App and runs nothing", async ({ page }) => {
  await openFrom(page, blog);
  await expect(viewSelect(page)).toHaveValue("code");
  await expect(codeTool(page, "App")).toHaveAttribute("aria-current", "page");
  await expect(button(browser(page), "Rodar projeto")).toBeVisible();
  await expect(browser(page)).toContainText("Clique em Rodar projeto para instalar o que falta e abrir o app aqui.");
  // Starting without installing stays in the server controls, outside the card.
  await expect(button(browser(page).locator(".braid-canvas-grid"), "Iniciar Vite")).toHaveCount(0);
  await expect(button(server(page), "Iniciar Vite")).toBeVisible();
  await expect(page.getByText(noApp)).toHaveCount(0);
  await expectNothingRan(page);

  // Leaving is respected, and only another opening decides again.
  await openDesigner(page);
  await page.evaluate(() => window.emitDevServerUpdate({ logs: [{ id: 1, stream: "system", text: "Olá" }] }));
  await twoFrames(page);
  await expect(viewSelect(page)).toHaveValue("canvas");
  await button(page, "Projetos").click();
  await openFrom(page, "/projects/Site");
  await expect(viewSelect(page)).toHaveValue("code");
});

test("a clone without its dependencies opens its app after one confirmation in App", async ({ page }) => {
  await openFrom(page, blog, { state: "missing" });
  await button(browser(page), "Rodar projeto").click();
  const dialog = page.getByRole("dialog", { name: "Rodar este projeto?" });
  await expect(dialog.getByRole("listitem")).toHaveText(["npm install --no-audit --no-fund", "dev: vite"]);
  expect(await commands(page)).toEqual([]);
  await button(dialog, "Confiar e rodar").click();
  await expect(browser(page)).toContainText("Instalando dependências…");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await finishInstall(page);
  await expectAppOpenOnce(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const [request, ...others] = await read(page, "devServerRequests");
  expect(request).toMatchObject({ command: "run_project", approve: true, forceInstall: false });
  expect(others).toEqual([]);
});

for (const [left, place] of [["App", "app"], ["Componentes", "components"]]) {
  test(`the next web repository also opens in App after leaving from ${left}`, async ({ page }) => {
    await openFrom(page, blog);
    await expect(codeTool(page, "App")).toHaveAttribute("aria-current", "page");
    await openDeveloper(page, place);
    await button(page, "Projetos").click();
    await openFrom(page, "/projects/Site");
    await expect(viewSelect(page)).toHaveValue("code");
    await expect(codeTool(page, "App")).toHaveAttribute("aria-current", "page");
    await expectNothingRan(page);
  });
}

test("a repository with a design opens on Canvas", async ({ page }) => {
  await openFrom(page, blog, { design: true });
  await expect(run(page)).toBeVisible();
  await expectNothingRan(page);
  await expect(viewSelect(page)).toHaveValue("canvas");
});

test("a folder without an app opens on Canvas and App says what to do", async ({ page }) => {
  const read = await holdReading(page);
  await openFrom(page, blog, { app: false });
  await openDeveloper(page, "app");
  await expect(browser(page).getByRole("heading", { name: "Abra o site do projeto" })).toBeVisible();
  await expect(page.getByText(noApp)).toHaveCount(0);
  await read();
  await expect(browser(page).getByText(noApp)).toBeVisible();
  // An address can still be opened by hand.
  await expect(browser(page).getByLabel("URL do servidor local")).toBeEnabled();
  await expectNothingRan(page);

  // An app that appears later changes the text, not the place where the person is.
  await openDesigner(page);
  await page.evaluate((value) => { window.devServerPlan = value; window.emitDevServerUpdate({}); }, plan(blog));
  await expect(run(page)).toBeVisible();
  await expect(viewSelect(page)).toHaveValue("canvas");
  await openDeveloper(page);
  await expect(page.getByText(noApp)).toHaveCount(0);
});

test("a package.json that cannot be read is not a folder without an app", async ({ page }) => {
  await openFrom(page, blog, { app: false });
  const error = "Não foi possível analisar o package.json do repositório.";
  await page.evaluate((text) => window.emitDevServerUpdate({ error: text }), error);
  await openDeveloper(page, "app");
  await expect(browser(page).getByRole("heading")).toBeVisible();
  await expect(page.getByText(noApp)).toHaveCount(0);
});

for (const back of [false, true]) {
  test(`whoever moved before the project was read stays where they are (${back ? "back on Canvas" : "in Code"})`, async ({ page }) => {
    const read = await holdReading(page);
    await openFrom(page, blog);
    await openDesigner(page, "links");
    if (back) await openDesigner(page, "canvas");
    await read();
    await expect(run(page)).toBeVisible();
    await twoFrames(page);
    if (back) await expect(viewSelect(page)).toHaveValue("canvas");
    else await expect(canvasTools(page).getByRole("button", { name: "Vínculos" })).toHaveAttribute("aria-current", "page");
  });
}

for (const [name, click] of [
  ["Designer", (page) => openDesigner(page)],
  ["Canvas", (page) => canvasTools(page).getByRole("button", { name: "Canvas", exact: true }).click()],
]) {
  test(`choosing ${name}, already on screen, before the project is read prevents the jump`, async ({ page }) => {
    const read = await holdReading(page);
    await openFrom(page, blog);
    await click(page);
    await read();
    await expect(run(page)).toBeVisible();
    await twoFrames(page);
    await expect(viewSelect(page)).toHaveValue("canvas");
  });
}

test("going back to the projects before the project was read does not move either", async ({ page }) => {
  const read = await holdReading(page);
  await openFrom(page, blog);
  await button(page, "Projetos").click();
  await read();
  await button(page, "Voltar ao editor").click();
  await expect(run(page)).toBeVisible();
  await expect(viewSelect(page)).toHaveValue("canvas");
});

for (const [name, start, stays] of [
  ["writing", async (page) => {
    const input = page.getByRole("textbox", { name: "Pedido ao agente" });
    await input.fill("Crie um");
    return input;
  }, (input) => expect(input).toBeFocused()],
  ["in a dialog", async (page) => {
    await profileButton(page).click();
    await button(bar(page), "Criar / Gerenciar Design Systems...").click();
    return manager(page);
  }, (dialog) => expect(dialog).toBeVisible()],
]) {
  test(`whoever is ${name} when the project is read stays on Canvas`, async ({ page }) => {
    const read = await holdReading(page);
    await openFrom(page, blog);
    const place = await start(page);
    await read();
    await expect(page.locator("header").getByText("Rodar projeto")).toBeVisible();
    await twoFrames(page);
    await stays(place);
    await expect(viewSelect(page)).toHaveValue("canvas");
  });
}

test("only Code waits for the install before sending, and keeps the text", async ({ page }) => {
  const reason = "Aguarde a instalação das dependências.";
  await create(page);
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  const input = page.getByRole("textbox", { name: "Pedido ao agente" });
  const submit = button(page, "Enviar pedido");
  await expect(page.getByText(reason)).toBeHidden();
  await input.fill("Crie um cabeçalho");
  await expect(submit).toBeEnabled();
  await input.press("Enter");
  await expect(page.getByRole("log")).toContainText("Resposta de design");

  await openDeveloper(page);
  await expect(page.getByText(reason)).toBeVisible();
  await input.fill("Ajuste o botão");
  await expect(submit).toBeDisabled();
  await input.press("Enter");
  await twoFrames(page);
  await expect(input).toHaveValue("Ajuste o botão");
  expect((await read(page, "prompts")).map(({ mode }) => mode)).toEqual(["design"]);

  await finishInstall(page);
  await expect(page.getByText(reason)).toHaveCount(0);
  await expect(input).toHaveValue("Ajuste o botão");
  await submit.click();
  await expect(page.getByRole("log")).toContainText("Resposta de code");
});

const manager = (page) => page.getByRole("dialog", { name: "Design Systems" });
const question = (page) => page.getByRole("dialog", { name: "Trocar o Design System?" });
const profileButton = (page) => bar(page).getByTitle("Trocar Design System do projeto");
const missingText = "2 componentes de Material 3 não existem neste projeto, e nada será convertido.";

// Material 3 needs a library that the created project does not have.
async function createWithProfiles(page, missing = ["@mui/material"]) {
  await page.evaluate(async (imports) => {
    window.installSteps = [];
    const { designSystems } = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
    const component = (name) => ({
      id: name, name, filePath: "", importPath: "@mui/material", exportType: "named", description: null, props: [], sourcePreview: "",
    });
    designSystems.push({
      ...structuredClone(designSystems[0]), id: "material", name: "Material 3", brandColor: "#6750a4", isBuiltin: false,
      description: "", promptGuidelines: "",
      catalogComponents: [component("Button"), component("Chip")],
    });
    designSystems.push({ ...structuredClone(designSystems[0]), id: "outro", name: "Outro" });
    window.missingImports = { material: imports };
  }, missing);
  await create(page);
  await expect(run(page)).toBeEnabled();
}
const active = (page) => page.evaluate(async () =>
  (await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {})).activeDesignSystemId);
async function pick(page, name = "Material 3") {
  await profileButton(page).click();
  // The trigger comes first and has the name of the active profile.
  await bar(page).getByRole("button", { name: new RegExp(`^${name}`) }).last().click();
}
async function openManager(page) {
  await profileButton(page).click();
  await button(bar(page), "Criar / Gerenciar Design Systems...").click();
  await manager(page).getByRole("listitem").filter({ hasText: "Material 3" }).getByRole("button").first().click();
}

test("switching to a profile that the app does not have asks first", async ({ page }) => {
  await createWithProfiles(page);
  await pick(page);
  await expect(question(page)).toContainText(missingText);
  await expect(button(question(page), "Cancelar")).toBeFocused();
  await button(question(page), "Cancelar").click();
  await expect(question(page)).toHaveCount(0);
  await expect(profileButton(page)).toBeFocused();
  await expect(profileButton(page)).toContainText("shadcn/ui");
  await expect(page.getByText(/Design System ativo/)).toHaveCount(0);
  expect(await active(page)).toBe("shadcn");

  await pick(page);
  await page.keyboard.press("Escape");
  await expect(question(page)).toHaveCount(0);
  expect(await active(page)).toBe("shadcn");

  await pick(page);
  await button(question(page), "Trocar mesmo assim").click();
  await expect(profileButton(page)).toContainText("Material 3");
  await expect(page.getByText("Design System ativo: Material 3")).toBeVisible();
  expect(await active(page)).toBe("material");
  // Nothing is installed or converted.
  expect(await commands(page)).toEqual(["install_dependencies"]);
});

test("switching asks nothing when no component is missing", async ({ page }) => {
  await createWithProfiles(page, []);
  await pick(page);
  await expect(profileButton(page)).toContainText("Material 3");
  await expect(question(page)).toHaveCount(0);
  expect(await read(page, "importChecks")).toEqual(["material"]);
});

test("switching still works when the project cannot be checked, and says so", async ({ page }) => {
  await createWithProfiles(page);
  await page.evaluate(() => { window.importCheckError = "Falha de leitura"; });
  await pick(page);
  await expect(profileButton(page)).toContainText("Material 3");
  await expect(page.getByText("Não foi possível verificar se os componentes existem neste projeto.")).toBeVisible();
  await expect(question(page)).toHaveCount(0);
});

test("the manager itself says that the project could not be checked", async ({ page }) => {
  await createWithProfiles(page);
  await page.evaluate(() => { window.importCheckError = "Falha de leitura"; });
  const unverified = manager(page).getByText("Não foi possível verificar se os componentes existem neste projeto.");
  await openManager(page);
  await button(manager(page), "Usar este DS").click();
  await expect(unverified).toBeVisible();
  await expect(unverified).toHaveClass(/text-warning/);

  await manager(page).getByRole("listitem").filter({ hasText: "Outro" }).getByRole("button").first().click();
  await manager(page).getByLabel("Nome do novo componente").fill("Fab");
  await button(manager(page), "+ Cadastrar").click();
  await expect(manager(page).getByText("Componente <Fab /> adicionado ao catálogo de Outro.", { exact: true })).toHaveClass(/text-success/);
  await expect(unverified).toHaveClass(/text-warning/);
});

test("the last profile chosen wins while an earlier one is still being checked", async ({ page }) => {
  await createWithProfiles(page);
  const check = await holdAnswer(page, "unresolved_profile_imports");
  await pick(page);
  await check.held();
  await pick(page, "Outro");
  await expect(profileButton(page)).toContainText("Outro");
  await check.release();
  await expect(question(page)).toHaveCount(0);
  await expect(profileButton(page)).toContainText("Outro");
});

test("choosing the active profile again gives up a switch that is still being checked", async ({ page }) => {
  await createWithProfiles(page);
  const check = await holdAnswer(page, "unresolved_profile_imports");
  await pick(page);
  await check.held();
  await pick(page, "shadcn/ui");
  await check.release();
  await expect(question(page)).toHaveCount(0);
  expect(await active(page)).toBe("shadcn");
});

test("deleting a profile gives up a switch that is still being checked", async ({ page }) => {
  await createWithProfiles(page);
  const check = await holdAnswer(page, "unresolved_profile_imports");
  await pick(page);
  await check.held();
  await openManager(page);
  await button(manager(page), "Excluir Material 3").click();
  await expect(manager(page).getByRole("list", { name: "Design Systems disponíveis" }).getByRole("listitem")).toHaveCount(2);
  await check.release();
  await twoFrames(page);
  await expect(question(page)).toHaveCount(0);
  expect(await active(page)).toBe("shadcn");
});

test("a project opened during the check is not switched", async ({ page }) => {
  await createWithProfiles(page);
  const check = await holdAnswer(page, "unresolved_profile_imports");
  await pick(page);
  await check.held();
  await open(page, blog);
  await check.release();
  await expect(question(page)).toHaveCount(0);
  await expect(profileButton(page)).toContainText("shadcn/ui");
});

test("the manager stays as it was when the switch is cancelled", async ({ page }) => {
  await createWithProfiles(page);
  await openManager(page);
  const use = button(manager(page), "Usar este DS");
  await use.click();
  await expect(question(page)).toContainText(missingText);
  await button(question(page), "Cancelar").click();
  await expect(use).toBeEnabled();
  await expect(use).toBeFocused();

  // These would otherwise change the profile that is still active.
  await manager(page).getByLabel("Nome do novo componente").fill("Fab");
  await button(manager(page), "+ Cadastrar").click();
  await button(question(page), "Cancelar").click();
  await expect(manager(page).getByLabel("Nome do novo componente")).toHaveValue("Fab");
  await expect(manager(page).getByText(/adicionado ao catálogo/)).toHaveCount(0);

  // The manager closes and Tokens opens only for the profile that was chosen.
  const tokens = button(manager(page), "Gerenciar tokens com o agente");
  await tokens.click();
  await button(question(page), "Cancelar").click();
  await expect(tokens).toBeVisible();
  await expect(viewSelect(page)).toHaveValue("canvas");
  expect(await active(page)).toBe("shadcn");
  expect(await read(page, "designSystemRequests")).toEqual([]);

  await tokens.click();
  await button(question(page), "Trocar mesmo assim").click();
  await expect(manager(page)).toHaveCount(0);
  await expect(viewSelect(page)).toHaveValue("canvas");
  await expect(button(canvasTools(page), "Tokens")).toHaveAttribute("aria-current", "page");
  await expect(profileButton(page)).toContainText("Material 3");
});

test("the manager keeps the focus when the button of the switch is gone", async ({ page }) => {
  await createWithProfiles(page);
  await openManager(page);
  await button(manager(page), "Usar este DS").click();
  await button(question(page), "Trocar mesmo assim").click();
  await expect(manager(page).getByRole("listitem").filter({ hasText: "Material 3" }).getByRole("button")).toBeFocused();
});

for (const [missing, notice] of [
  [["@mui/material"], "2 componentes de Material 3 não existem neste projeto."],
  [[], null],
]) {
  test(`the manager says after creating and deleting that ${notice ? "components are" : "nothing is"} missing`, async ({ page }) => {
    await createWithProfiles(page, missing);
    // Material 3 is what becomes active when the current one is deleted.
    await page.evaluate(async () => {
      const { designSystems } = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
      designSystems.unshift(designSystems.splice(1, 1)[0]);
      window.missingImports["custom-ui"] = window.missingImports.material;
    });
    await openManager(page);
    await button(manager(page), "Clonar").click();
    await manager(page).getByLabel("Nome do Design System").fill("Marca");
    await button(manager(page), "Criar e ativar").click();
    await expect(manager(page).getByText('Design System "Marca" criado e ativado!')).toHaveClass(/text-success/);
    const warning = manager(page).getByText(/neste projeto\.$/);
    if (notice) await expect(warning).toHaveText("2 componentes de Marca não existem neste projeto.");
    else await expect(warning).toHaveCount(0);
    await expect(question(page)).toHaveCount(0);

    await button(manager(page), "Excluir Marca").click();
    await expect(profileButton(page)).toContainText("Material 3");
    if (notice) {
      await expect(warning).toHaveText(`Material 3 agora é o Design System ativo. ${notice}`);
      await expect(warning).toHaveClass(/text-warning/);
    } else await expect(warning).toHaveCount(0);
    await expect(question(page)).toHaveCount(0);
  });
}

test("deleting a profile that is not active checks nothing", async ({ page }) => {
  await createWithProfiles(page);
  await openManager(page);
  await button(manager(page), "Excluir Material 3").click();
  await expect(manager(page).getByRole("list", { name: "Design Systems disponíveis" }).getByRole("listitem")).toHaveCount(2);
  expect(await read(page, "importChecks")).toEqual([]);
});

test("the output of the project lists what the active profile lacks", async ({ page }) => {
  await createWithProfiles(page, ["@/components/Card", "@mui/material\n"]);
  await pick(page);
  await button(question(page), "Trocar mesmo assim").click();
  await run(page).click();
  await expectAppOpenOnce(page);
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), "Ver detalhes").click();
  const output = page.getByRole("region", { name: "Saída do servidor local" });
  await expect(output).toContainText("Importações de Material 3 que não existem neste projeto");
  await expect(output.getByRole("listitem")).toHaveText(["@/components/Card", "@mui/material⏎"]);
  await pick(page, "shadcn/ui");
  await expect(output.getByRole("listitem")).toHaveCount(0);
});

test("the manager keeps one shadcn entry and several registries when switching libraries", async ({ page }) => {
  await page.evaluate(async () => {
    const { designSystems: [ds] } = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
    const shared = { ...ds, description: "", promptGuidelines: "" };
    window.projectDocuments = {
      activeDesignSystemId: "shadcn-base-ui",
      designSystems: [
        { ...shared, id: "shadcn-ui" },
        { ...shared, id: "shadcn-base-ui", primitives: "base-ui" },
      ],
      detectedShadcn: { uiAlias: "@app/ui", registries: ["@studio", "@cupertinoui"], base: "base" },
      componentCatalog: {
        localComponents: [],
        libraries: { declared: ["base", "aria"], byFile: { "Button.tsx": ["radix"], "Dialog.tsx": ["base"] } },
      },
    };
    window.registryImport = {
      detectedBases: ["radix", "base", "aria"],
      components: [{
        id: "picker", name: "Picker", importPath: "@/components/ui/picker", filePath: "src/components/ui/picker.tsx",
        exportType: "named", props: [], description: null, sourcePreview: "",
      }],
    };
    window.dialogPath = "/projects/Existing";
  });
  await button(page, "Abrir projeto").click();
  await profileButton(page).click();
  await expect(bar(page).getByText("Design Systems (1)")).toBeVisible();
  await expect(bar(page).getByText(/Detecção automática ·/)).toBeVisible();
  await button(bar(page), "Criar / Gerenciar Design Systems...").click();
  const dialog = manager(page);
  await expect(dialog.getByRole("listitem").filter({ hasText: "shadcn/ui" })).toHaveCount(1);
  const registries = dialog.getByRole("list", { name: "Registries do projeto" }).getByRole("listitem");
  await expect(registries).toHaveText(["@shadcn", "@studio", "@cupertinoui"]);
  const detected = dialog.getByRole("region", { name: "Bibliotecas detectadas" });
  await expect(detected).toContainText("Radix UI1 arquivo");
  await expect(detected).toContainText("Base UI1 arquivo · package.json · components.json");
  await expect(detected).toContainText("React Ariapackage.json");
  await expect(button(dialog, "Base UI")).toBeHidden();
  expect(await read(page, "importChecks")).toEqual([]);
  await dialog.getByText("Opções avançadas", { exact: true }).click();
  await expect(button(dialog, "Base UI")).toHaveAttribute("aria-pressed", "true");
  await dialog.getByLabel("Descrição", { exact: true }).fill("Rascunho");
  await button(dialog, "Radix UI").click();
  await expect(button(dialog, "Radix UI")).toHaveAttribute("aria-pressed", "true");
  expect(await active(page)).toBe("shadcn-ui");
  await expect(dialog.getByText(/O components.json usa outra base/)).toBeVisible();
  await expect(dialog.getByLabel("Descrição", { exact: true })).toHaveValue("Rascunho");
  await expect(registries).toHaveText(["@shadcn", "@studio", "@cupertinoui"]);
  await button(dialog, "Aplicar configuração").click();
  await expect(button(dialog, "Base UI")).toHaveAttribute("aria-pressed", "true");
  await twoFrames(page);
  await expect(dialog.getByLabel("Prefixo de importação")).toHaveValue("@app/ui");
  expect(await active(page)).toBe("shadcn-base-ui");
  expect(await read(page, "shadcnRequests")).toEqual([]);
  await dialog.getByLabel("URL, caminho ou JSON do shadcn registry.json").fill("registry.json");
  await button(dialog, "Importar registry.json").click();
  await expect(dialog.getByRole("status")).toContainText("Radix UI, Base UI, React Aria");
  await expect(dialog.getByText("<Picker />")).toBeVisible();
  await expect(button(dialog, "Base UI")).toHaveAttribute("aria-pressed", "true");
  expect(await read(page, "shadcnRequests")).toEqual(["import_shadcn_registry"]);
  expect(await commands(page)).toEqual([]);
});

test("a new shadcn project uses Radix automatically after opening a Base UI project", async ({ page }) => {
  await page.evaluate(async () => {
    const { designSystems: [ds] } = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
    window.projectDocuments = {
      activeDesignSystemId: "shadcn-base-ui",
      designSystems: [
        { ...ds, id: "shadcn-base-ui", primitives: "base-ui" },
        { ...ds, id: "shadcn-ui" },
      ],
      detectedShadcn: { uiAlias: "@/components/ui", registries: [], base: "base" },
    };
    window.dialogPath = "/projects/Previous";
  });
  await button(page, "Abrir projeto").click();
  await button(page, "Projetos").click();
  expect(await active(page)).toBe("shadcn-base-ui");
  await page.evaluate(() => { window.dialogPath = "/projects"; });
  await create(page);
  expect(await active(page)).toBe("shadcn-ui");
});

test("external library and registry changes update an open manager without losing its draft", async ({ page }) => {
  await page.evaluate(async () => {
    const { designSystems: [ds] } = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
    window.dialogPath = "/projects/External";
    window.projectDocuments = {
      activeDesignSystemId: "shadcn-ui",
      designSystems: [{ ...ds, id: "shadcn-ui", promptGuidelines: "", description: "" }],
      detectedShadcn: { uiAlias: "@app/ui", registries: [], base: "radix" },
      componentCatalog: { localComponents: [], libraries: { declared: ["radix"], byFile: {} } },
    };
  });
  await button(page, "Abrir projeto").click();
  await profileButton(page).click();
  await button(bar(page), "Criar / Gerenciar Design Systems...").click();
  const dialog = manager(page);
  const detected = dialog.getByRole("region", { name: "Bibliotecas detectadas" });
  const draft = dialog.getByLabel("Descrição", { exact: true });
  await expect(detected).toContainText("Radix UI");
  await draft.fill("Rascunho local");
  await page.evaluate(() => window.emitCatalogUpdate({
    detectedShadcn: { uiAlias: "@app/ui", registries: ["@studio"], base: "base" },
    componentCatalog: { localComponents: [], libraries: { declared: ["aria"], byFile: { "Button.tsx": ["base"] } } },
  }));
  await expect(detected).toContainText("Base UI1 arquivo · components.json");
  await expect(detected).toContainText("React Ariapackage.json");
  await expect(detected).not.toContainText("Radix UI");
  await expect(dialog.getByRole("list", { name: "Registries do projeto" })).toContainText("@studio");
  await page.evaluate(() => {
    window.emitCatalogUpdate({ targetRepoPath: "/projects/Old", detectedShadcn: null });
    window.emitCatalogUpdate({ activeDesignSystemId: "shadcn-base-ui", detectedShadcn: null });
  });
  await twoFrames(page);
  await expect(detected).toContainText("components.json");
  await page.evaluate(() => window.emitCatalogUpdate({
    detectedShadcn: null,
    componentCatalog: { localComponents: [], libraries: { declared: [], byFile: {} } },
  }));
  await expect(detected).toContainText("Nenhuma biblioteca identificada");
  await expect(dialog.getByText("@studio", { exact: true })).toBeHidden();
  await expect(draft).toHaveValue("Rascunho local");
  expect(await active(page)).toBe("shadcn-ui");
  expect(await read(page, "shadcnRequests")).toEqual([]);
});

test("a chosen .fig shows its thumbnail and size before anything is created", async ({ page }) => {
  await page.evaluate(() => {
    window.figPreview = {
      bytes: 269_620_138, images: 341,
      thumbnail: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='225'%3E%3Crect width='400' height='225' fill='teal'/%3E%3C/svg%3E",
    };
    window.dialogPath = "/downloads/Material Dashboard (Community).fig";
  });
  await chooseDesign(page, "Importar do Figma");
  const file = page.getByRole("button", { name: /^Arquivo do Figma/ });
  await file.click();
  await expect(page.getByRole("img", { name: "Miniatura de Material Dashboard (Community).fig" })).toBeVisible();
  await expect(page.getByText("270 MB · 341 imagens")).toBeVisible();
  const name = page.getByLabel("Nome do projeto");
  await expect(name).toHaveValue("Material Dashboard");
  expect(await commands(page)).toEqual([]);

  // Another file replaces the suggestion, but not a name that the person wrote.
  await page.evaluate(() => { window.dialogPath = "/downloads/Loja.fig"; window.figPreview = null; });
  await file.click();
  await expect(name).toHaveValue("Loja");
  await expect(page.getByText("Este arquivo não traz miniatura.")).toBeVisible();
  await name.fill("Minha loja");
  await page.evaluate(() => { window.dialogPath = "/downloads/Outra.fig"; });
  await file.click();
  await expect(name).toHaveValue("Minha loja");

  await page.evaluate(() => { window.figPreviewError = "Invalid input: Escolha uma cópia local do Figma com extensão .fig."; });
  await file.click();
  await expect(page.getByRole("alert")).toHaveText("Escolha uma cópia local do Figma com extensão .fig.");
  await expect(file).toHaveAccessibleName("Arquivo do Figma Outra.fig");
});

test("the creation says which step it is in", async ({ page }) => {
  await page.evaluate(() => {
    window.creationStep = "copying";
    window.creationGate = new Promise((resolve) => { window.finishCreation = resolve; });
  });
  await chooseDesign(page, "Em branco");
  await page.getByLabel("Nome do projeto").fill("Vitrine");
  await page.getByLabel("Local da nova pasta").click();
  await button(page, "Criar projeto").click();
  const status = page.getByRole("status").filter({ hasText: "Etapa 3 de 4" });
  await expect(status).toHaveText("Copiando os arquivos para a pasta… Etapa 3 de 4");
  await expect(status).toBeInViewport();
  await page.evaluate(() => window.finishCreation());
  await expect(page.getByTitle(`Trocar repositório de código · ${vitrine}`)).toBeVisible();
});

test("who only has the link of a template reaches the file and leaves the credit in the project", async ({ page }) => {
  await chooseDesign(page, "Importar do Figma");
  const link = page.getByLabel("Link da Community");
  await expect(button(page, "Abrir")).toBeDisabled();
  await link.fill("https://www.figma.com/design/abc");
  await expect(link).toHaveAttribute("aria-invalid", "true");
  await expect(button(page, "Abrir")).toBeDisabled();
  await expect(page.getByLabel("Licença")).toBeHidden();

  await link.fill("https://www.figma.com/community/file/1449/painel?fuid=99");
  const steps = page.getByRole("region", { name: "Do link ao arquivo" }).getByRole("listitem");
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(2)).toContainText("Save local copy");
  await button(page, "Abrir").click();
  expect(await read(page, "openedPages")).toEqual(["https://www.figma.com/community/file/1449/painel"]);

  await page.evaluate(() => { window.dialogPath = "/downloads/Painel (Community).fig"; });
  await page.getByRole("button", { name: /^Arquivo do Figma/ }).click();
  await expect(steps).toHaveCount(0);
  await page.getByLabel("Autor").fill("Estúdio Azul");
  await page.getByLabel("Licença").fill("CC BY 4.0");
  await page.evaluate(() => { window.dialogPath = "/projects"; });
  await page.getByLabel("Local da nova pasta").click();
  await button(page, "Criar projeto").click();
  await expect(page.getByTitle("Trocar repositório de código · /projects/Painel")).toBeVisible();
  expect((await read(page, "projectRequests")).at(-1).source).toEqual({
    mode: "figma", path: "/downloads/Painel (Community).fig",
    origin: { title: "Painel", url: "https://www.figma.com/community/file/1449/painel", author: "Estúdio Azul", license: "CC BY 4.0" },
  });
});

test("a created project shown in Tarefas opens its app after the install, shared with the agent", async ({ page }) => {
  await create(page);
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await openDeveloper(page);
  await twoFrames(page);
  expect(await commands(page)).toEqual(["install_dependencies"]);
  await finishInstall(page);
  await expectAppOpenOnce(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(failure(page)).toHaveCount(0);
  expect(await commands(page)).toEqual(["install_dependencies", "start_dev_server"]);
  expect(await opened(page)).toMatchObject([{ share: true }]);
  await expect(browser(page).getByText("Compartilhado com o agente", { exact: true })).toBeVisible();

  // The next openings are of a project like any other, and keep the page shared.
  await open(page, "/projects/Blog");
  await open(page, vitrine);
  await expect(browser(page).getByRole("img")).toBeVisible();
  await expect.poll(() => opened(page)).toMatchObject([{ share: true }, { share: true }]);
  expect(await commands(page)).toEqual(["install_dependencies", "start_dev_server", "start_dev_server"]);
});

test("a created project does not follow the sharing of an older one in the same folder", async ({ page }) => {
  await page.evaluate((project) => {
    localStorage.setItem("braid.browser-sharing", JSON.stringify([{ project, value: false }]));
  }, vitrine);
  await create(page);
  await openDeveloper(page);
  await finishInstall(page);
  await expectAppOpenOnce(page);
  expect(await opened(page)).toMatchObject([{ share: true }]);
});

test("a created project does not follow the script of an older one in the same folder", async ({ page }) => {
  await page.evaluate((project) => {
    localStorage.setItem("braid.project-scripts", JSON.stringify([{ project, value: "root:demo" }]));
  }, vitrine);
  await create(page);
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await page.evaluate(() => {
    const [dev] = window.devServerPlan.targets;
    window.devServerPlan.targets.push({
      ...structuredClone(dev), id: "root:demo", name: "demo", scriptName: "demo", install: { ...dev.install, state: "ready" },
    });
  });
  await openDeveloper(page);
  await finishInstall(page);
  await expect(browser(page)).toContainText("Escolha o script que roda este projeto.");
  await twoFrames(page);
  expect(await commands(page)).toEqual(["install_dependencies"]);
});

test("a created project whose install fails starts nothing in Tarefas", async ({ page }) => {
  const offline = "Não foi possível baixar as bibliotecas. Verifique a internet e tente novamente.";
  await create(page);
  await openDeveloper(page);
  await finishInstall(page, { error: offline });
  await expect(browser(page).getByText(offline)).toHaveCount(1);
  await twoFrames(page);
  await expect(page.getByRole("region", { name: "Saída do servidor local" })).toHaveCount(0);
  await expect(failure(page)).toHaveCount(0);
  expect(await commands(page)).toEqual(["install_dependencies"]);
  expect(await opened(page)).toEqual([]);
});

// Starting from code.

const wish = "Uma loja com catálogo, carrinho e pagamento.";
const hold = "O app está abrindo. Seu pedido já pode ser escrito.";
const installHold = "Aguarde a instalação das dependências.";
const chat = (page) => page.getByRole("textbox", { name: "Pedido ao agente" });
const send = (page) => page.getByRole("button", { name: "Enviar pedido", exact: true });
const heading = (page, name) => page.getByRole("heading", { level: 1, name, exact: true });
const prompts = async (page) => (await read(page, "prompts")).map(({ prompt, attachFrameNodeId }) => ({ prompt, attachFrameNodeId }));
const wishField = (page) => page.getByLabel("O que você quer criar?");
const card = (page, name) => page.getByRole("button", { name: new RegExp(`^${name}`) });

async function fillFromCode(page, text = wish) {
  await card(page, "Começar pelo código").click();
  await page.getByLabel("Nome do projeto").fill("Vitrine");
  await page.getByLabel("Local da nova pasta").click();
  await wishField(page).fill(text);
}

async function createFromCode(page, text) {
  await fillFromCode(page, text);
  await button(page, "Criar projeto").click();
  await expect(page.getByTitle(`Trocar repositório de código · ${vitrine}`)).toBeVisible();
}

async function expectHeld(page, reason = hold) {
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await chat(page).press("Enter");
  await twoFrames(page);
  expect(await read(page, "prompts")).toEqual([]);
}

/** Sends what is in the field, which has to reach the agent. */
async function expectSends(page, text = wish) {
  await expect(chat(page)).toHaveValue(text);
  await expect(page.getByText(hold, { exact: true })).toHaveCount(0);
  await send(page).click();
  await expect.poll(() => prompts(page)).toEqual([{ prompt: text, attachFrameNodeId: null }]);
}

test("asks where to begin", async ({ page }) => {
  await expect(card(page, "Começar pelo código")).toContainText("peça as telas ao agente");
  await expect(card(page, "Começar pelo design")).toContainText("Canvas");
  await expect(card(page, "Em branco")).toHaveCount(0);

  await card(page, "Começar pelo design").click();
  await expect(heading(page, "Começar pelo design")).toBeFocused();
  await expect(card(page, "Em branco")).toContainText("Comece com uma tela vazia no tamanho que escolher.");
  await expect(card(page, "Usar template")).toContainText("Escolha uma tela pronta para o seu Design System.");
  await expect(card(page, "Importar do Figma")).toContainText("Escolha um arquivo .fig para editar uma cópia no novo projeto.");

  for (const [option, title] of [["Em branco", "Projeto em branco"], ["Usar template", "Criar com template"], ["Importar do Figma", "Importar do Figma"]]) {
    await card(page, option).click();
    await expect(heading(page, title)).toBeFocused();
    await button(page, "Começar pelo design").click();
    await expect(heading(page, "Começar pelo design")).toBeFocused();
  }
});

test("each step goes back to where the person came from", async ({ page }) => {
  const home = heading(page, "Projetos");
  const design = heading(page, "Começar pelo design");
  for (const back of [
    () => button(page, "Começar pelo design").click(),
    () => button(page, "Cancelar").click(),
    () => page.keyboard.press("Escape"),
  ]) {
    await chooseDesign(page, "Em branco");
    await back();
    await expect(design).toBeFocused();
    await button(page, "Projetos").click();
    await expect(home).toBeFocused();
  }
  for (const back of [
    () => button(page, "Projetos").click(),
    () => button(page, "Cancelar").click(),
    () => page.keyboard.press("Escape"),
  ]) {
    await card(page, "Começar pelo código").click();
    await expect(heading(page, "Começar pelo código")).toBeFocused();
    await back();
    await expect(home).toBeFocused();
  }
  // A key held down repeats, and only its first press goes back.
  await chooseDesign(page, "Em branco");
  for (let press = 0; press < 3; press++) await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await expect(design).toBeFocused();
  await button(page, "Projetos").click();
  // A second Esc in a row must not close the screen itself.
  await chooseDesign(page, "Em branco");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(home).toBeVisible();
});

test("saves a personal template from Figma under the chosen profile and removes only that template", async ({ page }) => {
  await page.addInitScript(() => {
    window.personalTemplates = [
      { id: "mine", name: "Vitrine", origin: "agent", profileId: "loja", profileName: "Loja", brandColor: "#445566" },
    ];
    window.dialogPath = "/downloads/Carrinho.fig";
  });
  await page.reload();
  const existing = page.getByRole("button", { name: /^Criar projeto com Vitrine/ });
  await expect(existing).toBeVisible();
  await button(page, "Criar template").click();
  await button(page, "Arquivo Figma").click();
  const profile = page.getByLabel("Design System", { exact: true });
  await profile.selectOption("loja");
  await button(page, "Arquivo do Figma Selecionar arquivo .fig").click();
  await expect(page.getByTitle("Tela importada", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Nome do template")).toHaveValue("Carrinho");
  expect(await page.evaluate(() => window.templateStudio.prepared)).toMatchObject([{
    choice: { id: "loja", templateId: "mine" }, input: { origin: "figma", path: "/downloads/Carrinho.fig" },
  }]);
  await button(page, "Salvar template").click();
  await expect(page.getByText(/Template salvo em/)).toBeVisible();
  await expect(profile).toHaveValue("loja");
  const templates = page.getByRole("combobox", { name: "Template", exact: true });
  await expect(templates.locator("option:checked")).toHaveText("Carrinho");
  await expect(page.getByTitle("Tela importada", { exact: true })).toBeVisible();
  await profile.selectOption("shadcn");
  await expect(templates.getByRole("option", { name: "Carrinho" })).toHaveCount(0);
  await button(page, "Projetos").click();
  const remove = button(page, "Excluir template Carrinho de Loja");
  await remove.click();
  await expect(remove).toBeEnabled();
  expect(await read(page, "confirmRequests")).toMatchObject([{ title: "Excluir o template “Carrinho”?" }]);
  await page.evaluate(() => { window.confirmAnswer = true; });
  await remove.click();
  await expect(remove).toHaveCount(0);
  await expect(existing).toBeVisible();
  expect(await read(page, "personalTemplates")).toMatchObject([{ id: "mine" }]);
});

async function startTemplateAgent(page) {
  await button(page, "Criar template").click();
  await page.getByLabel("Nome do template").fill("Acesso");
  await page.getByLabel("O que o agente deve criar?").fill("Crie um login");
  await button(page, "Gerar prévia").click();
  await expect.poll(() => page.evaluate(() => !!window.templateStudio.generation)).toBe(true);
  await page.evaluate(() => window.templateStudio.generation.emit({ eventType: "connected" }));
  await expect(page.getByText("Gerando a tela com shadcn/ui…")).toBeVisible();
}

test("routes each permission to the template agent before accepting its draft", async ({ page }) => {
  await startTemplateAgent(page);
  await page.evaluate(() => {
    for (const id of ["layout", "texto"]) {
      window.templateStudio.generation.emit({
        eventType: "permission_request", session_id: "template", request_id: id, title: `Criar ${id}?`,
        options: [
          { optionId: `yes-${id}`, name: "Allow once", kind: "allow_once" },
          { optionId: `no-${id}`, name: "Reject once", kind: "reject_once" },
        ],
      });
    }
  });
  await button(page.getByText("Criar texto?").locator(".."), "Recusar").click();
  await expect(page.getByText("Criar texto?")).toHaveCount(0);
  await button(page, "Permitir uma vez").click();
  await expect(page.getByText("O agente pede permissão")).toHaveCount(0);
  expect(await page.evaluate(() => window.templateStudio.responses)).toEqual([
    { requestId: "texto", optionId: "no-texto" }, { requestId: "layout", optionId: "yes-layout" },
  ]);
  expect(await read(page, "permissionResponses")).toEqual([]);
  await page.evaluate(() => window.templateStudio.generation.finish("Login gerado"));
  await expect(page.getByTitle("Login gerado")).toBeVisible();
  await button(page, "Salvar template").click();
  await expect(page.getByText(/Template salvo em/)).toBeVisible();
  expect(await read(page, "personalTemplates")).toMatchObject([{ name: "Acesso", origin: "agent", profileId: "shadcn" }]);
});

test("the template builder signs in to Codex and goes on with the preview", async ({ page }) => {
  await page.evaluate(() => { window.codexAccount = false; });
  await button(page, "Criar template").click();
  await button(page, "Configurar agente").click();
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await dialog.getByRole("radio", { name: /Codex/ }).check();
  await button(dialog, "Salvar configuração").click();
  await expect(dialog).toBeHidden();
  await page.getByLabel("Nome do template").fill("Acesso");
  await page.getByLabel("O que o agente deve criar?").fill("Crie um login");
  await button(page, "Gerar prévia").click();

  const card = page.getByRole("region", { name: "Entrar no Codex" });
  await button(card, "Entrar").click();
  await button(card, "Cancelar").click();
  await button(card, "Entrar").click();
  // The person can go on writing meanwhile.
  await page.getByLabel("O que o agente deve criar?").fill("Crie um cadastro");
  await expect(button(page, "Gerar prévia")).toBeDisabled();
  expect(await read(page, "signInRequests")).toEqual(["start", "cancel", "start"]);
  await page.evaluate(() => window.finishSignIn());
  await expect(card).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => !!window.templateStudio.generation)).toBe(true);
  expect(await page.evaluate(() => window.templateStudio.prepared)).toMatchObject([{ input: { prompt: "Crie um cadastro" } }]);
  await page.evaluate(() => window.templateStudio.generation.finish("Cadastro"));
  await expect(button(page, "Salvar template")).toBeEnabled();
});

test("the template builder updates the adapter, and the person can stop it and try again", async ({ page }) => {
  await button(page, "Criar template").click();
  await button(page, "Configurar agente").click();
  const dialog = page.getByRole("dialog", { name: "Configurações" });
  await dialog.getByRole("radio", { name: /Codex/ }).check();
  await button(dialog, "Salvar configuração").click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => {
    window.openedWorkspace().detectedAgents.find((it) => it.provider === "codex").install = "pending";
    window.slowInstall = true;
  });
  await page.getByLabel("Nome do template").fill("Acesso");
  await page.getByLabel("O que o agente deve criar?").fill("Crie um login");
  const progress = page.getByRole("status").filter({ hasText: "Instalando o Codex. Pode levar alguns minutos…" });
  await button(page, "Gerar prévia").click();
  await expect(progress).toBeVisible();
  await button(page, "Interromper geração").click();
  await expect(progress).toHaveCount(0);
  // The person stopped it, so there is nothing to tell.
  await expect(page.getByRole("alert")).toHaveCount(0);

  await button(page, "Gerar prévia").click();
  await expect(progress).toBeVisible();
  await page.evaluate(() => window.finishInstall());
  await expect(page.getByRole("status").filter({ hasText: "Conectando ao agente…" })).toBeVisible();
  await page.evaluate(() => window.templateStudio.generation.finish("Login"));
  await expect(button(page, "Salvar template")).toBeEnabled();
});

test("discards a late template draft after cancellation without showing or saving it", async ({ page }) => {
  await startTemplateAgent(page);
  await button(page, "Interromper geração").click();
  await expect.poll(() => page.evaluate(() => window.templateStudio.cancelled)).toBe(1);
  await page.evaluate(() => {
    const { generation } = window.templateStudio;
    generation.emit({ eventType: "session_update", tool_title: "Resposta tardia" });
    generation.finish("Rascunho tardio");
  });
  await expect(button(page, "Gerar prévia")).toBeEnabled();
  const state = await page.evaluate(() => {
    const { discarded, prepared, draft } = window.templateStudio;
    return { discarded, expected: prepared[0].id, draft };
  });
  expect(state.discarded).toEqual([state.expected]);
  expect(state.draft).toBeNull();
  await expect(page.getByTitle("Rascunho tardio")).toHaveCount(0);
  await expect(button(page, "Salvar template")).toHaveCount(0);
  await button(page, "Cancelar").click();
  await expect(heading(page, "Projetos")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Criar projeto com Acesso/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.personalTemplates ?? [])).toEqual([]);
});

test("a template of the person leads back to Projetos, unlike a builder opened from a form by design", async ({ page }) => {
  // The list is read when Projetos appears.
  await page.addInitScript(() => {
    window.personalTemplates = [{ id: "mine", name: "Minha vitrine", origin: "figma", profileId: "shadcn", profileName: "shadcn/ui", brandColor: "#18181b" }];
  });
  await page.reload();
  const home = heading(page, "Projetos");
  const fromList = () => page.getByRole("button", { name: /^Criar projeto com Minha vitrine/ }).click();
  await chooseDesign(page, "Usar template");
  await button(page, "Começar pelo design").click();
  await button(page, "Projetos").click();
  for (const back of [
    () => button(page, "Projetos").click(),
    () => button(page, "Cancelar").click(),
    () => page.keyboard.press("Escape"),
  ]) {
    await fromList();
    await expect(heading(page, "Criar com template")).toBeFocused();
    await back();
    await expect(home).toBeFocused();
  }
  // The builder opened from the form keeps the way the person had come.
  await chooseDesign(page, "Usar template");
  await button(page.locator("form"), "Criar template").click();
  await button(page, "Criar com template").click();
  await button(page, "Cancelar").click();
  await expect(heading(page, "Começar pelo design")).toBeFocused();
});

test("the form from code asks what to create, and says where the text goes", async ({ page }) => {
  await card(page, "Começar pelo código").click();
  const form = page.locator("form", { hasText: "Nome do projeto" });
  await expect(page.getByLabel("Nome do projeto")).toBeVisible();
  await expect(page.getByLabel("Local da nova pasta")).toBeVisible();
  await expect(page.getByLabel("Design System", { exact: true })).toBeVisible();
  await expect(wishField(page)).toHaveAccessibleName(/opcional/i);
  await expect(wishField(page)).toHaveAccessibleDescription(/chat do agente/);
  await expect(form).toContainText("O Braid cria um app React e instala as dependências.");
  expect(await commands(page)).toEqual([]);
});

test("a project from code opens the app with the draft ready", async ({ page }) => {
  // Every point where the request would be refused, or would start the conversation without the page.
  await page.evaluate(() => { window.installSteps = ["wait"]; window.devServerStayStarting = true; });
  const reading = await holdAnswer(page, "dev_server_state");
  await createFromCode(page);
  await expect(viewSelect(page)).toHaveValue("code");
  await expect(chat(page)).toHaveValue(wish);
  await reading.held();
  await expectHeld(page);
  const opening = await delay(page, "open_code_browser");
  await reading.release();
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await expect(page.getByText(installHold)).toHaveCount(0);
  await expectHeld(page);
  await finishInstall(page);
  await expect(run(page, "Iniciando o app…")).toBeVisible();
  await expectHeld(page);
  await page.evaluate(() => window.emitDevServerUpdate({ status: "running", url: "http://localhost:5173/", port: 5173 }));
  await opening.held();
  await expectHeld(page);
  // Only sending waits: the text can be changed meanwhile.
  await chat(page).fill(`${wish} Sem login.`);
  await opening.release();
  await expectAppOpenOnce(page);
  expect(await commands(page)).toEqual(["install_dependencies", "start_dev_server"]);
  expect(await opened(page)).toMatchObject([{ share: true }]);
  await openDesigner(page);
  await openDeveloper(page);
  await expectSends(page, `${wish} Sem login.`);
});

const tool = (name, ok) => ({ name, ok, version: null, required: null, helpUrl: "https://nodejs.org/pt-br/download" });

/** Each way the quiet opening gives up, with what the center says then. */
const exits = [
  {
    name: "a missing tool keeps the draft and releases the message",
    setup: (page) => page.evaluate((tools) => { window.projectEnvironment = tools; },
      { node: tool("Node.js", false), manager: tool("npm", false), chrome: tool("Google Chrome", true) }),
    reason: "Para rodar projetos, instale o Node.js 22.12 ou mais recente.",
  },
  {
    name: "a missing Chrome releases the message",
    setup: (page) => page.evaluate((tools) => { window.projectEnvironment = tools; window.installSteps = []; },
      { node: tool("Node.js", true), manager: tool("npm", true), chrome: tool("Google Chrome", false) }),
    reason: "Instale o Google Chrome para ver o app aqui.",
  },
  {
    name: "an install that fails releases the message",
    setup: (page) => page.evaluate(() => { window.installSteps = [{ error: "Não foi possível baixar as bibliotecas." }]; }),
    reason: "Não foi possível baixar as bibliotecas.",
  },
  {
    name: "a start that is refused releases the message",
    setup: (page) => page.evaluate(() => { window.installSteps = []; window.devServerStartError = "Invalid input: A porta 5173 está ocupada."; }),
    reason: "A porta 5173 está ocupada.",
  },
  {
    name: "a server that ends while starting releases the message",
    setup: (page) => page.evaluate(() => { window.installSteps = []; window.devServerStayStarting = true; }),
    during: async (page) => {
      await expect(run(page, "Iniciando o app…")).toBeVisible();
      await expectHeld(page);
      await page.evaluate(() => window.emitDevServerUpdate({ status: "error", error: "O Vite encerrou." }));
    },
    reason: "O Vite encerrou.",
  },
  {
    name: "a server stopped by the person releases the message",
    setup: (page) => page.evaluate(() => { window.installSteps = []; window.devServerStayStarting = true; }),
    during: async (page) => {
      await expect(run(page, "Iniciando o app…")).toBeVisible();
      await expectHeld(page);
      await button(server(page), "Parar servidor local").click();
    },
  },
  {
    name: "a project that could not be approved still releases the message",
    setup: (page) => page.evaluate(([folder, value]) => { window.devServerPlans = { [folder]: value }; }, [vitrine, plan(vitrine, "missing")]),
    reason: "Os comandos deste projeto ainda não foram aprovados.",
    offersRun: true,
  },
  {
    name: "a project that cannot be read still releases the message",
    setup: (page) => page.evaluate(() => {
      const tauri = window.__TAURI_INTERNALS__;
      const invoke = tauri.invoke;
      tauri.invoke = async (command, ...args) => {
        if (command === "dev_server_state") throw new Error("Invalid input: Não foi possível ler o package.json.");
        return invoke(command, ...args);
      };
    }),
    reason: "Não foi possível ler",
  },
  {
    name: "a page that cannot be opened releases the message",
    setup: (page) => page.evaluate(() => {
      window.installSteps = [];
      const tauri = window.__TAURI_INTERNALS__;
      const invoke = tauri.invoke;
      tauri.invoke = async (command, ...args) => {
        if (command === "open_code_browser") throw new Error("Invalid input: O Chrome não respondeu.");
        return invoke(command, ...args);
      };
    }),
    reason: "O Chrome não respondeu.",
  },
];

for (const { name, setup, during, reason, offersRun } of exits) {
  test(name, async ({ page }) => {
    await setup(page);
    // Held first, so that what is proven afterwards is the end of a hold.
    const reading = await holdAnswer(page, "dev_server_state");
    await createFromCode(page);
    await reading.held();
    await expectHeld(page);
    await reading.release();
    await during?.(page);
    if (reason) await expect(browser(page)).toContainText(reason);
    if (offersRun) await expect(button(browser(page), "Rodar projeto")).toBeEnabled();
    await expectSends(page);
  });
}

test("an empty description still creates the project", async ({ page }) => {
  await createFromCode(page, "  \n ");
  expect((await read(page, "projectRequests")).at(-1).source).toEqual({ mode: "code" });
  await expect(viewSelect(page)).toHaveValue("code");
  await openDeveloper(page);
  await expect(chat(page)).toHaveValue("");
});

test("what was written for the agent stays out of a project from design", async ({ page }) => {
  await fillFromCode(page);
  await button(page, "Cancelar").click();
  await chooseDesign(page, "Em branco");
  await button(page, "Criar projeto").click();
  await expect(page.getByTitle(`Trocar repositório de código · ${vitrine}`)).toBeVisible();
  await expect(viewSelect(page)).toHaveValue("canvas");
  await openDeveloper(page);
  await expect(chat(page)).toHaveValue("");
});

test("a project from design still waits for the install before sending", async ({ page }) => {
  await create(page);
  await openDeveloper(page);
  await chat(page).fill(wish);
  await expectHeld(page, installHold);
});

const sharing = (page, path) => page.evaluate((project) => {
  localStorage.setItem("braid.browser-sharing", JSON.stringify([{ project, value: true }]));
}, path);

for (const shared of [true, false]) {
  test(`an existing project ${shared ? "waits for its shared page" : "that opens apart does not wait"}`, async ({ page }) => {
    if (shared) await sharing(page, blog);
    const opening = await delay(page, "open_code_browser");
    const approved = plan(blog);
    Object.assign(approved.targets[0], { trusted: true });
    await page.evaluate(([folder, value]) => {
      window.dialogPath = folder;
      window.devServerPlans = { [folder]: value };
      window.projectDocuments = { documents: [] };
    }, [blog, approved]);
    await button(page, "Abrir projeto").click();
    await opening.held();
    await openDeveloper(page);
    await chat(page).fill(wish);
    if (shared) await expectHeld(page);
    else await expectSends(page);
    await opening.release();
    if (shared) await expectSends(page);
  });
}

test("a project entered while another was still opening is not held by it", async ({ page }) => {
  await page.evaluate(() => { window.installSteps = ["wait"]; });
  await createFromCode(page);
  await run(page, "Instalando dependências…").click();
  await expectHeld(page);
  // The next project is still being read, so it is settling too. It opens apart from the agent, and
  // only what the previous one left behind could make it wait.
  // It reopens in Tarefas, so that it is settling from its first frame.
  await page.evaluate((project) => {
    localStorage.setItem("braid.project-views", JSON.stringify([{ project, value: "developer" }]));
  }, blog);
  await button(page, "Projetos").click();
  const reading = await holdAnswer(page, "dev_server_state");
  await openFrom(page, blog);
  await reading.held();
  await expect(viewSelect(page)).toHaveValue("code");
  await openDeveloper(page);
  await chat(page).fill(wish);
  await expectSends(page);
});

// The person may run the project before it opened on its own. The message still waits for the page.
for (const [when, label] of [["installs", "Instalando dependências…"], ["starts", "Iniciando o app…"]]) {
  test(`a click while the new project ${when} keeps the message until the page opened`, async ({ page }) => {
    await page.evaluate((waits) => {
      window.installSteps = waits ? ["wait"] : [];
      window.devServerStayStarting = true;
    }, when === "installs");
    const opening = await delay(page, "open_code_browser");
    await createFromCode(page);
    await run(page, label).click();
    await expectHeld(page);
    if (when === "installs") {
      await finishInstall(page);
      await expect(run(page, "Iniciando o app…")).toBeVisible();
      await expectHeld(page);
    }
    await page.evaluate(() => window.emitDevServerUpdate({ status: "running", url: "http://localhost:5173/", port: 5173 }));
    await opening.held();
    await expectHeld(page);
    await opening.release();
    await expect(browser(page).getByRole("img")).toBeVisible();
    await expectSends(page);
    expect(await opened(page)).toMatchObject([{ share: true }]);
  });
}

const menuAction = async (page, name) => {
  await button(bar(page), "Mais opções do projeto").click();
  await button(menu(page), name).click();
};

test("a click that fails releases the message", async ({ page }) => {
  await createFromCode(page);
  await run(page, "Instalando dependências…").click();
  await expectHeld(page);
  await finishInstall(page, { error: "Não foi possível baixar as bibliotecas." });
  await expect(browser(page)).toContainText("Não foi possível baixar as bibliotecas.");
  await expectSends(page);
});

test("a click that is cancelled releases the message", async ({ page }) => {
  await createFromCode(page);
  await run(page, "Instalando dependências…").click();
  await expectHeld(page);
  await menuAction(page, "Cancelar");
  await expectSends(page);
});

test("stopping the server after a click releases the message", async ({ page }) => {
  await page.evaluate(() => { window.installSteps = []; window.devServerStayStarting = true; });
  await createFromCode(page);
  await run(page, "Iniciando o app…").click();
  await expectHeld(page);
  await button(server(page), "Parar servidor local").click();
  await expectSends(page);
});

test("closing what a click asked releases the message", async ({ page }) => {
  await createFromCode(page);
  await expect(run(page, "Instalando dependências…")).toBeVisible();
  await page.evaluate((tools) => { window.projectEnvironment = tools; },
    { node: tool("Node.js", false), manager: tool("npm", false), chrome: tool("Google Chrome", true) });
  await run(page, "Instalando dependências…").click();
  const question = page.getByRole("dialog", { name: "Falta instalar o Node.js" });
  await button(question, "Fechar").click();
  await expect(page.getByText(hold, { exact: true })).toHaveCount(0);
  // The install that goes on still holds it, for its own reason.
  await expect(page.getByText(installHold, { exact: true })).toBeVisible();
  await finishInstall(page);
  await expectSends(page);
});

test("running the project again after it opened does not hold the message", async ({ page }) => {
  await page.evaluate(() => { window.installSteps = []; });
  await createFromCode(page);
  await expectAppOpenOnce(page);
  await chat(page).fill(wish);
  await page.evaluate(() => { window.devServerStayStarting = true; });
  for (const again of [
    () => menuAction(page, "Reiniciar"),
    async () => {
      await button(server(page), "Parar servidor local").click();
      await run(page).click();
    },
  ]) {
    await again();
    await expect(run(page, "Iniciando o app…")).toBeVisible();
    await expect(page.getByText(hold, { exact: true })).toHaveCount(0);
    await expect(send(page)).toBeEnabled();
    await page.evaluate(() => window.emitDevServerUpdate({ status: "running", url: "http://localhost:5173/", port: 5173 }));
    await expect(run(page, "Ver app")).toBeVisible();
  }
  await expectSends(page);
});

/** Both views of a project from code, whose documents have no page at all. */
for (const [profile, documents] of [["shadcn-ui", 1], ["shadcn", 0]]) {
  test(`a project from code with ${documents ? "only an empty library" : "no document"} opens in both views`, async ({ page }) => {
    const errors = [];
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.evaluate(async (id) => {
      const state = await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {});
      state.designSystems[0].id = id;
    }, profile);
    await page.evaluate(() => { window.installSteps = []; });
    await createFromCode(page);
    await expectAppOpenOnce(page);
    expect(await page.evaluate(async () => (await window.__TAURI_INTERNALS__.invoke("get_workspace_state", {})).documents.length)).toBe(documents);
    await openDesigner(page, "canvas");
    await twoFrames(page);
    await openDesigner(page, "tokens");
    await openDesigner(page, "canvas");
    await openDeveloper(page, "files");
    await openDeveloper(page, "components");
    await openDeveloper(page, "app");
    await expect(chat(page)).toHaveValue(wish);
    expect(errors).toEqual([]);
  });
}

test("new projects follow the default, and the first request sends it", async ({ page }) => {
  await page.evaluate(() => {
    window.installSteps = ["done"];
    window.connectArguments = [];
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    tauri.invoke = (command, args) => {
      if (command === "acp_connect") window.connectArguments.push(args);
      return invoke(command, args);
    };
  });
  await create(page);
  await openDeveloper(page, "components");
  await button(page, "Plugins").click();
  const plugins = page.getByRole("region", { name: "Componentes", exact: true });
  await expect(plugins).toContainText("Segue o padrão do shadcn/ui");
  await expect(plugins.getByRole("switch", { name: "shadcn", exact: true })).toBeChecked();
  await expect(plugins).not.toContainText("Ainda não conectado");
  await openDeveloper(page, "app");
  await chat(page).fill("Confira a página");
  await send(page).click();
  await expect.poll(async () => (await prompts(page)).at(-1)?.prompt).toBe("Confira a página");
  expect((await read(page, "prompts")).at(-1)).not.toHaveProperty("excludedResources");
  // The app decides what the session receives, so the interface only says for whom it is.
  expect(await read(page, "connectArguments")).toEqual([{ mode: "code" }]);
  await openDeveloper(page, "components");
  await expect(plugins.getByRole("status").filter({ hasText: /mudan|desconectado/ })).toHaveCount(0);
});
