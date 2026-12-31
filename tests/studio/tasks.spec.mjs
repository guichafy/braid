import { test, expect, holdAnswer, origin, serveApp, twoFrames, openDesigner, viewSelect } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const panel = (page) => page.getByRole("complementary", { name: "Assistente de implementação" });
const list = (page) => panel(page).getByRole("list", { name: "Tarefas" });
const row = (page, title) => list(page).getByRole("button", { name: new RegExp(`^${title}`) });
const chat = (page) => page.getByRole("region", { name: "Chat de Tarefas" });
const prompt = (page) => chat(page).getByRole("textbox", { name: "Pedido ao agente" });
const heading = (page, name) => panel(page).getByRole("heading", { name, exact: true });
const back = (page) => button(panel(page), "Voltar às tarefas");
const toTasks = (page) => viewSelect(page).selectOption("code");
const read = (page, name) => page.evaluate((key) => window[key], name);
const kept = (page, key) => page.evaluate((name) => JSON.parse(localStorage.getItem(name)), key);

const shop = "/projects/Loja";
const copy = "/tasks/login/Loja";
const reason = "Aguarde o agente para trocar de tarefa.";

// Runs in the page: a project with one screen, and tasks in every state.
function installTasks() {
  const node = (id, nodeType, name, children = []) => ({
    docId: "telas", id, nodeType, name, width: 400, height: 300, x: 0, y: 0, rotation: 0, opacity: 1, visible: true,
    fills: [], strokes: [], effects: [], children, boundVariables: {}, variantProperties: {},
  });
  window.projectDocuments = { history: {}, documents: [{
    id: "telas", name: "Telas.fig", filePath: "/projects/Loja/design/Telas.fig", role: "screen", images: {}, components: {},
    variableCollections: [], variables: [], nodeCount: 4,
    pages: [node("1:0", "CANVAS", "Página", [node("1:1", "FRAME", "Checkout", [node("1:2", "TEXT", "Título")]), node("1:3", "FRAME", "Login")])],
  }] };
  const task = (id, title, state, more) => ({
    id, project: "/projects/Loja", title, description: "", state, context: [], base: { branch: "main", commit: "0".repeat(40) },
    branch: `braid/tarefa-${id}`, copy: state === "active" ? `/tasks/${id}/Loja` : null, carried: null, localFiles: {},
    requests: [], result: null, tip: null, files: [], createdAt: "2026-12-30T10:00:00Z", updatedAt: "2026-12-30T10:00:00Z", ...more,
  });
  window.tasks ??= [
    task("login", "Corrigir login", "active", { context: [
      { file: "design/Telas.fig", nodeId: "1:3", name: "Login" },
      { file: "design/Antigo.fig", nodeId: "9:9", name: "Perdida" },
    ] }),
    task("dates", "Filtro de datas", "active"),
    task("page", "Nova página", "draft", { branch: null, base: null, description: "Uma página de ajuda." }),
    task("menu", "Menu lateral", "done", { result: "abcdef1".padEnd(40, "0"),
      files: [{ path: "src/Menu.tsx", kind: "added" }, { path: "src/App.tsx", kind: "modified" }] }),
    task("banner", "Banner de Natal", "discarded"),
    { ...task("other", "De outro projeto", "active"), project: "/projects/Outra" },
  ];
  window.devServerPlans = Object.fromEntries(["/projects/Loja", "/tasks/login/Loja"].map((repoPath) => [repoPath, {
    repoPath, recommendedId: "root:dev", warnings: [],
    targets: [{
      id: "root:dev", name: "dev", framework: "vite", frameworkLabel: "Vite", packageManager: "npm", scriptName: "dev",
      scriptCommand: "vite", displayCommand: "npm run dev", cwdRelative: "", defaultPort: 5173, revision: "script-1",
      trusted: false, dependenciesInstalled: true, portBlocked: false,
    }],
  }]));
  window.devServerPlan = window.devServerPlans["/projects/Loja"];
}

async function openProject(page) {
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
  await expect(viewSelect(page)).toHaveValue("canvas");
}

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.addInitScript(installTasks);
  await openProject(page);
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

test("the list takes the place of the chat and the app stays beside it", async ({ page }) => {
  await toTasks(page);
  await expect(heading(page, "Tarefas")).toBeVisible();
  await expect(list(page).getByRole("button")).toHaveText([/^Corrigir login/, /^Filtro de datas/, /^Nova página/, /^Conversa livre/]);
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Em andamento");
  await expect(row(page, "Nova página")).toHaveAccessibleName("Nova página Rascunho");
  await expect(row(page, "Conversa livre")).toHaveAccessibleName(/Aberta$/);
  await expect(chat(page)).toBeHidden();
  await expect(page.getByRole("region", { name: "App local" })).toBeVisible();

  await button(page.getByRole("navigation", { name: "Páginas do app" }), "Arquivos").click();
  await expect(list(page)).toBeVisible();
  const { scrollWidth, clientWidth } = await panel(page).evaluate((el) => el);
  expect(scrollWidth).toBe(clientWidth);

  // The panel closes and opens again on the list, by the same button of the chat.
  await panel(page).getByRole("button", { name: /^Recolher/ }).click();
  await expect(list(page)).toBeHidden();
  await panel(page).getByRole("button", { name: /^Mostrar/ }).click();
  await expect(list(page)).toBeVisible();
  await expect(panel(page).getByRole("button", { name: /^Recolher/ })).toBeFocused();
});

test("a draft keeps title, description and chosen context without Git", async ({ page }) => {
  await page.evaluate(() => { window.projectGit = { status: "missing" }; });
  await toTasks(page);
  await button(panel(page), "Nova tarefa").click();
  const title = panel(page).getByLabel("Título");
  await expect(title).toBeFocused();
  const save = button(panel(page), "Salvar rascunho");
  await expect(save).toBeDisabled();
  await expect(save).toHaveAccessibleDescription("Dê um título à tarefa.");
  await title.fill("Revisar o checkout");
  await panel(page).getByLabel("Descrição").fill("Trocar a ordem.\nManter o total à vista.");
  await button(panel(page), "Adicionar tela ou camada").click();
  await page.getByRole("combobox", { name: "Buscar em todos os arquivos" }).fill("Login");
  await page.keyboard.press("Enter");
  const context = panel(page).getByRole("list", { name: "Contexto" });
  await expect(context.getByRole("listitem")).toHaveText(["Login"]);

  // Leaving without saving loses nothing.
  await back(page).click();
  await expect(button(panel(page), "Nova tarefa")).toBeFocused();
  await button(panel(page), "Nova tarefa").click();
  await expect(title).toHaveValue("Revisar o checkout");
  await expect(context.getByRole("listitem")).toHaveText(["Login"]);
  await save.click();
  await expect(row(page, "Revisar o checkout")).toBeFocused();
  await expect(row(page, "Revisar o checkout")).toHaveAccessibleName("Revisar o checkout Rascunho");
  expect((await read(page, "tasks"))[0]).toMatchObject({
    title: "Revisar o checkout", description: "Trocar a ordem.\nManter o total à vista.", state: "draft",
    context: [{ file: "design/Telas.fig", nodeId: "1:3", name: "Login" }],
  });

  // The next new one starts empty, and the saved one opens with what it has.
  await button(panel(page), "Nova tarefa").click();
  await expect(title).toHaveValue("");
  await back(page).click();
  await row(page, "Revisar o checkout").click();
  await expect(title).toHaveValue("Revisar o checkout");
  await button(context, "Remover Login").click();
  await expect(context).toBeHidden();
  await title.fill("Revisar o carrinho");
  await title.press("Enter");
  await expect(row(page, "Revisar o carrinho")).toBeFocused();
  expect((await read(page, "tasks"))[0]).toMatchObject({ title: "Revisar o carrinho", context: [] });
  expect(await read(page, "openTaskRequests")).toBeUndefined();
});

test("a draft that is not saved says why and keeps the text", async ({ page }) => {
  await page.evaluate(() => {
    const { invoke } = window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke = (command, ...args) =>
      command === "save_task" ? Promise.reject("Invalid input: O disco está cheio.") : invoke(command, ...args);
  });
  await toTasks(page);
  await button(panel(page), "Nova tarefa").click();
  await panel(page).getByLabel("Título").fill("Revisar o checkout");
  await button(panel(page), "Salvar rascunho").click();
  await expect(panel(page).getByRole("alert")).toHaveText("O disco está cheio.");
  await expect(panel(page).getByLabel("Título")).toHaveValue("Revisar o checkout");
});

test("opening a task shows its conversation, its state and the way back", async ({ page }) => {
  await toTasks(page);
  await row(page, "Conversa livre").click();
  await prompt(page).fill("Pedido da pasta");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await back(page).click();

  await page.evaluate(() => { window.openTaskWarning = "A cópia foi recriada."; });
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeFocused();
  await expect(panel(page)).toContainText("Em andamento");
  await expect(page.getByText("A cópia foi recriada.")).toBeVisible();
  await expect(chat(page)).toBeVisible();
  await expect(chat(page)).not.toContainText("Pedido da pasta");
  expect(await read(page, "openTaskRequests")).toEqual(["login"]);

  // What the task is about goes with the request after a click, and not before.
  const context = chat(page).getByRole("group", { name: "Contexto da tarefa" });
  await expect(button(context, "Perdida")).toBeDisabled();
  await expect(button(context, "Perdida")).toHaveAccessibleDescription(/não está aberto/);
  await prompt(page).fill("Sem contexto");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await button(context, "Login").click();
  await expect(button(context, "Login")).toHaveAttribute("aria-pressed", "true");
  await prompt(page).fill("Com contexto");
  await prompt(page).press("Enter");
  await expect.poll(async () => (await read(page, "prompts")).length).toBe(3);
  expect((await read(page, "prompts")).map(({ attachFrameNodeId }) => attachFrameNodeId)).toEqual([null, null, "1:3"]);

  await back(page).click();
  await expect(row(page, "Corrigir login")).toBeFocused();
  await row(page, "Conversa livre").click();
  await expect(chat(page)).toContainText("Pedido da pasta");
  await expect(chat(page)).not.toContainText("Sem contexto");
  await expect(chat(page).getByRole("group", { name: "Contexto da tarefa" })).toHaveCount(0);
});

test("back to the tasks keeps the task open", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await back(page).click();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Em andamento Aberta");
  await expect(row(page, "Conversa livre")).not.toHaveAccessibleName(/Aberta/);
  await expect(page.getByRole("navigation", { name: "Visões do projeto" })).toContainText("Corrigir login");
  await expect(viewSelect(page)).toHaveAccessibleDescription(/Tarefa aberta: Corrigir login/);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  expect(await read(page, "openTaskRequests")).toEqual(["login"]);
});

test("the free conversation opens the project folder", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  const repository = page.getByRole("banner").getByTitle(/repositório/);
  await expect(repository).toBeDisabled();
  await expect(repository).toHaveAccessibleDescription(/Conversa livre/);
  await expect(chat(page).locator(".agent-project")).toBeDisabled();
  await expect(chat(page).locator(".agent-project")).toHaveAttribute("title", /Conversa livre/);
  await back(page).click();
  await row(page, "Conversa livre").click();
  await expect(heading(page, "Conversa livre")).toBeVisible();
  await expect(chat(page)).toBeVisible();
  expect(await read(page, "openTaskRequests")).toEqual(["login", null]);
  await expect(page.getByTitle(`Trocar repositório de código · ${shop}`)).toBeEnabled();
  await expect(page.getByRole("navigation", { name: "Visões do projeto" })).not.toContainText("Corrigir login");
});

test("text not sent stays with its folder and view until it is sent", async ({ page }) => {
  const designer = page.getByRole("region", { name: "Chat de Designer" }).getByRole("textbox", { name: "Pedido ao agente" });
  const enter = async (title) => {
    await toTasks(page);
    await back(page).click();
    await row(page, title).click();
    await expect(heading(page, title)).toBeVisible();
  };
  await designer.fill("Mude a cor");
  await toTasks(page);
  await row(page, "Conversa livre").click();
  const attach = chat(page).getByRole("checkbox", { name: "Anexar" });
  await attach.check();
  await button(chat(page), "Implementar em três etapas").click();
  await prompt(page).fill("Pedido da pasta");

  await enter("Corrigir login");
  await expect(prompt(page)).toHaveValue("");
  await expect(button(chat(page), "Remover etapas")).toHaveCount(0);
  await prompt(page).fill("Pedido da tarefa");
  await openDesigner(page);
  await expect(designer).toHaveValue("");

  await enter("Conversa livre");
  await expect(prompt(page)).toHaveValue("Pedido da pasta");
  await expect(button(chat(page), "Remover etapas")).toBeVisible();
  // The files were read again, as other documents, so the choice of a layer does not come back.
  await expect(attach).not.toBeChecked();
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  expect((await read(page, "prompts")).at(-1)).toMatchObject({ prompt: "Pedido da pasta", taskKind: "multi_pass" });
  await openDesigner(page);
  await expect(designer).toHaveValue("Mude a cor");

  await enter("Corrigir login");
  await expect(prompt(page)).toHaveValue("Pedido da tarefa");
  await enter("Conversa livre");
  await expect(prompt(page)).toHaveValue("");
});

test("Implementar goes to the open task, and to the free conversation without one", async ({ page }) => {
  const implement = page.getByRole("region", { name: "Chat de Designer" }).getByRole("button", { name: "Implementar", exact: true });
  await implement.click();
  await expect(heading(page, "Conversa livre")).toBeVisible();
  await expect(prompt(page)).toHaveValue(/^Implemente “Checkout”/);
  await expect(prompt(page)).toBeFocused();
  expect(await read(page, "openTaskRequests")).toBeUndefined();

  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await back(page).click();
  await openDesigner(page);
  await implement.click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await expect(prompt(page)).toHaveValue(/^Implemente “Checkout”/);
  expect(await read(page, "openTaskRequests")).toEqual(["login"]);
});

test("finished tasks are only in their filter, with files and commit", async ({ page }) => {
  await toTasks(page);
  await expect(row(page, "Menu lateral")).toHaveCount(0);
  await expect(row(page, "Banner de Natal")).toHaveCount(0);
  const filter = panel(page).getByRole("button", { name: /^Concluídas e descartadas/ });
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, "Corrigir login")).toHaveCount(0);
  await expect(row(page, "Banner de Natal")).toHaveAccessibleName("Banner de Natal Descartada");
  await row(page, "Menu lateral").click();
  await expect(row(page, "Menu lateral")).toHaveAttribute("aria-expanded", "true");
  const done = list(page).getByRole("listitem").filter({ hasText: "Menu lateral" }).first();
  await expect(done).toContainText("abcdef1");
  await expect(done).toContainText("Criado · src/Menu.tsx");
  await expect(done).toContainText("Alterado · src/App.tsx");
  expect(await read(page, "openTaskRequests")).toBeUndefined();
  await filter.click();
  await expect(row(page, "Corrigir login")).toBeVisible();
});

test("Designer shows which task is open", async ({ page }) => {
  const views = page.getByRole("navigation", { name: "Visões do projeto" });
  await expect(views).not.toContainText("Corrigir login");
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await openDesigner(page);
  await expect(viewSelect(page)).toHaveValue("canvas");
  await expect(views).toContainText("Corrigir login");
  await expect(viewSelect(page)).toHaveAccessibleDescription(/Tarefa aberta: Corrigir login/);
  // The screen is the same one, now of the copy.
  await expect(page.getByRole("button", { name: "Seleção enviada ao agente · Checkout" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Chat de Designer" }).getByRole("group", { name: "Contexto da tarefa" })).toBeVisible();
});

test("a task never becomes a recent project", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await button(page.getByRole("banner"), "Rodar projeto").click();
  await page.getByRole("dialog").getByRole("button", { name: /rodar/i }).click();
  await expect.poll(() => kept(page, "braid.project-scripts")).toEqual([{ project: shop, value: "root:dev" }]);
  await openDesigner(page);
  await button(page, "Projetos").click();
  await expect(page.getByTitle(shop, { exact: true }).first()).toBeVisible();
  await expect(page.getByTitle(copy)).toHaveCount(0);
  expect(await kept(page, "braid.recent-projects")).toEqual([shop]);
  expect((await kept(page, "braid.last-screens")).map(({ project, file }) => [project, file]))
    .toEqual([[shop, `${shop}/design/Telas.fig`]]);

  // The window is read again with the task open.
  await page.addInitScript(() => { window.restoredTask = "login"; });
  await page.reload();
  await expect(button(page, "Voltar ao editor")).toHaveAttribute("title", shop);
  await expect(page.getByText("Em uso")).toBeVisible();
  await button(page, "Voltar ao editor").click();
  await toTasks(page);
  await expect(row(page, "Corrigir login")).toHaveAccessibleName(/Aberta$/);
  expect(await kept(page, "braid.recent-projects")).toEqual([shop]);
  expect((await kept(page, "braid.last-screens")).map(({ project }) => project)).toEqual([shop]);
  expect(await kept(page, "braid.project-views")).toEqual([{ project: shop, value: "developer" }]);
});

test("switching waits for the agent", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.reply = resolve; }); });
  await prompt(page).fill("Corrija o botão");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await back(page).click();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Agente trabalhando Aberta");
  for (const title of ["Filtro de datas", "Conversa livre"]) {
    await expect(row(page, title)).toBeDisabled();
    await expect(row(page, title)).toHaveAccessibleDescription(reason);
  }
  await expect(panel(page).getByRole("status").filter({ hasText: reason })).toBeVisible();
  // What does not change the folder goes on.
  await expect(row(page, "Corrigir login")).toBeEnabled();
  await expect(row(page, "Nova página")).toBeEnabled();
  await expect(button(panel(page), "Nova tarefa")).toBeEnabled();
  await page.evaluate(() => window.reply());
  await expect(row(page, "Filtro de datas")).toBeEnabled();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Em andamento Aberta");
  expect(await read(page, "openTaskRequests")).toEqual(["login"]);
});

test("a request for permission shows on the row and brings the conversation back", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar src/App.tsx" }]; });
  await prompt(page).fill("Corrija o botão");
  await prompt(page).press("Enter");
  await expect(button(chat(page), "Permitir uma vez")).toBeVisible();
  await back(page).click();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Aguardando você Aberta");
  await openDesigner(page);
  await toTasks(page);
  await expect(button(chat(page), "Permitir uma vez")).toBeVisible();
  await button(chat(page), "Permitir uma vez").click();
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
});

test("a task that does not open keeps the folder and reads what is not saved", async ({ page }) => {
  await toTasks(page);
  await page.evaluate(() => { window.openTaskError = "Invalid input: Salve “Telas.fig” antes de sair."; });
  await row(page, "Corrigir login").click();
  await expect(page.getByText("Salve “Telas.fig” antes de sair.", { exact: true })).toBeVisible();
  await expect(list(page)).toBeVisible();
  await expect(row(page, "Conversa livre")).toHaveAccessibleName(/Aberta$/);
  await expect(row(page, "Corrigir login")).toBeEnabled();
  await page.evaluate(() => window.requestClose());
  await expect.poll(async () => (await read(page, "confirmRequests")).at(-1)?.message).toContain("Telas.fig");
});

test("a conversation still loading stays out of the task that opened meanwhile", async ({ page }) => {
  await toTasks(page);
  await row(page, "Conversa livre").click();
  await prompt(page).fill("Pedido da pasta");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await button(chat(page), "Novo chat").click();
  const loading = await holdAnswer(page, "load_chat_thread");
  await chat(page).getByRole("button", { name: /^Pedido da pasta/ }).click();
  await loading.held();
  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await loading.release();
  await expect(chat(page)).not.toContainText("Pedido da pasta");
  await prompt(page).fill("Pedido da tarefa");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  expect((await read(page, "prompts")).at(-1).historyContext ?? null).toBeNull();
});

test("nothing is sent while a task opens", async ({ page }) => {
  await toTasks(page);
  const opening = await holdAnswer(page, "open_task");
  await row(page, "Corrigir login").click();
  await opening.held();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Abrindo…");
  await expect(row(page, "Filtro de datas")).toBeDisabled();
  await expect(row(page, "Filtro de datas")).toHaveAccessibleDescription("Aguarde a abertura terminar.");
  await row(page, "Corrigir login").click();
  await openDesigner(page);
  const designer = page.getByRole("region", { name: "Chat de Designer" });
  await designer.getByRole("textbox", { name: "Pedido ao agente" }).fill("Mude a cor");
  await expect(button(designer, "Enviar pedido")).toBeDisabled();
  await opening.release();
  await twoFrames(page);
  expect(await read(page, "openTaskRequests")).toEqual(["login"]);
  // The task opened while the person was elsewhere, and does not call them back.
  await expect(viewSelect(page)).toHaveValue("canvas");
  await toTasks(page);
  await expect(heading(page, "Corrigir login")).toBeVisible();
});

test("a draft written while a task opens stays on screen", async ({ page }) => {
  await toTasks(page);
  const opening = await holdAnswer(page, "open_task");
  await row(page, "Corrigir login").click();
  await opening.held();
  await button(panel(page), "Nova tarefa").click();
  const title = panel(page).getByRole("textbox", { name: "Título" });
  await title.fill("Outra ideia");
  await button(panel(page), "Salvar rascunho").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Aguarde a abertura terminar.");
  await opening.release();
  await expect(title).toHaveValue("Outra ideia");
  await button(panel(page), "Salvar rascunho").click();
  await expect(row(page, "Outra ideia")).toBeVisible();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName(/Aberta$/);
});

test("a project without tasks offers the first one", async ({ page }) => {
  await page.addInitScript(() => { window.tasks = []; });
  await openProject(page);
  await toTasks(page);
  await expect(panel(page)).toContainText("Nenhuma tarefa ainda");
  await expect(list(page).getByRole("button")).toHaveText([/^Conversa livre/]);
  await expect(panel(page).getByRole("button", { name: /^Concluídas e descartadas/ })).toHaveCount(0);
});

test("without a code folder the view shows the conversation", async ({ page }) => {
  await page.evaluate(() => {
    const { invoke } = window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke = async (command, ...args) => {
      const answer = await invoke(command, ...args);
      return command === "set_target_repository" ? { ...answer, targetRepoPath: null } : answer;
    };
  });
  await page.getByTitle(`Trocar repositório de código · ${shop}`).click();
  await toTasks(page);
  await expect(chat(page)).toBeVisible();
  await expect(list(page)).toHaveCount(0);
  await expect(back(page)).toHaveCount(0);
});
