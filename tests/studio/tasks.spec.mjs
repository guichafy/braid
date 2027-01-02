import { test, expect, chooseDesign, delay, holdAnswer, origin, serveApp, twoFrames, openDesigner, openDeveloper, viewSelect } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const panel = (page) => page.getByRole("complementary", { name: "Assistente de implementação" });
const list = (page) => panel(page).getByRole("list", { name: "Tarefas" });
const row = (page, title) => list(page).getByRole("button", { name: new RegExp(`^${title}`) });
const chat = (page) => page.getByRole("region", { name: "Chat de Tarefas" });
const prompt = (page) => chat(page).getByRole("textbox", { name: "Pedido ao agente" });
const designer = (page) => page.getByRole("region", { name: "Chat de Designer" });
const implement = (page) => button(designer(page), "Implementar");
const pages = (page) => page.getByRole("navigation", { name: "Páginas do app" });
// Not the reason of a button, which stays in the panel.
const notice = (page, text) => page.locator("[aria-live=polite]").getByText(text, { exact: true });
const heading = (page, name) => panel(page).getByRole("heading", { name, exact: true });
const back = (page) => button(panel(page), "Voltar às tarefas");
const toTasks = (page) => viewSelect(page).selectOption("code");
const read = (page, name) => page.evaluate((key) => window[key], name);
/** Whether nothing of `container` goes past its side. Not its `scrollWidth`: the divider of the panel hangs over the edge. */
const fits = (container) => container.evaluate((el) => {
  const edge = el.getBoundingClientRect().right;
  return [...el.querySelectorAll("button, h2, p, li, figure")].every((part) => part.getBoundingClientRect().right <= edge);
});
const kept = (page, key) => page.evaluate((name) => JSON.parse(localStorage.getItem(name)), key);
// The name of the dialog is the step it is on.
const dialog = (page) => page.getByRole("dialog", { name: /^(Começar a tarefa|Iniciar Git|Nome e e-mail do Git|Salvar os arquivos do design|Não é possível começar)$/ });
const begin = (page) => button(panel(page), "Começar");
const confirmStart = (page) => button(dialog(page), "Começar");
/** From the list to the dialog of the draft “Nova página”. */
async function startDraft(page) {
  await toTasks(page);
  await row(page, "Nova página").click();
  await begin(page).click();
  await expect(dialog(page)).toBeVisible();
}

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
    id: "telas", name: "Telas.fig", filePath: "/projects/Loja/design/Telas.fig", role: "screen", images: {}, components: [],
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
  await expect(list(page).getByRole("button", { name: /^(?!Descartar|Abrir .* em outra janela)/ })).toHaveText([/^Corrigir login/, /^Filtro de datas/, /^Nova página/, /^Conversa livre/]);
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Em andamento");
  await expect(row(page, "Nova página")).toHaveAccessibleName("Nova página Rascunho");
  await expect(row(page, "Conversa livre")).toHaveAccessibleName(/Aberta$/);
  await expect(chat(page)).toBeHidden();
  await expect(page.getByRole("region", { name: "App local" })).toBeVisible();

  await button(page.getByRole("navigation", { name: "Páginas do app" }), "Arquivos").click();
  await expect(list(page)).toBeVisible();
  expect(await fits(panel(page))).toBe(true);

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
  const design = designer(page).getByRole("textbox", { name: "Pedido ao agente" });
  const enter = async (title) => {
    await toTasks(page);
    await back(page).click();
    await row(page, title).click();
    await expect(heading(page, title)).toBeVisible();
  };
  await design.fill("Mude a cor");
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
  await expect(design).toHaveValue("");

  await enter("Conversa livre");
  await expect(prompt(page)).toHaveValue("Pedido da pasta");
  await expect(button(chat(page), "Remover etapas")).toBeVisible();
  // The files were read again, as other documents, so the choice of a layer does not come back.
  await expect(attach).not.toBeChecked();
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  expect((await read(page, "prompts")).at(-1)).toMatchObject({ prompt: "Pedido da pasta", taskKind: "multi_pass" });
  await openDesigner(page);
  await expect(design).toHaveValue("Mude a cor");

  await enter("Corrigir login");
  await expect(prompt(page)).toHaveValue("Pedido da tarefa");
  await enter("Conversa livre");
  await expect(prompt(page)).toHaveValue("");
});

test("Implementar goes to the open task, and to the free conversation without one", async ({ page }) => {
  await implement(page).click();
  await expect(heading(page, "Conversa livre")).toBeVisible();
  await expect(prompt(page)).toHaveValue(/^Implemente “Checkout”/);
  await expect(prompt(page)).toBeFocused();
  expect(await read(page, "openTaskRequests")).toBeUndefined();

  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await back(page).click();
  await openDesigner(page);
  await implement(page).click();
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
  await expect(page.getByTitle(copy, { exact: true })).toHaveCount(0);
  expect(await kept(page, "braid.recent-projects")).toEqual([shop]);
  expect((await kept(page, "braid.last-screens")).map(({ project, file }) => [project, file]))
    .toEqual([[shop, `${shop}/design/Telas.fig`]]);

  // The window is read again with the task open.
  await page.addInitScript(() => { window.restoredTask = "login"; });
  await page.reload();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await button(page, "Projetos").click();
  await expect(button(page, "Voltar ao editor")).toHaveAttribute("title", shop);
  await expect(page.getByText("Em uso")).toBeVisible();
  await button(page, "Voltar ao editor").click();
  await toTasks(page);
  await button(page.getByRole("banner"), "Tarefas").click();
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
  await row(page, "Nova página").click();
  await expect(begin(page)).toBeDisabled();
  await expect(begin(page)).toHaveAccessibleDescription(reason);
  await back(page).click();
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

// The question is in the conversation, which **Componentes** and the list hide.
test("a request for permission is announced on the list, and Componentes leads to it", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar src/App.tsx" }]; });
  const asking = await holdAnswer(page, "acp_connect");
  await prompt(page).fill("Corrija o botão");
  await prompt(page).press("Enter");
  await asking.held();
  await back(page).click();
  const announced = panel(page).getByRole("status").filter({ hasText: "Corrigir login: Aguardando você" });
  await expect(announced).toHaveCount(0);
  await asking.release();
  await expect(announced).toHaveCount(1);
  await expect(list(page)).toBeVisible();

  await button(pages(page), "Componentes").click();
  await expect(button(chat(page), "Permitir uma vez")).toBeVisible();
  await expect(button(pages(page), "App")).toHaveAttribute("aria-current", "page");
});

test("a request for permission that arrives on Componentes shows its question", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar src/App.tsx" }]; });
  const asking = await holdAnswer(page, "acp_connect");
  await prompt(page).fill("Corrija o botão");
  await prompt(page).press("Enter");
  await asking.held();
  await back(page).click();
  await button(pages(page), "Componentes").click();
  await expect(panel(page)).toBeHidden();
  await asking.release();
  await expect(button(chat(page), "Permitir uma vez")).toBeVisible();
});

test("a request for permission of Designer is not of the conversation of Tarefas", async ({ page }) => {
  await page.evaluate(() => { window.permissionRequests = [{ title: "Mudar o frame" }]; });
  await designer(page).getByRole("textbox", { name: "Pedido ao agente" }).fill("Mude a cor");
  await page.keyboard.press("Enter");
  await expect(button(designer(page), "Permitir uma vez")).toBeVisible();
  await toTasks(page);
  await expect(row(page, "Conversa livre")).toHaveAccessibleName("Conversa livre Agente trabalhando Aberta");
});

test("an experiment has only the conversation", async ({ page }) => {
  await page.evaluate(() => { window.resumeExperiment = window.confirmAnswer = true; });
  const alone = async () => {
    await expect(page.getByText("Worktree isolado", { exact: true })).toBeVisible();
    await expect(chat(page)).toBeVisible();
    await expect(list(page)).toHaveCount(0);
    await expect(back(page)).toHaveCount(0);
  };
  await toTasks(page);
  await button(page, "Retomar experimento").click();
  await alone();
  await openDesigner(page);
  await toTasks(page);
  await alone();
  await button(page, "Descartar worktree").click();
  await back(page).click();
  await expect(row(page, "Corrigir login")).toBeVisible();

  // Braid was closed with the experiment open.
  await page.addInitScript(() => { window.experiment = true; });
  await page.reload();
  await button(page, "Abrir projeto").click();
  await alone();
});

test("a comparison not sent comes back as a general request", async ({ page }) => {
  await button(page, "Marcar baseline").click();
  await page.evaluate(() => {
    window.testDelta.changed = [{ id: "1:2", path: "Checkout / Título", fields: [{ field: "width", before: 42, after: 48 }] }];
  });
  await implement(page).click();
  await button(page, "Usar só alterações").click();
  await expect(prompt(page)).toHaveValue(/^Atualize “Checkout”/);
  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await back(page).click();
  await row(page, "Conversa livre").click();
  await expect(prompt(page)).toHaveValue(/^Atualize “Checkout”/);
  // Its layer did not come back, and a comparison cannot go without it.
  await prompt(page).press("Enter");
  await expect.poll(async () => (await read(page, "prompts")).length).toBe(1);
  expect((await read(page, "prompts"))[0]).toMatchObject({ taskKind: "general", attachFrameNodeId: null });
});

test("a change of folder leaves the focus in the panel, also without an app to run", async ({ page }) => {
  await page.evaluate(() => {
    for (const plan of Object.values(window.devServerPlans)) Object.assign(plan, { targets: [], recommendedId: null });
    window.emitDevServerUpdate({});
  });
  await toTasks(page);
  const address = page.getByRole("region", { name: "App local" }).getByLabel("URL do servidor local");
  await expect(address).toBeFocused();
  for (const title of ["Corrigir login", "Conversa livre"]) {
    const reading = await holdAnswer(page, "dev_server_state");
    await row(page, title).press("Enter");
    await reading.held();
    await expect(heading(page, title)).toBeFocused();
    await reading.release();
    await expect(heading(page, title)).toBeFocused();
    await back(page).press("Enter");
  }
});

test("while a task opens, the open folder waits and a prepared request is refused", async ({ page }) => {
  await toTasks(page);
  const opening = await holdAnswer(page, "open_task");
  await row(page, "Corrigir login").click();
  await opening.held();
  await expect(row(page, "Conversa livre")).toBeDisabled();
  await expect(row(page, "Conversa livre")).toHaveAccessibleDescription("Aguarde a abertura terminar.");
  await openDesigner(page);
  await implement(page).click();
  await expect(notice(page, "Aguarde a abertura terminar.")).toBeVisible();
  await expect(viewSelect(page)).toHaveValue("canvas");
  await opening.release();
  await toTasks(page);
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await expect(prompt(page)).toHaveValue("");
  await back(page).click();
  await row(page, "Conversa livre").click();
  await expect(heading(page, "Conversa livre")).toBeVisible();
  await expect(prompt(page)).toHaveValue("");
});

test("a stopped queue of screens waits for the person, and leaving it asks first", async ({ page }) => {
  await page.goto(origin);
  await page.evaluate(() => {
    window.designPlan = {
      screens: [["9:1", "Dashboard"], ["9:2", "Tables"], ["9:3", "Sign In"]].map(([nodeId, name]) => ({
        docId: "doc", nodeId, name, path: `/${nodeId}`, file: `src/pages/${nodeId}.tsx`,
      })),
      look: null,
    };
    window.tasks = [{ ...window.tasks[0], project: "/projects/Painel", copy: "/tasks/login/Painel" }];
  });
  await chooseDesign(page, "Importar do Figma");
  await page.evaluate(() => { window.dialogPath = "/downloads/Painel.fig"; });
  await page.getByRole("button", { name: /^Arquivo do Figma/ }).click();
  await page.evaluate(() => { window.dialogPath = "/projects"; });
  await page.getByLabel("Local da nova pasta").click();
  await button(page, "Criar projeto").click();
  const start = page.getByRole("dialog", { name: "Começar pelas telas do design" });
  await start.getByLabel(/^Implementar as páginas marcadas/).check();
  await page.evaluate(() => { window.agentError = "Invalid input: O agente falhou."; });
  await button(start, "Aplicar ao app").click();
  const queue = page.getByRole("region", { name: "Telas em sequência" });
  await expect(queue).toContainText("Parou em 1 de 3 · Dashboard");

  await back(page).click();
  await expect(row(page, "Conversa livre")).toHaveAccessibleName("Conversa livre Aguardando você Aberta");
  await row(page, "Corrigir login").click();
  await expect.poll(async () => (await read(page, "confirmRequests")).at(-1)?.message).toContain("Faltam 3 telas");
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Em andamento");
  expect(await read(page, "openTaskRequests")).toBeUndefined();
  await row(page, "Conversa livre").click();
  await expect(queue).toContainText("Parou em 1 de 3 · Dashboard");
  await page.getByTitle("Trocar repositório de código · /projects/Painel").click();
  await expect.poll(async () => (await read(page, "confirmRequests")).length).toBe(2);
  await twoFrames(page);
  await expect(queue).toContainText("Parou em 1 de 3 · Dashboard");

  await page.evaluate(() => { window.confirmAnswer = true; });
  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  // Nothing is left to ask about.
  await back(page).click();
  await row(page, "Conversa livre").click();
  await expect(heading(page, "Conversa livre")).toBeVisible();
  await expect(queue).toHaveCount(0);
  expect(await read(page, "confirmRequests")).toHaveLength(3);
});

test("the layer picked in one folder is not attached in another", async ({ page }) => {
  // A file outside of the folder is the same document in both.
  await page.evaluate(() => { window.projectDocuments.documents[0].filePath = "/elsewhere/Telas.fig"; });
  await button(page, "Projetos").click();
  await button(page, "Abrir projeto").click();
  await page.getByRole("tab", { name: "Layers", exact: true }).click();
  await page.getByText("Login", { exact: true }).first().click();
  await page.getByRole("tab", { name: "Chat", exact: true }).click();
  const attach = designer(page).getByRole("checkbox", { name: "Anexar" });
  await expect(attach).toBeChecked();
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await openDesigner(page);
  await expect(attach).not.toBeChecked();
});

test("a slow save keeps what was written after it, and says why a task waits", async ({ page }) => {
  await toTasks(page);
  const saving = await holdAnswer(page, "save_task");
  await button(panel(page), "Nova tarefa").click();
  const title = panel(page).getByLabel("Título");
  await title.fill("Primeira");
  await button(panel(page), "Salvar rascunho").click();
  await saving.held();
  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(notice(page, "Aguarde o rascunho ser salvo.")).toBeVisible();
  expect(await read(page, "openTaskRequests")).toBeUndefined();
  await button(panel(page), "Nova tarefa").click();
  await title.fill("Segunda ideia");
  await saving.release();
  await expect(title).toHaveValue("Segunda ideia");
  await back(page).click();
  await expect(row(page, "Primeira")).toBeVisible();
  await button(panel(page), "Nova tarefa").click();
  await expect(title).toHaveValue("Segunda ideia");
});

test("the keyboard keeps its place in the form and in the list", async ({ page }) => {
  await page.evaluate(() => {
    const { invoke } = window.__TAURI_INTERNALS__;
    window.failing = "save_task";
    window.__TAURI_INTERNALS__.invoke = async (command, ...args) => {
      if (command === window.failing) throw "Invalid input: O disco está cheio.";
      return invoke(command, ...args);
    };
  });
  await toTasks(page);
  await button(panel(page), "Nova tarefa").press("Enter");
  await panel(page).getByLabel("Título").fill("Revisar o checkout");
  await button(panel(page), "Adicionar tela ou camada").press("Enter");
  await page.getByRole("combobox", { name: "Buscar em todos os arquivos" }).fill("Login");
  await page.keyboard.press("Enter");
  await button(panel(page), "Remover Login").press("Enter");
  await expect(heading(page, "Contexto")).toBeFocused();

  const saving = await holdAnswer(page, "save_task");
  const save = panel(page).getByRole("button", { name: /^Salv/ });
  await save.press("Enter");
  await saving.held();
  await expect(save).toHaveText("Salvando…");
  await expect(save).toBeFocused();
  await saving.release();
  await expect(panel(page).getByRole("alert")).toHaveText("O disco está cheio.");
  await expect(save).toBeFocused();

  await page.evaluate(() => { window.failing = "list_tasks"; });
  await back(page).press("Enter");
  const retry = button(panel(page), "Tentar de novo");
  await expect(retry).toBeVisible();
  await page.evaluate(() => { window.failing = ""; });
  await retry.press("Enter");
  await expect(retry).toHaveCount(0);
  await expect(heading(page, "Tarefas")).toBeFocused();
});

test("closing the window names the drafts with text that is not saved", async ({ page }) => {
  const close = () => page.evaluate(() => window.requestClose());
  const asked = async () => (await read(page, "confirmRequests")).map(({ message }) => message);
  await toTasks(page);
  await button(panel(page), "Nova tarefa").click();
  const title = panel(page).getByLabel("Título");
  await title.fill("Revisar o checkout");
  await panel(page).getByLabel("Descrição").fill("Trocar a ordem.");
  await back(page).click();
  await row(page, "Nova página").click();
  await panel(page).getByLabel("Descrição").fill("Outra descrição.");
  await back(page).click();
  await close();
  expect(await read(page, "windowDestroyed")).toBe(false);
  expect(await asked()).toEqual([
    "Há rascunhos de tarefas sem salvar. Se continuar, o que você mudou neles será perdido.\n\nRevisar o checkout\nNova página",
  ]);

  // Text that went back to what is saved, and a form without text, have nothing to lose.
  await row(page, "Nova página").click();
  await panel(page).getByLabel("Descrição").fill("Uma página de ajuda.");
  await back(page).click();
  await button(panel(page), "Nova tarefa").click();
  await title.fill("");
  await close();
  expect((await asked()).at(-1)).toMatch(/perdido\.\n\nNova tarefa$/);
  await panel(page).getByLabel("Descrição").fill("");
  await close();
  expect(await asked()).toHaveLength(2);
  expect(await read(page, "windowDestroyed")).toBe(true);
});

test("the text of a draft that was discarded is not asked about", async ({ page }) => {
  await toTasks(page);
  await row(page, "Nova página").click();
  await panel(page).getByLabel("Descrição").fill("Outra descrição.");
  await page.evaluate(() => { window.confirmAnswer = true; });
  await button(panel(page), "Descartar").click();
  await expect(row(page, "Nova página")).toHaveCount(0);
  await page.evaluate(() => window.requestClose());
  expect(await read(page, "confirmRequests")).toHaveLength(1);
  expect(await read(page, "windowDestroyed")).toBe(true);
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

test("reopening a task restores its timeline but only the selected agent receives its previous turns", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await ask(chat(page), "Implemente o login");
  await openDesigner(page);
  await ask(designer(page), "Alinhe a marca");
  await toTasks(page);
  await back(page).click();
  await row(page, "Filtro de datas").click();
  await ask(chat(page), "Ajuste a data");
  await back(page).click();
  await row(page, "Corrigir login").click();
  await historyOf(chat(page)).click();
  const timeline = chat(page).getByRole("article");
  await expect(timeline).toHaveCount(2);
  await expect(timeline.first()).toContainText("Implemente o login");
  await expect(timeline.last()).toContainText("Alinhe a marca");
  await chatTab(chat(page)).click();
  await ask(chat(page), "Continue o formulário");
  const sent = (await read(page, "prompts")).at(-1);
  expect(sent.historyContext).toContain("Implemente o login");
  expect(sent.historyContext).not.toMatch(/Alinhe a marca|Ajuste a data/);
});

test("the presentation of a reopened task goes on in its session, in sight while the agent works", async ({ page }) => {
  await page.evaluate(() => { window.agentResumes = true; });
  const agent = page.getByRole("combobox", { name: "Agente do pedido" });
  const slides = page.getByRole("region", { name: "Chat de Apresentação" });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await agent.selectOption("presentation");
  await ask(slides, "Crie a capa");
  await back(page).click();
  await row(page, "Filtro de datas").click();
  await back(page).click();
  await row(page, "Corrigir login").click();
  await agent.selectOption("presentation");
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.reply = resolve; }); });
  const field = slides.getByRole("textbox", { name: "Pedido ao agente" });
  await field.fill("Mude o título");
  await field.press("Enter");
  await expect(turn(slides, "Mude o título")).toContainText("Resposta de presentation");
  expect((await read(page, "connectRequests")).at(-1)).toMatchObject({ mode: "presentation", resume: { id: "presentation-1", key: "key-presentation" } });
  expect((await read(page, "prompts")).at(-1).historyContext ?? null).toBeNull();
  await page.evaluate(() => window.reply());
  await expect(turn(slides, "Mude o título")).toContainText("Concluído");

  // Also in a new session, which takes the summary.
  await page.evaluate(() => {
    window.agentSessions = [];
    window.endSession("presentation");
    window.replyHold = new Promise((resolve) => { window.reply = resolve; });
  });
  await field.fill("Troque a cor");
  await field.press("Enter");
  await expect(turn(slides, "Troque a cor")).toContainText("Resposta de presentation");
  expect((await read(page, "prompts")).at(-1).historyContext).toContain("Crie a capa");
  await page.evaluate(() => window.reply());
  await expect(turn(slides, "Troque a cor")).toContainText("Concluído");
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
  await designer(page).getByRole("textbox", { name: "Pedido ao agente" }).fill("Mude a cor");
  await expect(button(designer(page), "Enviar pedido")).toBeDisabled();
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

test("Começar without Git shows the files and asks before creating the repository", async ({ page }) => {
  await page.evaluate(() => {
    window.projectGit = { status: "missing", files: [".gitignore", "index.html"], total: 230, withheld: [".env"],
      lacksIgnore: true, identity: { name: "Ada", email: "ada@example.com" } };
  });
  await startDraft(page);
  await expect(dialog(page).getByRole("heading", { name: "Iniciar Git" })).toBeFocused();
  await expect(dialog(page)).toContainText("O projeto ainda não tem um commit no Git.");
  await expect(dialog(page)).not.toContainText("main");
  await expect(dialog(page)).toContainText("230 arquivos");
  await expect(dialog(page)).toContainText("index.html");
  await expect(dialog(page)).toContainText("E mais 228");
  await expect(dialog(page)).toContainText(".env");
  await expect(dialog(page)).toContainText("O Braid vai criar um .gitignore");
  await expect(dialog(page).getByLabel("Nome")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(begin(page)).toBeFocused();
  expect(await read(page, "gitInit")).toBeUndefined();

  await page.evaluate(() => { window.projectGit.identity = null; });
  await begin(page).click();
  const init = button(dialog(page), "Iniciar Git");
  await dialog(page).getByLabel("Nome").fill("Grace");
  await dialog(page).getByLabel("E-mail").fill("sem-arroba");
  await expect(dialog(page)).toContainText("só neste repositório");
  await init.click();
  await expect(dialog(page).getByRole("alert")).toContainText("Informe o nome e o e-mail");
  await dialog(page).getByLabel("E-mail").fill("grace@example.com");
  expect(await read(page, "offerRequests")).toBeUndefined();
  await init.click();
  await expect(dialog(page).getByRole("heading", { name: "Começar a tarefa" })).toBeFocused();
  await expect(dialog(page)).toContainText("A tarefa parte da branch main");
  await expect(confirmStart(page)).toBeEnabled();
  expect(await read(page, "gitInit")).toEqual({ name: "Grace", email: "grace@example.com" });
});

test("a folder inside another repository says which root to open", async ({ page }) => {
  await page.evaluate(() => { window.projectGit = { status: "inside", root: "/projects/Grande" }; });
  await startDraft(page);
  await expect(dialog(page)).toContainText("/projects/Grande");
  await expect(dialog(page).getByRole("button")).toHaveText(["Fechar"]);
  await button(dialog(page), "Fechar").click();
  await expect(begin(page)).toBeFocused();
});

test("a blocked repository names the option", async ({ page }) => {
  const why = "Este repositório usa sparse checkout, que o Braid ainda não aceita. Desative com “git sparse-checkout disable”.";
  await page.evaluate((reason) => { window.projectGit = { status: "blocked", reason }; }, why);
  await startDraft(page);
  await expect(dialog(page)).toContainText(why);
  await expect(dialog(page).getByRole("button")).toHaveText(["Fechar"]);
});

test("Começar shows the base and asks what to do with local changes", async ({ page }) => {
  await page.evaluate(() => {
    window.startOffer = { base: "develop", withheld: [".env"], localFiles: [], revision: "offered",
      changes: [{ path: "src/App.tsx", kind: "modified" }] };
    window.startTaskWarning = "Um arquivo não foi copiado.";
  });
  await startDraft(page);
  await expect(dialog(page)).toContainText("A tarefa parte da branch develop");
  await expect(dialog(page)).toContainText("Alterado · src/App.tsx");
  await expect(dialog(page)).toContainText(/nunca põe em commit.*\.env/);
  const carry = dialog(page).getByRole("radio", { name: "Levar para a tarefa. A pasta do projeto não muda." });
  const skip = dialog(page).getByRole("radio", { name: "Começar sem elas. A tarefa parte só do que está no Git." });
  await expect(carry).not.toBeChecked();
  await expect(skip).not.toBeChecked();
  await expect(confirmStart(page)).toBeDisabled();
  await expect(confirmStart(page)).toHaveAccessibleDescription("Escolha o que fazer com as alterações.");
  await carry.check();
  await confirmStart(page).click();

  await expect(dialog(page)).toHaveCount(0);
  await expect(heading(page, "Nova página")).toBeVisible();
  await expect(prompt(page)).toHaveValue("Uma página de ajuda.");
  await expect(prompt(page)).toBeFocused();
  await expect(page.getByText("Um arquivo não foi copiado.")).toBeVisible();
  expect(await read(page, "startChoices")).toEqual([{ carry: true, localFiles: [], revision: "offered" }]);
  expect(await read(page, "prompts")).toEqual([]);
});

test("a new draft is saved and starts with only the base", async ({ page }) => {
  await toTasks(page);
  await button(panel(page), "Nova tarefa").click();
  await expect(begin(page)).toBeDisabled();
  await panel(page).getByLabel("Título").fill("Só o título");
  await button(panel(page), "Adicionar tela ou camada").click();
  await page.getByRole("combobox", { name: "Buscar em todos os arquivos" }).fill("Login");
  await page.keyboard.press("Enter");
  await begin(page).click();
  await expect(dialog(page)).toContainText("A tarefa parte da branch main");
  await expect(dialog(page).getByRole("radio")).toHaveCount(0);
  await expect(dialog(page).getByRole("checkbox")).toHaveCount(0);
  expect((await read(page, "tasks"))[0]).toMatchObject({ title: "Só o título", state: "draft" });
  await button(dialog(page), "Cancelar").click();
  await expect(begin(page)).toBeFocused();
  await begin(page).click();
  await confirmStart(page).click();
  await expect(heading(page, "Só o título")).toBeVisible();
  await expect(prompt(page)).toHaveValue("");
  await expect(prompt(page)).toBeFocused();
  await expect(chat(page).getByRole("group", { name: "Contexto da tarefa" }).getByRole("button")).toHaveText(["Login"]);
  expect((await read(page, "tasks")).filter(({ title }) => title === "Só o título")).toHaveLength(1);
});

test("an unsaved .fig is saved or the start stops", async ({ page }) => {
  await page.addInitScript(() => {
    window.projectDocuments.history.telas = { dirty: true, canUndo: true };
    window.diskFiles = { changed: ["/projects/Loja/design/Telas.fig"] };
  });
  await openProject(page);
  await startDraft(page);
  await expect(dialog(page)).toContainText("Telas.fig");
  await expect(confirmStart(page)).toHaveCount(0);
  const save = button(dialog(page), "Salvar e continuar");
  await expect(dialog(page).getByRole("heading", { name: "Salvar os arquivos do design" })).toBeFocused();
  await save.click();
  await button(page.getByRole("dialog", { name: /mudou no disco/ }), "Cancelar").click();
  await expect(dialog(page).getByRole("alert")).toHaveText("“Telas.fig” não foi salvo. A tarefa não começou.");
  expect(await read(page, "offerRequests")).toBeUndefined();

  await save.click();
  await button(page.getByRole("dialog", { name: /mudou no disco/ }), "Substituir").click();
  await expect(dialog(page)).toContainText("A tarefa parte da branch main");
  await confirmStart(page).click();
  await expect(heading(page, "Nova página")).toBeVisible();
  expect(await read(page, "savedFiles")).toEqual([{ docId: "telas", path: "/projects/Loja/design/Telas.fig" }]);
});

test("local files show only names and start unticked", async ({ page }) => {
  await page.evaluate(() => {
    window.startOffer = { base: "main", changes: [], withheld: [], localFiles: [".env.local", "local/"], revision: "offered" };
  });
  await startDraft(page);
  await expect(dialog(page)).toContainText("Ficam neste computador e nunca entram em commit.");
  await expect(dialog(page)).not.toContainText("Podem existir outros");
  const env = dialog(page).getByRole("checkbox", { name: ".env.local" });
  await expect(env).not.toBeChecked();
  await expect(dialog(page).getByRole("checkbox", { name: "local/" })).not.toBeChecked();
  await env.check();
  await confirmStart(page).click();
  await expect(heading(page, "Nova página")).toBeVisible();
  expect(await read(page, "startChoices")).toEqual([{ carry: false, localFiles: [".env.local"], revision: "offered" }]);
});

test("a long offer scrolls inside the dialog and keeps the button on screen", async ({ page }) => {
  await page.evaluate(() => {
    const names = Array.from({ length: 100 }, (_, index) => `local/arquivo-${index}.local`);
    window.startOffer = { base: "main", withheld: names, localFiles: names, revision: "offered",
      changes: names.map((path) => ({ path: `src/${path}`, kind: "added" })) };
  });
  await startDraft(page);
  await expect(dialog(page)).toContainText("Podem existir outros: o Braid mostra até 100.");
  await expect(dialog(page).getByText("Arquivos locais para copiar")).toBeInViewport({ ratio: 1 });
  await expect(confirmStart(page)).toBeInViewport({ ratio: 1 });
  await dialog(page).getByRole("checkbox", { name: "local/arquivo-99.local" }).check();
  await expect(confirmStart(page)).toBeInViewport({ ratio: 1 });
  expect(await fits(dialog(page))).toBe(true);
});

test("a failure keeps the draft and what the person chose", async ({ page }) => {
  await page.evaluate(() => {
    window.startOffer = { base: "main", withheld: [], localFiles: ["a.local", "b.local"], revision: "offered",
      changes: [{ path: "src/App.tsx", kind: "modified" }] };
    window.startTaskError = "Git: não há espaço no disco.";
  });
  await startDraft(page);
  const skip = dialog(page).getByRole("radio", { name: /^Começar sem elas/ });
  const first = dialog(page).getByRole("checkbox", { name: "a.local" });
  await skip.check();
  await first.check();
  await dialog(page).getByRole("checkbox", { name: "b.local" }).check();
  // While it runs, nothing closes it.
  const starting = await holdAnswer(page, "start_task");
  await confirmStart(page).click();
  await starting.held();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(button(dialog(page), "Cancelar")).toBeDisabled();
  await expect(dialog(page)).toBeVisible();
  await starting.release();
  await expect(dialog(page).getByRole("alert")).toHaveText("Git: não há espaço no disco.");
  await expect(skip).toBeChecked();
  await expect(first).toBeChecked();
  expect((await read(page, "tasks")).find(({ id }) => id === "page").state).toBe("draft");

  // The folder changed: the offer is read again, and what still exists stays chosen.
  await page.evaluate(() => {
    delete window.startTaskError;
    window.startOffer = { ...window.startOffer, localFiles: ["a.local"], revision: "changed" };
  });
  await confirmStart(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText("A pasta do projeto mudou");
  await expect(dialog(page).getByRole("checkbox")).toHaveCount(1);
  await expect(first).toBeChecked();
  await expect(skip).toBeChecked();
  await confirmStart(page).click();
  await expect(heading(page, "Nova página")).toBeVisible();
  expect((await read(page, "startChoices")).at(-1)).toEqual({ carry: false, localFiles: ["a.local"], revision: "changed" });
});

test("a task that started and did not open leaves the dialog for the list", async ({ page }) => {
  await page.evaluate(() => { window.startOpenError = "Invalid input: A tarefa começou, mas não foi aberta."; });
  await startDraft(page);
  await confirmStart(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(notice(page, "A tarefa começou, mas não foi aberta.")).toBeVisible();
  await expect(row(page, "Nova página")).toHaveAccessibleName("Nova página Em andamento");
});

test("Enter from a choice and repeated Escape never lose the dialog of a start that runs", async ({ page }) => {
  await page.evaluate(() => {
    window.startOffer = { base: "main", withheld: [], localFiles: ["a.local"], revision: "offered",
      changes: [{ path: "src/App.tsx", kind: "modified" }] };
    window.startTaskError = "Git: não há espaço no disco.";
  });
  await startDraft(page);
  const skip = dialog(page).getByRole("radio", { name: /^Começar sem elas/ });
  await skip.check();
  const starting = await holdAnswer(page, "start_task");
  await skip.press("Enter");
  await starting.held();
  await expect(skip).toBeFocused();
  for (let times = 0; times < 3; times += 1) await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeVisible();
  // A choice does not change while it runs.
  await dialog(page).getByRole("checkbox", { name: "a.local" }).click({ force: true });
  await expect(dialog(page).getByRole("checkbox", { name: "a.local" })).not.toBeChecked();
  await starting.release();
  await expect(dialog(page).getByRole("alert")).toHaveText("Git: não há espaço no disco.");
  // Closed behind the back of the app, it does not stay mounted and dead.
  await dialog(page).evaluate((el) => el.close());
  await expect(dialog(page)).toHaveCount(0);
  await begin(page).click();
  await expect(dialog(page)).toBeVisible();
});

test("a failure never leaves the focus outside the dialog", async ({ page }) => {
  await page.evaluate(() => {
    window.startOffer = { base: "main", changes: [], withheld: [], localFiles: ["a.local"], revision: "offered" };
  });
  await startDraft(page);
  const file = dialog(page).getByRole("checkbox", { name: "a.local" });
  await file.check();
  await page.evaluate(() => { window.startOffer = { ...window.startOffer, localFiles: [], revision: "changed" }; });
  // The box that had the focus goes away with the file.
  await file.press("Enter");
  await expect(dialog(page).getByRole("alert")).toContainText("A pasta do projeto mudou");
  await expect(file).toHaveCount(0);
  await expect(dialog(page).getByRole("heading", { name: "Começar a tarefa" })).toBeFocused();
});

for (const [name, files, lacksIgnore] of [["no file", [], false], ["only the proposed .gitignore", [".gitignore"], true]]) {
  test(`with ${name} to commit, Iniciar Git is not offered`, async ({ page }) => {
    await page.evaluate(([files, lacksIgnore]) => {
      window.projectGit = { status: "missing", files, total: files.length, withheld: [".env"], lacksIgnore, identity: null };
    }, [files, lacksIgnore]);
    await startDraft(page);
    await expect(dialog(page)).toContainText("Não há arquivos para o primeiro commit.");
    await expect(dialog(page)).toContainText(".env");
    await expect(dialog(page).getByRole("textbox")).toHaveCount(0);
    await expect(dialog(page).getByRole("button")).toHaveText(["Fechar"]);
  });
}

test("the reason why a .fig was not saved shows in the dialog", async ({ page }) => {
  await page.addInitScript(() => {
    window.projectDocuments.history.telas = { dirty: true, canUndo: true };
    window.diskFiles = { locked: ["/projects/Loja/design/Telas.fig"] };
  });
  await openProject(page);
  await startDraft(page);
  await button(dialog(page), "Salvar e continuar").click();
  await expect(dialog(page).getByRole("alert")).toContainText("“Telas.fig” não foi salvo. A tarefa não começou.");
  await expect(dialog(page).getByRole("alert")).toContainText("Permission denied");
});

test("the description goes to the field of a task that has no conversation yet", async ({ page }) => {
  const enter = async (title) => {
    await back(page).click();
    await row(page, title).click();
    await expect(heading(page, title)).toBeVisible();
  };
  await page.evaluate(() => {
    window.startOpenError = "Invalid input: A tarefa começou, mas não foi aberta.";
    window.tasks.find(({ id }) => id === "dates").description = "Já pedido.";
    window.tasks.find(({ id }) => id === "dates").requests = [{ id: "r1", area: "code", title: "Datas", before: "a", after: "b" }];
    window.tasks.find(({ id }) => id === "login").description = "Já conversado.";
  });
  await startDraft(page);
  await confirmStart(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await row(page, "Nova página").click();
  await expect(prompt(page)).toHaveValue("Uma página de ajuda.");

  // Deleted by the person, it does not come back.
  await prompt(page).fill("");
  await enter("Filtro de datas");
  await expect(prompt(page)).toHaveValue("");
  await enter("Nova página");
  await expect(prompt(page)).toHaveValue("");

  // Nor to a task whose conversation already has messages.
  await page.evaluate(() => {
    const { invoke } = window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke = async (command, ...args) => command !== "list_chat_history" ? invoke(command, ...args)
      : [{ id: "c1", mode: "code", title: "Antes", createdAt: "2026-12-30T10:00:00Z", updatedAt: "2026-12-30T10:00:00Z",
        turnCount: 1, lastPreview: "Oi", targetName: null, taskKind: null }];
  });
  await enter("Corrigir login");
  await expect(prompt(page)).toHaveValue("");
});

test("after a start the row of the task is right before the list is read", async ({ page }) => {
  await startDraft(page);
  await confirmStart(page).click();
  await expect(heading(page, "Nova página")).toBeVisible();
  const listing = await holdAnswer(page, "list_tasks");
  await back(page).click();
  await listing.held();
  await expect(row(page, "Nova página")).toHaveAccessibleName("Nova página Em andamento Aberta");
  await listing.release();
});

test("a dialog left behind by another project does not open again", async ({ page }) => {
  await startDraft(page);
  const projects = async (folder) => {
    await page.locator('button[title^="Projetos do Braid"]').evaluate((el) => el.click());
    await page.evaluate((path) => { window.dialogPath = path; }, folder);
    await button(page, "Abrir projeto").click();
  };
  await projects("/projects/Outra");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await projects(shop);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

for (const held of ["open_task", "list_chat_history"]) {
  test(`a description never takes the person out of a form written while the task opens (${held})`, async ({ page }) => {
    await toTasks(page);
    await page.evaluate(() => { window.tasks.find(({ id }) => id === "login").description = "Trocar o botão."; });
    // The list is read again when the person comes back to it.
    await button(panel(page), "Nova tarefa").click();
    await back(page).click();
    const opening = await holdAnswer(page, held);
    await row(page, "Corrigir login").click();
    await opening.held();
    await button(panel(page), "Nova tarefa").click();
    const title = panel(page).getByLabel("Título");
    await title.fill("Meio");
    await opening.release();
    await expect(page.getByRole("navigation", { name: "Visões do projeto" })).toContainText("Corrigir login");
    await page.keyboard.type(" escrito");
    await expect(title).toHaveValue("Meio escrito");
    await expect(title).toBeFocused();
    await back(page).click();
    await row(page, "Corrigir login").click();
    await expect(prompt(page)).toHaveValue("Trocar o botão.");
  });
}

const ending = (page) => page.getByRole("dialog", { name: /^(Concluir a tarefa|Não é possível concluir agora|Descartar a tarefa|Terminar a limpeza|A cópia foi apagada)$/ });
const finishedTasks = (page) => panel(page).getByRole("button", { name: /^Concluídas e descartadas/ });
const stateOf = async (page, id) => (await read(page, "tasks")).find((task) => task.id === id).state;
/** From the list to the dialog that ends the open task “Corrigir login”. */
async function endLogin(page, action, review) {
  await page.evaluate((value) => { window.taskReview = value; }, review);
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await button(panel(page), action).click();
  await expect(ending(page)).toBeVisible();
}
const diff = [
  "diff --git a/src/Login.tsx b/src/Login.tsx", "--- a/src/Login.tsx", "+++ b/src/Login.tsx",
  "@@ -1,3 +1,3 @@", " <form>", "-  <a>Entrar</a>", "+  <button>Entrar</button>", " </form>", "",
].join("\n");

test("Concluir shows files, manual edits and the diff before anything happens", async ({ page }) => {
  await endLogin(page, "Concluir", {
    files: [{ path: "src/Login.tsx", kind: "modified" }, { path: "src/login.css", kind: "added" }],
    pending: [{ path: "src/login.css", kind: "added" }], withheld: [".env"], diff, baseAdvanced: true,
  });
  await expect(ending(page).getByRole("heading", { name: "Concluir a tarefa" })).toBeFocused();
  await expect(ending(page).getByLabel("Integração local")).toContainText("→ main");
  await expect(ending(page)).toContainText("um commit na branch main");
  await expect(ending(page)).toContainText("As mudanças dela entram primeiro na tarefa.");
  await expect(ending(page).getByRole("list", { name: "Arquivos da tarefa" }).getByRole("listitem"))
    .toHaveText(["Alterado · src/Login.tsx", "Criado · src/login.css"]);
  await expect(ending(page).getByRole("list", { name: "Edições sem commit" }).getByRole("listitem")).toHaveText(["Criado · src/login.css"]);
  await expect(ending(page).getByRole("list", { name: "Fora do resultado" }).getByRole("listitem")).toHaveText([".env"]);
  const lines = ending(page).getByRole("region", { name: "Diferença" });
  expect(await lines.evaluate((el) => el.textContent)).toBe(diff);
  await expect(lines.locator("[data-kind=removed]")).toHaveText("-  <a>Entrar</a>");
  await expect(lines.locator("[data-kind=added]")).toHaveText("+  <button>Entrar</button>");
  expect(await read(page, "endedTasks")).toBeUndefined();

  await page.keyboard.press("Escape");
  await expect(ending(page)).toHaveCount(0);
  await expect(button(panel(page), "Concluir")).toBeFocused();
  expect(await stateOf(page, "login")).toBe("active");
});

for (const [name, blocker, texts] of [
  ["another branch", { kind: "otherBranch", current: "develop" }, ["na branch “develop”", "Volte para “main”"]],
  ["a detached HEAD", { kind: "otherBranch", current: null }, ["HEAD solto", "Volte para “main”"]],
  ["another worktree", { kind: "otherWorktree", path: "/projects/Loja-2" }, ["/projects/Loja-2", "Troque de branch lá"]],
  ["an unfinished operation", { kind: "unfinished" }, ["pela metade", "Termine ou cancele"]],
  ["changes of the folder", { kind: "folderChanges", files: ["src/App.tsx"], missing: ["src/old.ts"] },
    ["src/App.tsx", "Guarde ou desfaça", "src/old.ts", "git restore"]],
  ["only missing files", { kind: "folderChanges", files: [], missing: ["src/old.ts"] }, ["src/old.ts", "git restore"]],
  ["markers of a conflict", { kind: "markers", files: ["src/App.tsx"] }, ["src/App.tsx", "marcas de conflito", "Peça ao agente"]],
  // Also when it has no commit in common with the task.
  ["a base that is gone", { kind: "baseGone" }, ["“main”", "não existe mais no repositório ou não tem um commit em comum", "Traga de volta a branch"]],
]) {
  test(`each blocker says what to do: ${name}`, async ({ page }) => {
    await endLogin(page, "Concluir", { blocker, leftovers: [{ path: "notas.txt", replaces: false }] });
    await expect(ending(page).getByRole("heading", { name: "Não é possível concluir agora" })).toBeFocused();
    for (const text of texts) await expect(ending(page)).toContainText(text);
    if (blocker.files && !blocker.files.length) await expect(ending(page)).not.toContainText("Guarde ou desfaça");
    await expect(ending(page).getByRole("button")).toHaveText(["Fechar", "Conferir de novo"]);

    await page.evaluate(() => { window.taskReview = { revision: "fixed" }; });
    await button(ending(page), "Conferir de novo").click();
    await expect(ending(page).getByRole("heading", { name: "Concluir a tarefa" })).toBeFocused();
    await button(ending(page), "Concluir").click();
    await expect(ending(page)).toHaveCount(0);
    expect(await read(page, "endedTasks")).toEqual([{ command: "conclude_task", id: "login", revision: "fixed", keep: [] }]);
  });
}

test("leftovers are named, and each one goes to the folder or is deleted", async ({ page }) => {
  await endLogin(page, "Concluir", { generated: ["dist/", "node_modules/"], leftovers: [
    { path: ".env.local", replaces: true }, { path: "notas.txt", replaces: false }, { path: "videos/", replaces: false },
  ] });
  const leftover = (name) => ending(page).getByRole("checkbox", { name });
  await expect(leftover(/./)).toHaveCount(3);
  for (const box of await leftover(/./).all()) await expect(box).not.toBeChecked();
  await expect(leftover(/^notas\.txt/)).toHaveAccessibleName("notas.txt Será apagado.");
  await expect(leftover(/^videos\//)).toHaveAccessibleName("videos/ (pasta inteira) Será apagado.");
  // Before the choice too: it is the file of the person that goes away.
  await expect(leftover(/^\.env\.local/)).toHaveAccessibleName(/Será apagado\. Marcado, substitui o que a pasta do projeto tem no lugar\.$/);
  await expect(ending(page)).toContainText("node_modules/");
  await expect(ending(page)).toContainText("dist/");
  const confirm = button(ending(page), "Concluir");
  await expect(confirm).toHaveAccessibleDescription("3 itens sem marca serão apagados.");
  await leftover(/^\.env\.local/).check();
  await leftover(/^videos\//).check();
  await expect(leftover(/^\.env\.local/)).toHaveAccessibleName(".env.local Substitui o que a pasta do projeto tem no lugar.");
  await expect(leftover(/^videos\//)).toHaveAccessibleName("videos/ (pasta inteira) Vai para a pasta do projeto.");
  await expect(confirm).toHaveAccessibleDescription("1 item sem marca será apagado. 1 item marcado substitui o que está na pasta do projeto.");
  await confirm.click();
  await expect(ending(page)).toHaveCount(0);
  expect(await read(page, "endedTasks")).toEqual([
    { command: "conclude_task", id: "login", revision: "reviewed", keep: [".env.local", "videos/"] },
  ]);
});

test("a review that got old is read again", async ({ page }) => {
  const left = (path) => ({ path, replaces: false });
  await endLogin(page, "Concluir", { files: [{ path: "a.ts", kind: "added" }], leftovers: [left("a.txt"), left("b.txt")] });
  const box = (name) => ending(page).getByRole("checkbox", { name });
  await box(/^a\.txt/).check();
  await box(/^b\.txt/).check();
  await page.evaluate((leftovers) => {
    window.taskReview = { files: [{ path: "b.ts", kind: "added" }], leftovers, revision: "changed" };
  }, [left("b.txt"), left("c.txt")]);
  await button(ending(page), "Concluir").click();
  await expect(ending(page).getByRole("alert")).toContainText("mudou depois que você conferiu. Confira de novo.");
  await expect(ending(page).getByRole("list", { name: "Arquivos da tarefa" })).toHaveText("Criado · b.ts");
  await expect(box(/./)).toHaveCount(2);
  await expect(box(/^b\.txt/)).toBeChecked();
  await expect(box(/^c\.txt/)).not.toBeChecked();
  await expect(button(ending(page), "Concluir")).toBeFocused();
  expect(await read(page, "endedTasks")).toBeUndefined();
  await button(ending(page), "Concluir").click();
  await expect(ending(page)).toHaveCount(0);
  expect(await read(page, "endedTasks")).toEqual([{ command: "conclude_task", id: "login", revision: "changed", keep: ["b.txt"] }]);
});

test("a review that cannot be read says why and can be tried again", async ({ page }) => {
  await page.evaluate(() => {
    const { invoke } = window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke = (command, ...args) => command === "review_task" && window.reviewError
      ? Promise.reject(window.reviewError) : invoke(command, ...args);
    window.reviewError = "Invalid input: A pasta da cópia não é mais uma cópia do repositório: /tasks/login/Loja.";
  });
  await endLogin(page, "Descartar");
  await expect(ending(page).getByRole("alert")).toHaveText("A pasta da cópia não é mais uma cópia do repositório: /tasks/login/Loja.");
  await expect(ending(page).getByRole("button")).toHaveText(["Fechar", "Conferir de novo"]);
  await page.evaluate(() => { delete window.reviewError; });
  await button(ending(page), "Conferir de novo").click();
  await expect(button(ending(page), "Descartar")).toBeVisible();
  await expect(ending(page).getByRole("alert")).toHaveCount(0);
});

test("Descartar lists what is lost and asks", async ({ page }) => {
  await endLogin(page, "Descartar", {
    files: [{ path: "src/Login.tsx", kind: "modified" }], pending: [{ path: "src/login.css", kind: "added" }], withheld: [".env"],
    leftovers: [{ path: "notas.txt", replaces: true }], generated: ["dist/"],
    // It stops a conclusion, and not this.
    blocker: { kind: "unfinished" },
  });
  await expect(ending(page).getByRole("heading", { name: "Descartar a tarefa" })).toBeFocused();
  await expect(ending(page)).toContainText("não dá para desfazer");
  for (const [name, text] of [["Arquivos da tarefa", "Alterado · src/Login.tsx"], ["Edições sem commit", "Criado · src/login.css"],
    ["Arquivos que só estão na cópia", "notas.txt"], ["Fora do resultado", ".env"]]) {
    await expect(ending(page).getByRole("list", { name })).toHaveText(text);
  }
  await expect(ending(page)).toContainText("dist/");
  await expect(ending(page).getByRole("checkbox")).toHaveCount(0);
  await button(ending(page), "Cancelar").click();
  await expect(button(panel(page), "Descartar")).toBeFocused();
  expect(await stateOf(page, "login")).toBe("active");

  await button(panel(page), "Descartar").click();
  await button(ending(page), "Descartar").click();
  await expect(notice(page, "Tarefa descartada.")).toBeVisible();
  await expect(heading(page, "Tarefas")).toBeFocused();
  await expect(row(page, "Corrigir login")).toHaveCount(0);
  await expect(row(page, "Conversa livre")).toHaveAccessibleName(/Aberta$/);
  expect(await read(page, "endedTasks")).toEqual([{ command: "discard_task", id: "login", revision: "reviewed" }]);
});

test("a draft is discarded after a short question", async ({ page }) => {
  await toTasks(page);
  await button(panel(page), "Nova tarefa").click();
  await expect(button(panel(page), "Descartar")).toHaveCount(0);
  await back(page).click();
  await row(page, "Nova página").click();
  await button(panel(page), "Descartar").click();
  await expect.poll(async () => (await read(page, "confirmRequests")).at(-1)?.message).toContain("“Nova página”");
  await twoFrames(page);
  await expect(panel(page).getByLabel("Título")).toHaveValue("Nova página");
  expect(await stateOf(page, "page")).toBe("draft");

  await page.evaluate(() => { window.confirmAnswer = true; });
  await button(panel(page), "Descartar").click();
  await expect(notice(page, "Rascunho descartado.")).toBeVisible();
  await expect(heading(page, "Tarefas")).toBeFocused();
  await expect(row(page, "Nova página")).toHaveCount(0);
  await finishedTasks(page).click();
  await expect(row(page, "Nova página")).toHaveAccessibleName("Nova página Descartada");
  expect(await read(page, "endedTasks")).toEqual([{ command: "discard_task", id: "page", revision: null }]);
});

test("after concluding, the list and the project folder are open", async ({ page }) => {
  await endLogin(page, "Concluir", { files: [{ path: "src/Login.tsx", kind: "modified" }] });
  await button(ending(page), "Concluir").click();
  await expect(notice(page, "Tarefa concluída em main.")).toBeVisible();
  await expect(ending(page)).toHaveCount(0);
  await expect(heading(page, "Tarefas")).toBeFocused();
  await expect(row(page, "Corrigir login")).toHaveCount(0);
  await expect(row(page, "Conversa livre")).toHaveAccessibleName(/Aberta$/);
  await expect(page.getByRole("navigation", { name: "Visões do projeto" })).not.toContainText("Corrigir login");
  await finishedTasks(page).click();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Concluída");
  await row(page, "Corrigir login").click();
  await expect(list(page)).toContainText("Alterado · src/Login.tsx");
  await expect(list(page)).toContainText("em main");
  await expect(button(list(page), "Terminar a limpeza")).toHaveCount(0);
});

test("a cleanup that failed is a warning, and Terminar a limpeza tries again", async ({ page }) => {
  const why = "A tarefa terminou, mas a limpeza dela parou. O Git não removeu a cópia desta tarefa.";
  await page.evaluate((text) => { window.endTaskWarning = text; }, why);
  await endLogin(page, "Concluir", { files: [{ path: "src/Login.tsx", kind: "modified" }], diff,
    leftovers: [{ path: "notas.txt", replaces: false }], generated: ["dist/"] });
  await button(ending(page), "Concluir").click();
  await expect(notice(page, `Tarefa concluída em main. ${why}`)).toBeVisible();
  await expect(heading(page, "Tarefas")).toBeFocused();

  // Another task stays open while this one is cleaned.
  await row(page, "Filtro de datas").click();
  await expect(heading(page, "Filtro de datas")).toBeVisible();
  await back(page).click();
  await finishedTasks(page).click();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Concluída · a cópia continua no disco");
  await row(page, "Corrigir login").click();
  const clean = button(list(page), "Terminar a limpeza");
  await clean.click();
  await expect(ending(page).getByRole("heading", { name: "Terminar a limpeza" })).toBeFocused();
  await expect(ending(page).getByRole("checkbox")).toHaveCount(1);
  await expect(ending(page)).toContainText("dist/");
  await expect(ending(page).getByRole("list", { name: "Arquivos da tarefa" })).toHaveCount(0);
  await expect(ending(page)).not.toContainText("commit");
  await button(ending(page), "Terminar a limpeza").click();
  await expect(notice(page, why)).toBeVisible();
  await expect(ending(page)).toHaveCount(0);
  await expect(clean).toBeFocused();

  await page.evaluate(() => { delete window.endTaskWarning; });
  await clean.click();
  await ending(page).getByRole("checkbox", { name: /^notas\.txt/ }).check();
  await button(ending(page), "Terminar a limpeza").click();
  await expect(notice(page, "A limpeza terminou.")).toBeVisible();
  await expect(clean).toHaveCount(0);
  await expect(row(page, "Corrigir login")).toBeFocused();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Concluída");
  await expect(list(page)).toContainText("Alterado · src/Login.tsx");
  await expect(page.getByRole("navigation", { name: "Visões do projeto" })).toContainText("Filtro de datas");
  expect((await read(page, "endedTasks")).map(({ command, keep }) => [command, keep]))
    .toEqual([["conclude_task", []], ["conclude_task", []], ["conclude_task", ["notas.txt"]]]);
  expect(await read(page, "openTaskRequests")).toEqual(["login", "dates"]);
});

test("a task that ended without leaving its copy can be left and cleaned", async ({ page }) => {
  await page.evaluate(() => {
    window.stuckInTask = true;
    window.endTaskWarning = "A tarefa terminou, mas a limpeza dela parou. Tente de novo.";
  });
  await endLogin(page, "Concluir");
  await button(ending(page), "Concluir").click();
  await expect(notice(page, "Tarefa concluída em main. A tarefa terminou, mas a limpeza dela parou. Tente de novo.")).toBeVisible();
  await expect(row(page, "Conversa livre")).not.toHaveAccessibleName(/Aberta/);
  await page.evaluate(() => { window.stuckInTask = false; delete window.endTaskWarning; });
  await finishedTasks(page).click();
  await row(page, "Corrigir login").click();
  await button(list(page), "Terminar a limpeza").click();
  await button(ending(page), "Terminar a limpeza").click();
  await expect(notice(page, "A limpeza terminou.")).toBeVisible();
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Concluída");
  await finishedTasks(page).click();
  await expect(row(page, "Conversa livre")).toHaveAccessibleName(/Aberta$/);
});

test("the copy of a discarded task is cleaned by the same command, without a choice", async ({ page }) => {
  await page.evaluate(() => {
    window.tasks.find(({ id }) => id === "banner").copy = "/tasks/banner/Loja";
    window.taskReview = { files: [{ path: "src/Banner.tsx", kind: "added" }], leftovers: [{ path: "notas.txt", replaces: false }] };
  });
  await toTasks(page);
  // The list is read again when the person comes back to it.
  await button(panel(page), "Nova tarefa").click();
  await back(page).click();
  await finishedTasks(page).click();
  await row(page, "Banner de Natal").click();
  await button(list(page), "Terminar a limpeza").click();
  await expect(ending(page)).toContainText("notas.txt");
  // An edit made in the copy after the task was discarded is lost too.
  await expect(ending(page)).toContainText("src/Banner.tsx");
  await expect(ending(page).getByRole("checkbox")).toHaveCount(0);
  await button(ending(page), "Terminar a limpeza").click();
  await expect(notice(page, "A limpeza terminou.")).toBeVisible();
  expect(await read(page, "endedTasks")).toEqual([{ command: "discard_task", id: "banner", revision: "reviewed" }]);
  expect(await read(page, "openTaskRequests")).toBeUndefined();
});

test("a conclusion that stops on conflicts opens them", async ({ page }) => {
  await page.evaluate(() => { window.updateConflicts = [{ path: "src/Login.tsx", kind: "text" }, { path: "design/Telas.fig", kind: "fig" }]; });
  await endLogin(page, "Concluir", { baseAdvanced: true, files: [{ path: "src/Login.tsx", kind: "modified" }] });
  await button(ending(page), "Concluir").click();
  await expect(ending(page)).toHaveCount(0);
  await expect(notice(page, "A tarefa não foi concluída: há conflitos com “main”. Resolva os conflitos e conclua de novo.")).toBeVisible();
  await expect(conflictsHeading(page)).toBeFocused();
  await expect(conflict(page, "src/Login.tsx")).toBeVisible();
  await expect(conflict(page, "design/Telas.fig")).toBeVisible();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  for (const name of ["Concluir", "Atualizar tarefa"]) await expect(button(panel(page), name)).toHaveCount(0);
  expect(await stateOf(page, "login")).toBe("active");
  expect(await read(page, "endedTasks")).toBeUndefined();
});

test("ending a task waits for the agent", async ({ page }) => {
  await toTasks(page);
  await row(page, "Conversa livre").click();
  await expect(button(panel(page), "Concluir")).toHaveCount(0);
  await expect(button(panel(page), "Descartar")).toHaveCount(0);
  await back(page).click();
  await row(page, "Corrigir login").click();
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.reply = resolve; }); });
  await prompt(page).fill("Corrija o botão");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  for (const name of ["Concluir", "Descartar"]) {
    await expect(button(panel(page), name)).toBeDisabled();
    await expect(button(panel(page), name)).toHaveAccessibleDescription("Aguarde o agente para terminar a tarefa.");
  }
  await page.evaluate(() => window.reply());
  await expect(button(panel(page), "Concluir")).toBeEnabled();
  expect(await fits(panel(page))).toBe(true);
});

test("nothing closes the dialog while the task ends", async ({ page }) => {
  await endLogin(page, "Concluir", { leftovers: [{ path: "notas.txt", replaces: false }] });
  const box = ending(page).getByRole("checkbox");
  const concluding = await holdAnswer(page, "conclude_task");
  await button(ending(page), "Concluir").click();
  await concluding.held();
  for (let times = 0; times < 3; times += 1) await page.keyboard.press("Escape");
  await expect(ending(page)).toBeVisible();
  await expect(button(ending(page), "Concluindo…")).toBeFocused();
  await box.click({ force: true });
  await expect(box).not.toBeChecked();
  await expect(box).toBeFocused();
  await expect(button(ending(page), "Cancelar")).toBeDisabled();
  await concluding.release();
  await expect(ending(page)).toHaveCount(0);
  expect(await read(page, "endedTasks")).toHaveLength(1);
});

test("the review saves the .fig files of the copy, and the app knows it", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  // Any answer with the workspace in it brings the change of the design.
  await page.evaluate(() => { window.openTaskError = "Invalid input: O disco falhou."; });
  await back(page).click();
  await row(page, "Filtro de datas").click();
  await expect(notice(page, "O disco falhou.")).toBeVisible();
  await page.evaluate(() => window.requestClose());
  expect((await read(page, "confirmRequests")).at(-1).message).toContain("Telas.fig");

  await row(page, "Corrigir login").click();
  await button(panel(page), "Concluir").click();
  await expect(button(ending(page), "Concluir")).toBeVisible();
  await button(ending(page), "Cancelar").click();
  await page.evaluate(() => window.requestClose());
  expect(await read(page, "confirmRequests")).toHaveLength(1);
});

test("a review of 512 KiB keeps its question and its button on screen", async ({ page }) => {
  const long = Array.from({ length: 9_000 }, (_, index) => `${"+- "[index % 3]}  const linha${index} = "${"x".repeat(30)}";`).join("\n");
  const names = Array.from({ length: 100 }, (_, index) => `src/components/pasta-com-nome-longo/arquivo-${index}.tsx`);
  expect(long.length).toBeGreaterThan(450_000);
  const changes = names.map((path) => ({ path, kind: "added" }));
  await endLogin(page, "Concluir", {
    files: changes, pending: changes, withheld: names, generated: ["dist/"], baseAdvanced: true,
    leftovers: names.map((path) => ({ path, replaces: true })),
    diff: `diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n${long}\n`,
  });
  await expect(ending(page).getByRole("group", { name: "Arquivos que só estão na cópia" }).getByRole("checkbox").first()).toBeInViewport();
  await expect(button(ending(page), "Concluir")).toBeInViewport({ ratio: 1 });
  const lines = ending(page).getByRole("region", { name: "Diferença" });
  await lines.scrollIntoViewIfNeeded();
  await lines.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(button(ending(page), "Concluir")).toBeInViewport({ ratio: 1 });
  expect(await fits(ending(page))).toBe(true);
});

const left = (path, replaces = false) => ({ path, replaces });
const boxOf = (page, name) => ending(page).getByRole("checkbox", { name });
const onlyInCopy = (page) => ending(page).getByRole("list", { name: "Arquivos que só estão na cópia" }).getByRole("listitem");

test("a second click or a held Enter never confirms a review that was not on screen", async ({ page }) => {
  await page.clock.install();
  await endLogin(page, "Concluir", { leftovers: [left("a.txt")] });
  const confirm = button(ending(page), "Concluir");
  await expect(confirm).toBeVisible();
  // From here on, time only passes in `runFor`, however slow this computer is.
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  // `locator.click` would wait for the button.
  const click = async (clickCount) => {
    const { x, y, width, height } = await confirm.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
    await page.clock.runFor(50);
  };
  await page.evaluate((leftovers) => { window.taskReview = { leftovers, revision: "changed" }; }, [left("a.txt"), left("segredo.txt")]);
  await click(1);
  await expect(boxOf(page, /^segredo\.txt/)).toBeVisible();
  await click(1);
  await confirm.focus();
  await page.keyboard.down("Enter");
  await page.clock.runFor(50);
  expect(await read(page, "endedTasks")).toBeUndefined();

  // Still held, and the second half of a double click, once the button works again.
  await page.clock.runFor(1_000);
  await expect(confirm).toBeEnabled();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await click(2);
  expect(await read(page, "endedTasks")).toBeUndefined();
  await click(1);
  await expect(ending(page)).toHaveCount(0);
  expect(await read(page, "endedTasks")).toEqual([{ command: "conclude_task", id: "login", revision: "changed", keep: [] }]);
});

test("a tick goes away when the file of the folder came after it", async ({ page }) => {
  await endLogin(page, "Concluir", { leftovers: [left("a.txt"), left("b.txt"), left("c.txt", true)] });
  for (const name of [/^a/, /^b/, /^c/]) await boxOf(page, name).check();
  await page.evaluate((leftovers) => { window.taskReview = { leftovers, revision: "changed" }; },
    [left("a.txt", true), left("b.txt"), left("c.txt", true)]);
  await button(ending(page), "Concluir").click();
  await expect(boxOf(page, /^a/)).toHaveAccessibleName(/Será apagado\. Marcado, substitui/);
  await expect(boxOf(page, /^a/)).not.toBeChecked();
  await expect(boxOf(page, /^b/)).toBeChecked();
  await expect(boxOf(page, /^c/)).toBeChecked();
});

test("a task that is not open is discarded from its row, also with nothing left of it", async ({ page }) => {
  await toTasks(page);
  const discard = (title) => button(list(page), `Descartar ${title}`);
  await expect(list(page).getByRole("button", { name: /^Descartar/ })).toHaveCount(2);
  await discard("Filtro de datas").click();
  await expect(ending(page).getByRole("heading", { name: "Descartar a tarefa" })).toBeFocused();
  await expect(ending(page)).toContainText("Nada para listar: a tarefa não mudou nada, ou a cópia e a branch dela não existem mais.");
  await expect(ending(page)).not.toContainText("abaixo");
  await button(ending(page), "Cancelar").click();
  await expect(discard("Filtro de datas")).toBeFocused();
  await discard("Filtro de datas").click();
  await button(ending(page), "Descartar").click();
  await expect(notice(page, "Tarefa descartada.")).toBeVisible();
  await expect(row(page, "Filtro de datas")).toHaveCount(0);
  await expect(heading(page, "Tarefas")).toBeFocused();
  await expect(row(page, "Conversa livre")).toHaveAccessibleName(/Aberta$/);
  expect(await read(page, "endedTasks")).toEqual([{ command: "discard_task", id: "dates", revision: "reviewed" }]);
  expect(await read(page, "openTaskRequests")).toBeUndefined();

  // The open one has the button in its conversation.
  await row(page, "Corrigir login").click();
  await back(page).click();
  await expect(discard("Corrigir login")).toHaveCount(0);
  expect(await fits(panel(page))).toBe(true);
});

test("the open task that lost its copy gets it back in the dialog", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await page.evaluate(() => {
    window.deletedCopies = ["login"];
    window.branchGone = true;
    window.taskReview = { files: [{ path: "src/Login.tsx", kind: "modified" }] };
  });
  await button(panel(page), "Descartar").click();
  await expect(ending(page).getByRole("heading", { name: "A cópia foi apagada" })).toBeFocused();
  await expect(ending(page).getByRole("alert")).toHaveCount(0);
  await expect(ending(page).getByRole("button")).toHaveText(["Fechar", "Recriar a cópia"]);
  // Without the branch either, only the list can remove it.
  await button(ending(page), "Recriar a cópia").click();
  await expect(ending(page).getByRole("alert")).toContainText("não existe mais no repositório");
  await expect(ending(page)).toContainText("descarte a tarefa na lista");

  await page.evaluate(() => { window.branchGone = false; });
  await button(ending(page), "Recriar a cópia").click();
  await expect(ending(page).getByRole("heading", { name: "Descartar a tarefa" })).toBeFocused();
  await expect(ending(page)).toContainText("O que não estava em um commit se perdeu.");
  await expect(ending(page).getByRole("list", { name: "Arquivos da tarefa" })).toHaveText("Alterado · src/Login.tsx");
  expect(await read(page, "openTaskRequests")).toEqual(["login", "login", "login"]);
  await button(ending(page), "Descartar").click();
  await expect(notice(page, "Tarefa descartada.")).toBeVisible();
});

test("opening again the task that lost its copy makes it again", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await page.evaluate(() => { window.deletedCopies = ["login"]; });
  await back(page).click();
  await row(page, "Conversa livre").click();
  await expect(page.locator("[aria-live=polite]")).toContainText("Abra a tarefa de novo para recriá-la");
  await row(page, "Corrigir login").click();
  await expect(page.locator("[aria-live=polite]")).toContainText("foi recriada a partir da branch");
  await expect(heading(page, "Corrigir login")).toBeVisible();
  // Once is enough.
  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(chat(page)).toBeVisible();
  expect(await read(page, "openTaskRequests")).toEqual(["login", null, "login"]);
});

test("text not sent in the chats of the task is said to be lost", async ({ page }) => {
  const lost = "O texto ainda não enviado na conversa desta tarefa também se perde.";
  await toTasks(page);
  await row(page, "Corrigir login").click();
  const says = async (action, said) => {
    await button(panel(page), action).click();
    await expect(button(ending(page), action)).toBeVisible();
    await expect(ending(page).getByText(lost)).toHaveCount(said ? 1 : 0);
    await button(ending(page), "Cancelar").click();
  };
  await says("Concluir", false);
  await prompt(page).fill("Um pedido longo.");
  await says("Concluir", true);
  await says("Descartar", true);
  await prompt(page).fill(" ");
  await says("Descartar", false);
  await openDesigner(page);
  await designer(page).getByRole("textbox", { name: "Pedido ao agente" }).fill("Outra cor.");
  await toTasks(page);
  await says("Descartar", true);
  // It is kept for the folder, whatever is open.
  await back(page).click();
  await row(page, "Conversa livre").click();
  await back(page).click();
  await button(list(page), "Descartar Corrigir login").click();
  await expect(ending(page).getByText(lost)).toBeVisible();
});

test("Enter on a leftover does not end the task", async ({ page }) => {
  await endLogin(page, "Concluir", { leftovers: [left("a.txt")] });
  await boxOf(page, /^a/).press("Enter");
  await twoFrames(page);
  await expect(button(ending(page), "Concluir")).toBeVisible();
  expect(await read(page, "endedTasks")).toBeUndefined();
});

test("Descartar names the files of Braid, and a file never twice", async ({ page }) => {
  const review = { ofBraid: [".braid/baselines/a.json"], withheld: [".env", "key.pem"], leftovers: [left(".env")] };
  await endLogin(page, "Descartar", review);
  await expect(onlyInCopy(page)).toHaveText([".env", ".braid/baselines/a.json"]);
  await expect(ending(page).getByRole("list", { name: "Fora do resultado" }).getByRole("listitem")).toHaveText(["key.pem"]);
  await button(ending(page), "Cancelar").click();
  // They go to the folder without a question.
  await button(panel(page), "Concluir").click();
  await expect(boxOf(page, /./)).toHaveCount(1);
  await expect(ending(page).getByRole("list", { name: "Fora do resultado" }).getByRole("listitem")).toHaveText(["key.pem"]);
  await expect(ending(page)).not.toContainText(".braid/");
  await button(ending(page), "Cancelar").click();

  await page.evaluate(() => { window.taskReview = { ofBraid: [".braid/baselines/a.json"] }; });
  await button(panel(page), "Descartar").click();
  await expect(onlyInCopy(page)).toHaveText([".braid/baselines/a.json"]);
  await expect(ending(page)).not.toContainText("Nada para listar");
});

test("the dialog says when a review arrives, and when nothing changed", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await page.evaluate(() => { window.taskReview = { blocker: { kind: "unfinished" } }; });
  const reviewing = await holdAnswer(page, "review_task");
  await button(panel(page), "Concluir").click();
  await reviewing.held();
  const status = ending(page).getByRole("status");
  await expect(status).toHaveText("Lendo as alterações da tarefa…");
  await status.evaluate((el) => { el.dataset.mounted = "first"; });
  await reviewing.release();
  await expect(status).toHaveText("As alterações da tarefa foram lidas.");
  await button(ending(page), "Conferir de novo").click();
  await expect(status).toHaveText("Nada mudou desde a última conferência.");
  await expect(status).toBeInViewport();
  // A region that comes with its text is not read.
  await expect(status).toHaveAttribute("data-mounted", "first");
});

test("the dialog says that the diff was cut only when it was", async ({ page }) => {
  await endLogin(page, "Concluir", { files: [{ path: ".env", kind: "added" }], diff });
  await expect(ending(page).getByRole("region", { name: "Diferença" })).toBeVisible();
  await expect(ending(page)).not.toContainText("512 KB");
  // The agent may have committed one by itself, and the list of files shows it.
  await expect(ending(page)).not.toContainText("nunca põe em commit");
  await button(ending(page), "Cancelar").click();
  await page.evaluate(() => { window.taskReview = { ...window.taskReview, diffCut: true }; });
  await button(panel(page), "Concluir").click();
  await expect(ending(page)).toContainText("Cortada em 512 KB.");
});

test("a late answer to the discard of a draft stays out of another form", async ({ page }) => {
  await page.evaluate(() => { window.confirmAnswer = true; });
  await toTasks(page);
  await row(page, "Nova página").click();
  const discarding = await holdAnswer(page, "discard_task");
  await button(panel(page), "Descartar").click();
  await discarding.held();
  await back(page).click();
  await button(panel(page), "Nova tarefa").click();
  await panel(page).getByLabel("Título").fill("Outra");
  await discarding.release();
  await expect(notice(page, "Rascunho descartado.")).toBeVisible();
  await expect(panel(page).getByLabel("Título")).toHaveValue("Outra");
  await back(page).click();
  await expect(row(page, "Nova página")).toHaveCount(0);
});

test("a list that fails after a start does not take the actions of the task", async ({ page }) => {
  await startDraft(page);
  await expect(confirmStart(page)).toBeVisible();
  await page.evaluate(() => {
    const { invoke } = window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke = (command, ...args) =>
      command === "list_tasks" ? Promise.reject("I/O error: O disco falhou.") : invoke(command, ...args);
    window.taskReview = { files: [{ path: "a.ts", kind: "added" }] };
  });
  await confirmStart(page).click();
  await expect(heading(page, "Nova página")).toBeVisible();
  await button(panel(page), "Concluir").click();
  await expect(ending(page)).toContainText("um commit na branch main");
});

const conflictsHeading = (page) => heading(page, "Resolver conflitos com “main”");
/** The row of a file, which opens what can be done with it. */
const conflict = (page, path) => panel(page).getByRole("button", { name: new RegExp(`^${path.replaceAll(".", "\\.")} `) });
const losing = (page) => page.getByRole("dialog", { name: /^(Manter a versão|Apagar|Cancelar a atualização)/ });
const update = (page) => button(panel(page), "Atualizar tarefa");
const cancelUpdate = (page) => button(panel(page), "Cancelar atualização");
const text = (path, more) => ({ path, kind: "text", ...more });
/** From the list to “Corrigir login”, whose update from `main` stops at `conflicts`. */
async function updateLogin(page, conflicts) {
  await page.evaluate((found) => { window.updateConflicts = found; }, conflicts);
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await update(page).click();
  await expect(conflictsHeading(page)).toBeFocused();
}

test("Atualizar tarefa brings the base and says when there is nothing new", async ({ page }) => {
  await page.evaluate(() => { window.baseNews = true; });
  await toTasks(page);
  await row(page, "Conversa livre").click();
  await expect(chat(page)).toBeVisible();
  await expect(update(page)).toHaveCount(0);
  await back(page).click();
  await row(page, "Corrigir login").click();
  const updating = await holdAnswer(page, "update_task");
  await update(page).click();
  await updating.held();
  await expect(button(panel(page), "Atualizando…")).toBeFocused();
  for (const name of ["Concluir", "Descartar"]) await expect(button(panel(page), name)).toBeDisabled();
  await prompt(page).fill("Corrija");
  await expect(button(chat(page), "Enviar pedido")).toBeDisabled();
  await expect(chat(page)).toContainText("Aguarde a atualização da tarefa.");
  await updating.release();
  await expect(notice(page, "A tarefa recebeu o que estava em main.")).toBeVisible();
  await expect(button(chat(page), "Enviar pedido")).toBeEnabled();

  await update(page).click();
  await expect(notice(page, "A tarefa já tem tudo o que está em main.")).toBeVisible();
  await expect(update(page)).toBeFocused();
  await expect(chat(page)).toBeVisible();

  // What was not done is said where it was asked.
  await page.evaluate(() => { window.updateTaskError = "Invalid input: A tarefa tem um segredo em .env."; });
  await update(page).click();
  await expect(panel(page).getByRole("alert")).toHaveText("A tarefa tem um segredo em .env.");
  await page.evaluate(() => { window.updateTaskError = null; });
  await update(page).click();
  await expect(notice(page, "A tarefa já tem tudo o que está em main.")).toBeVisible();
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  expect(await fits(panel(page))).toBe(true);
});

test("the errors of the app are not sent while the task is updated", async ({ page }) => {
  await page.evaluate(() => {
    window.baseNews = true;
    window.previewDiagnostics = [{ id: 1, kind: "TypeError", line: 12, column: 3 }];
  });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(update(page)).toBeVisible();
  const app = page.getByRole("region", { name: "App local" });
  await app.getByLabel("URL do servidor local").fill("http://localhost:5173");
  await button(app, "Abrir").click();
  await button(app, "Diagnósticos da prévia (1)").click();
  const updating = await holdAnswer(page, "update_task");
  await update(page).click();
  await updating.held();
  await button(app, "Enviar erros ao agente").click();
  await expect(notice(page, "Aguarde a atualização da tarefa.")).toBeVisible();
  await updating.release();
  await expect(update(page)).toBeVisible();
  await button(app, "Diagnósticos da prévia (1)").click();
  await button(app, "Enviar erros ao agente").click();
  await expect(chat(page).getByRole("log")).toContainText("Verifique estes erros da prévia");
  expect(await page.evaluate(() => window.prompts.length)).toBe(1);
});

test("a text conflict goes to the agent only after the person sends it", async ({ page }) => {
  await updateLogin(page, [text("src/Login.tsx"), { path: "design/Telas.fig", kind: "fig" }, text("src/login.css")]);
  // One request for all of them, and never what only the person chooses.
  await expect(panel(page)).toContainText("O agente não resolve arquivos .fig, binários ou apagados");
  await expect(button(panel(page), "Pedir ao agente")).toHaveCount(1);

  // The text that was already in the field stays, before the request.
  await button(panel(page), "Ver conversa").click();
  await expect(conflictsHeading(page)).toHaveCount(0);
  await prompt(page).fill("Troque também o botão.");
  await button(panel(page), "Resolver conflito").click();
  await expect(chat(page)).toBeHidden();
  await button(panel(page), "Pedir ao agente").click();
  await expect(prompt(page)).toBeFocused();
  await expect(prompt(page)).toHaveValue(/^Troque também o botão\.\n\nResolva os conflitos/);
  const asked = await prompt(page).inputValue();
  for (const part of ["- src/Login.tsx\n- src/login.css\n", "“main”", "“braid/tarefa-login”", "<<<<<<<", ">>>>>>>"]) expect(asked).toContain(part);
  expect(asked).not.toContain("Telas.fig");
  expect(await read(page, "prompts")).toEqual([]);
  expect(await read(page, "resolvedConflicts")).toBeUndefined();

  // Asked again, the same text does not come twice.
  await button(panel(page), "Resolver conflito").click();
  await button(panel(page), "Pedir ao agente").click();
  await expect(prompt(page)).toHaveValue(asked);

  // After one of the files is settled, the request takes the place of the earlier one, between what the person wrote.
  const mine = `${asked}\n\nE rode os testes.`;
  await twoFrames(page);
  await prompt(page).fill(mine);
  await button(panel(page), "Resolver conflito").click();
  await conflict(page, "src/login.css").click();
  await button(panel(page), "Manter a versão de main").click();
  await expect(conflict(page, "src/login.css")).toHaveCount(0);
  await button(panel(page), "Pedir ao agente").click();
  await expect(prompt(page)).toHaveValue(mine.replace("\n- src/login.css", ""));
  // One that the person changed is theirs: the new one goes after it.
  const changed = mine.replace("\n- src/login.css", "").replace("apague todas as marcas", "apague as marcas");
  await twoFrames(page);
  await prompt(page).fill(changed);
  await button(panel(page), "Resolver conflito").click();
  await button(panel(page), "Pedir ao agente").click();
  await expect(prompt(page)).toHaveValue(new RegExp(`^${changed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n\nResolva os conflitos`));

  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.reply = resolve; }); });
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  // The files are of the agent now.
  await button(panel(page), "Resolver conflito").click();
  await expect(panel(page)).toContainText("Aguarde o agente para resolver os conflitos.");
  await expect(cancelUpdate(page)).toBeDisabled();
  await page.evaluate(() => { window.solvedFiles = ["src/Login.tsx"]; window.reply(); });
  await expect(conflict(page, "src/Login.tsx")).toHaveCount(0);
  await expect(conflict(page, "src/login.css")).toHaveCount(0);
  await expect(panel(page).getByRole("status").getByText("Falta 1 arquivo.")).toBeVisible();
  await expect(button(panel(page), "Pedir ao agente")).toHaveCount(0);
  await expect(cancelUpdate(page)).toBeEnabled();
});

test("the agent that solves the last conflict ends the update", async ({ page }) => {
  await updateLogin(page, [text("src/Login.tsx")]);
  await button(panel(page), "Pedir ao agente").click();
  await expect(prompt(page)).toHaveValue(/^Resolva os conflitos/);
  await page.evaluate(() => { window.solvedFiles = ["src/Login.tsx"]; });
  await prompt(page).press("Enter");
  await expect(notice(page, "Não há mais conflitos nesta tarefa.")).toBeVisible();
  await expect(button(panel(page), "Concluir")).toBeEnabled();
  await expect(button(panel(page), "Resolver conflito")).toHaveCount(0);
});

test("a text conflict solved in the editor is confirmed by the person", async ({ page }) => {
  await updateLogin(page, [text("src/Login.tsx")]);
  // Alone, it is already open.
  await expect(conflict(page, "src/Login.tsx")).toHaveAttribute("aria-expanded", "true");
  await page.evaluate(() => { localStorage.setItem("braid.editor", "vscode"); });
  await expect(button(panel(page), "Abrir no editor")).toBeVisible();
  await expect(panel(page)).toContainText("Um texto salvo sem as marcas conta como resolvido mesmo sem este botão, e a última escolha termina a atualização.");
  const solved = button(panel(page), "Já resolvi");
  await solved.click();
  await expect(panel(page).getByRole("alert")).toHaveText("“src/Login.tsx” ainda tem marcas de conflito. Apague as marcas antes de continuar.");
  await expect(solved).toBeFocused();
  await expect(solved).toBeEnabled();
  await page.evaluate(() => { window.solvedFiles = ["src/Login.tsx"]; });
  await solved.click();
  await expect(notice(page, "Conflitos resolvidos. A tarefa recebeu o que estava em main.")).toBeVisible();
  await expect(chat(page)).toBeVisible();
  await expect(heading(page, "Corrigir login")).toBeFocused();
  await expect(button(panel(page), "Concluir")).toBeVisible();
  expect(await read(page, "resolvedConflicts")).toEqual([{ path: "src/Login.tsx", side: "edited", discard: [] }]);
});

/** Two versions of the design of the project. The first screen only has another name for a layer, and the second one
 * another size and no title. */
async function twoVersions(page) {
  await page.evaluate(() => {
    const [ours] = window.projectDocuments.documents;
    const theirs = structuredClone(ours);
    ours.pages[0].children[1].children = [structuredClone(ours.pages[0].children[0].children[0])];
    ours.pages[0].children[1].children[0].id = "1:4";
    Object.assign(theirs, { docId: "main", id: "main" });
    theirs.pages[0].children[0].children[0].name = "Cabeçalho";
    Object.assign(theirs.pages[0].children[1], { width: 200, height: 600 });
    theirs.pages[0].children.push({ ...structuredClone(theirs.pages[0].children[0]), id: "2:1", name: "Recibo" });
    window.figVersions = { task: ours, base: theirs };
  });
}

test("a .fig conflict shows both versions side by side with their names", async ({ page }) => {
  await twoVersions(page);
  await updateLogin(page, [{ path: "design/Telas.fig", kind: "fig" }, { path: "design/Outro.fig", kind: "fig" }]);
  // Read only for the file that is open.
  expect(await read(page, "figRequests")).toBeUndefined();
  await conflict(page, "design/Telas.fig").click();
  const task = panel(page).getByRole("figure", { name: "Versão da tarefa" });
  const base = panel(page).getByRole("figure", { name: "Versão de main" });
  const [ours, theirs] = [task, base].map((side) => side.getByRole("img"));
  await expect(ours).toHaveAccessibleName("Login na versão da tarefa, 400 × 300, com 2 camadas");
  await expect(theirs).toHaveAccessibleName("Login na versão de main, 200 × 600, com 1 camada");
  // The two of “Checkout” look the same, and this one does not.
  await expect(panel(page)).toContainText("3 telas são diferentes. Aqui está “Login”, com 2 camadas diferentes.");
  await expect(panel(page).getByRole("list", { name: "Outras telas diferentes" }).getByRole("listitem"))
    .toHaveText(["Checkout, só com nomes diferentes", "Recibo, só na versão de main"]);
  await expect(task).toContainText("120 KB, 2 telas");
  await expect(base).toContainText("98 KB, 3 telas");
  // Side by side, and at the same scale.
  const [left, right] = [await ours.boundingBox(), await theirs.boundingBox()];
  expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  expect(left.width / right.width).toBeCloseTo(2, 1);
  expect(right.height / left.height).toBeCloseTo(2, 1);
  expect(await read(page, "figRequests")).toEqual(["design/Telas.fig"]);
  await base.getByRole("button", { name: "Ampliar Login na versão de main" }).click();
  const large = page.getByRole("dialog", { name: "Login na versão de main" });
  await expect(large).toContainText("200 × 600 px");
  // Two clicks in a row are two steps here.
  await large.getByTitle("Tamanho original").click();
  await button(large, "Aumentar zoom").dblclick();
  await expect(large).toContainText("156%");
  await button(large, "Fechar prévia").click();
  await expect(large).toHaveCount(0);
  await expect(base.getByRole("button", { name: "Ampliar Login na versão de main" })).toBeFocused();
  expect(await fits(panel(page))).toBe(true);

  await button(base, "Manter a versão de main").click();
  await expect(conflict(page, "design/Telas.fig")).toHaveCount(0);
  await expect(conflict(page, "design/Outro.fig")).toBeFocused();
  expect(await read(page, "resolvedConflicts")).toEqual([{ path: "design/Telas.fig", side: "base", discard: [] }]);
});

test("a .fig is read again when the first click may have saved it", async ({ page }) => {
  await twoVersions(page);
  await updateLogin(page, [{ path: "design/Telas.fig", kind: "fig" }]);
  const task = panel(page).getByRole("figure", { name: "Versão da tarefa" });
  await expect(task).toContainText("120 KB");
  // What was not saved goes to the file with the first operation, and is in none of the sides.
  await page.evaluate(() => { window.editedFiles = ["design/Telas.fig"]; window.figOnDisk = { taskSize: 160_000 }; });
  await button(panel(page), "Manter a versão de main").click();
  await expect(losing(page)).toContainText("design/Telas.fig");
  await expect(task).toContainText("160 KB");
  await button(losing(page), "Voltar").click();
  await expect(button(panel(page), "Manter a versão de main")).toBeFocused();
  await expect(task.getByRole("img")).toBeVisible();
  expect(await read(page, "figRequests")).toHaveLength(2);
});

test("a .fig with only other names says so", async ({ page }) => {
  await twoVersions(page);
  await page.evaluate(() => { for (const { pages } of Object.values(window.figVersions)) pages[0].children.length = 1; });
  await updateLogin(page, [{ path: "design/Telas.fig", kind: "fig" }]);
  await expect(panel(page)).toContainText("1 tela é diferente: “Checkout”, só com nomes diferentes.");
  await expect(panel(page).getByRole("figure").getByRole("img")).toHaveCount(2);
  await expect(panel(page).getByRole("list", { name: "Outras telas diferentes" })).toHaveCount(0);
});

test("a .fig without a screen to compare is told by its name, size and screens", async ({ page }) => {
  await page.evaluate(() => { const [doc] = window.projectDocuments.documents; window.figVersions = { task: doc, base: doc }; });
  await updateLogin(page, [{ path: "design/Telas.fig", kind: "fig" }]);
  const base = panel(page).getByRole("figure", { name: "Versão de main" });
  await expect(base).toContainText("Telas.fig, 98 KB, 2 telas");
  await expect(panel(page)).toContainText("As telas são iguais nas duas versões.");
  await expect(panel(page).getByRole("img")).toHaveCount(0);
  await expect(button(base, "Manter a versão de main")).toBeEnabled();
});

test("a .fig version that cannot be opened is told by its name and size", async ({ page }) => {
  await page.evaluate(() => { window.figVersions = { task: window.projectDocuments.documents[0], base: null }; });
  await updateLogin(page, [{ path: "design/Telas.fig", kind: "fig" }]);
  const [task, base] = ["Versão da tarefa", "Versão de main"].map((name) => panel(page).getByRole("figure", { name }));
  await expect(task).toContainText("Telas.fig, 120 KB, 2 telas");
  await expect(base).toContainText("Telas.fig, 98 KB");
  await expect(base).toContainText("Não foi possível abrir esta versão.");
  await expect(base).not.toContainText("tela");
  await expect(panel(page)).toContainText("As telas só podem ser comparadas quando as duas versões abrem.");
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  await expect(button(base, "Manter a versão de main")).toBeEnabled();
  await expect(button(task, "Manter a versão da tarefa")).toBeEnabled();
});

test("the version of the task that is on screen is the one on disk, also after the agent or Designer wrote it", async ({ page }) => {
  await twoVersions(page);
  await page.evaluate(() => { window.figOnDisk = { taskSize: 130_000 }; });
  await updateLogin(page, [{ path: "design/Telas.fig", kind: "fig" }, text("src/Login.tsx")]);
  await conflict(page, "design/Telas.fig").click();
  const task = panel(page).getByRole("figure", { name: "Versão da tarefa" });
  await expect(task).toContainText("130 KB");
  /** Writes the file as another one, with another name in the screen that is shown. */
  const write = (taskSize) => page.evaluate((taskSize) => {
    const doc = structuredClone(window.figOnDisk.task ?? window.figVersions.task);
    doc.pages[0].children[1].name = `Login de ${taskSize} bytes`;
    window.figOnDisk = { task: doc, taskSize };
  }, taskSize);
  await openDesigner(page);
  await write(140_000);
  await openDeveloper(page);
  await expect(task).toContainText("140 KB");
  await expect(task.getByRole("img")).toHaveAccessibleName(/^Login de 140000 bytes na versão da tarefa/);

  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.reply = resolve; }); });
  await button(panel(page), "Pedir ao agente").click();
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await button(panel(page), "Resolver conflito").click();
  await conflict(page, "design/Telas.fig").click();
  await expect(panel(page)).toContainText("Aguarde o agente para resolver os conflitos.");
  await write(150_000);
  await page.evaluate(() => window.reply());
  await expect(task).toContainText("150 KB");
  await expect(button(task, "Manter a versão da tarefa")).toBeEnabled();
});

test("a .fig that cannot be read still has its two choices", async ({ page }) => {
  await page.evaluate(() => { window.figVersionsError = "Figma parse error: O arquivo está danificado."; });
  await updateLogin(page, [{ path: "design/Telas.fig", kind: "fig" }]);
  await expect(panel(page)).toContainText("Não foi possível mostrar as duas versões: O arquivo está danificado.");
  await button(panel(page), "Manter a versão da tarefa").click();
  await expect(notice(page, "Conflitos resolvidos. A tarefa recebeu o que estava em main.")).toBeVisible();
  expect(await read(page, "resolvedConflicts")).toEqual([{ path: "design/Telas.fig", side: "task", discard: [] }]);
});

test("a deleted file asks which side stays", async ({ page }) => {
  await updateLogin(page, [
    { path: "src/Antigo.tsx", kind: "choice", inTask: false },
    { path: "src/Banner.tsx", kind: "choice", inBase: false },
    { path: "public/logo.png", kind: "choice" },
  ]);
  await expect(button(panel(page), "Pedir ao agente")).toHaveCount(0);
  const actions = () => panel(page).getByRole("group", { name: "Qual versão fica" }).getByRole("button").allTextContents();
  await conflict(page, "public/logo.png").click();
  expect(await actions()).toEqual(["Manter a versão da tarefa", "Manter a versão de main"]);
  await conflict(page, "src/Banner.tsx").click();
  await expect(panel(page)).toContainText("“main” apagou ou moveu este arquivo, e a tarefa mudou o conteúdo dele.");
  expect(await actions()).toEqual(["Manter a versão da tarefa", "Apagar, como em main"]);
  await button(panel(page), "Apagar, como em main").click();
  await expect(conflict(page, "public/logo.png")).toBeFocused();

  await conflict(page, "src/Antigo.tsx").click();
  await expect(panel(page)).toContainText("A tarefa apagou ou moveu este arquivo, e “main” mudou o conteúdo dele.");
  expect(await actions()).toEqual(["Apagar, como na tarefa", "Manter a versão de main"]);
  await button(panel(page), "Manter a versão de main").click();
  await expect(panel(page).getByRole("status").getByText("Falta 1 arquivo.")).toBeVisible();
  expect(await read(page, "resolvedConflicts")).toEqual([
    { path: "src/Banner.tsx", side: "base", discard: [] }, { path: "src/Antigo.tsx", side: "base", discard: [] },
  ]);
});

test("Cancelar atualização returns to the state before it", async ({ page }) => {
  await updateLogin(page, [text("src/Login.tsx"), text("src/login.css")]);
  await conflict(page, "src/Login.tsx").click();
  await button(panel(page), "Manter a versão da tarefa").click();
  await expect(conflict(page, "src/Login.tsx")).toHaveCount(0);
  await cancelUpdate(page).click();
  await expect(notice(page, "Atualização cancelada. A tarefa voltou ao que era antes dela.")).toBeVisible();
  await expect(heading(page, "Corrigir login")).toBeFocused();
  await expect(chat(page)).toBeVisible();
  await expect(button(panel(page), "Concluir")).toBeVisible();
  // The base still has what it had.
  await update(page).click();
  await expect(conflict(page, "src/Login.tsx")).toBeVisible();

  // The update can end and the files not come back. Then there is no panel to say it in.
  await page.evaluate(() => { window.cancelError = "I/O error: “src/Login.tsx” não voltou ao que era."; });
  await cancelUpdate(page).click();
  await expect(notice(page, "“src/Login.tsx” não voltou ao que era.")).toBeVisible();
  await expect(button(panel(page), "Concluir")).toBeVisible();
});

test("edits that a choice or the cancel would lose are named, and only a second click discards them", async ({ page }) => {
  await updateLogin(page, [text("src/Login.tsx"), text("src/Novo.tsx", { inBase: false }), text("src/login.css")]);
  await page.evaluate(() => { window.editedFiles = ["src/Login.tsx"]; });
  await conflict(page, "src/Login.tsx").click();
  await button(panel(page), "Manter a versão de main").click();
  await expect(losing(page)).toHaveAccessibleName("Manter a versão de main");
  await expect(losing(page).getByRole("listitem")).toHaveText(["src/Login.tsx"]);
  await button(losing(page), "Voltar").click();
  await expect(button(panel(page), "Manter a versão de main")).toBeFocused();
  expect(await read(page, "resolvedConflicts")).toBeUndefined();
  await button(panel(page), "Manter a versão de main").click();
  await button(losing(page), "Descartar e manter a versão de main").click();
  await expect(losing(page)).toHaveCount(0);
  await expect(conflict(page, "src/Novo.tsx")).toBeFocused();

  // Moved in one side only: that side has no version to keep.
  await conflict(page, "src/Novo.tsx").click();
  await button(panel(page), "Apagar, como em main").click();
  await expect(losing(page)).toContainText("“main” não tem este arquivo");
  await button(losing(page), "Apagar o arquivo").click();
  await expect(conflict(page, "src/login.css")).toBeFocused();
  expect(await read(page, "resolvedConflicts")).toEqual([
    { path: "src/Login.tsx", side: "base", discard: ["src/Login.tsx"] },
    { path: "src/Novo.tsx", side: "base", discard: ["src/Novo.tsx"] },
  ]);

  await page.evaluate(() => { window.editedFiles = ["src/login.css", "src/App.tsx"]; });
  await cancelUpdate(page).click();
  await expect(losing(page).getByRole("listitem")).toHaveText(["src/login.css", "src/App.tsx"]);
  await expect(losing(page).getByRole("alert")).toHaveCount(0);
  // Written while the question is on screen: the person accepted only the names that were there.
  await page.evaluate(() => { window.editedFiles.push("src/Outro.tsx"); });
  await button(losing(page), "Descartar e cancelar a atualização").click();
  await expect(losing(page).getByRole("listitem")).toHaveText(["src/login.css", "src/App.tsx", "src/Outro.tsx"]);
  await expect(losing(page).getByRole("alert")).toHaveText("Nada foi descartado: a lista mudou. Confira os nomes de novo.");
  expect(await read(page, "taskUpdates")).toHaveProperty("login");
  await button(losing(page), "Descartar e cancelar a atualização").click();
  await expect(notice(page, "Atualização cancelada. A tarefa voltou ao que era antes dela.")).toBeVisible();
  await expect(heading(page, "Corrigir login")).toBeFocused();
  expect(await read(page, "taskUpdates")).toEqual({});
  const names = ["src/login.css", "src/App.tsx"];
  expect(await read(page, "cancels")).toEqual([[], names, [...names, "src/Outro.tsx"]]);
});

test("text that was moved with its markers is not called deleted, and its button says what it does", async ({ page }) => {
  await updateLogin(page, [
    text("src/Aqui.tsx", { inTask: false, inBase: false }), text("src/Novo.tsx", { inBase: false }), text("src/Login.tsx"),
    { path: "src/Foi.tsx", kind: "choice", inTask: false, inBase: false },
  ]);
  const actions = () => panel(page).getByRole("group", { name: "Qual versão fica" }).getByRole("button").allTextContents();
  const whole = panel(page).getByText("Ou fique com um lado inteiro:");
  await expect(conflict(page, "src/Aqui.tsx")).toContainText("Movido com as marcas de conflito");
  await conflict(page, "src/Aqui.tsx").click();
  await expect(whole).toHaveCount(0);
  await expect(panel(page)).toContainText("Nenhum dos dois lados tem um arquivo com este nome");
  expect(await actions()).toEqual(["Apagar o arquivo"]);
  await button(panel(page), "Apagar o arquivo").click();
  await expect(losing(page)).toHaveAccessibleName("Apagar o arquivo");
  await expect(losing(page)).toContainText("Nenhum dos dois lados tem este arquivo.");
  await button(losing(page), "Voltar").click();

  await conflict(page, "src/Novo.tsx").click();
  await expect(whole).toHaveCount(0);
  await expect(panel(page)).toContainText("Ou fique com a versão da tarefa inteira, ou apague o arquivo, que “main” não tem:");
  expect(await actions()).toEqual(["Manter a versão da tarefa", "Apagar, como em main"]);
  await conflict(page, "src/Login.tsx").click();
  await expect(whole).toBeVisible();

  await expect(conflict(page, "src/Foi.tsx")).toContainText("Apagado ou movido nos dois lados");
  await conflict(page, "src/Foi.tsx").click();
  expect(await actions()).toEqual(["Deixar sem o arquivo"]);
});

test("a second click or a held Enter never discards what was just named", async ({ page }) => {
  await page.clock.install();
  await updateLogin(page, [text("src/Login.tsx"), text("src/login.css")]);
  await page.evaluate(() => { window.editedFiles = ["src/Login.tsx"]; });
  await conflict(page, "src/Login.tsx").click();
  const keep = button(panel(page), "Manter a versão de main");
  await expect(keep).toBeVisible();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  await keep.focus();
  await page.keyboard.down("Enter");
  await page.clock.runFor(50);
  const discard = button(losing(page), "Descartar e manter a versão de main");
  await expect(discard).toBeVisible();
  await discard.focus();
  await page.keyboard.down("Enter");
  const { x, y, width, height } = await discard.boundingBox();
  const click = async (clickCount) => {
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
    await page.clock.runFor(50);
  };
  await click(1);
  expect(await read(page, "resolvedConflicts")).toBeUndefined();
  await page.clock.runFor(1_000);
  await expect(discard).toBeEnabled();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await click(2);
  expect(await read(page, "resolvedConflicts")).toBeUndefined();
  await click(1);
  await expect(losing(page)).toHaveCount(0);
  await expect(conflict(page, "src/login.css")).toBeFocused();
  expect(await read(page, "resolvedConflicts")).toEqual([{ path: "src/Login.tsx", side: "base", discard: ["src/Login.tsx"] }]);
  // The file that took the focus opens once, however long the key is down.
  for (let i = 0; i < 2; i++) await page.keyboard.down("Enter");
  await expect(conflict(page, "src/login.css")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.up("Enter");
});

test("with nothing left to choose, the update can be ended or cancelled", async ({ page }) => {
  await page.evaluate(() => { window.taskUpdates = { login: { found: [{ path: "a.ts", kind: "text", inTask: true, inBase: true }], left: [] } }; });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  // The app was closed with the update open.
  await button(panel(page), "Resolver conflito").click();
  await expect(panel(page)).toContainText("Não falta escolher nada.");
  await expect(cancelUpdate(page)).toBeEnabled();
  await button(panel(page), "Terminar atualização").click();
  await expect(notice(page, "A tarefa recebeu o que estava em main.")).toBeVisible();
  await expect(button(panel(page), "Concluir")).toBeVisible();
  await expect(chat(page)).toBeVisible();
});

test("the conflicts of a task are never on screen in another one", async ({ page }) => {
  await updateLogin(page, [text("src/Login.tsx")]);
  await back(page).click();
  // The reading asked by the folder of “Corrigir login” arrives after “Filtro de datas” is open.
  await row(page, "Filtro de datas").click();
  await expect(heading(page, "Filtro de datas")).toBeVisible();
  await expect(update(page)).toBeVisible();
  await expect(button(panel(page), "Resolver conflito")).toHaveCount(0);

  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(chat(page)).toBeVisible();
  await expect(button(panel(page), "Resolver conflito")).toBeVisible();
  await expect(update(page)).toHaveCount(0);
  await back(page).click();
  const reading = await holdAnswer(page, "task_conflicts");
  await row(page, "Filtro de datas").click();
  await reading.held();
  await back(page).click();
  await row(page, "Conversa livre").click();
  await reading.release();
  await expect(heading(page, "Conversa livre")).toBeVisible();
  await expect(button(panel(page), "Resolver conflito")).toHaveCount(0);
});

test("a reading that fails keeps what is known", async ({ page }) => {
  await updateLogin(page, [text("src/Login.tsx"), text("src/login.css")]);
  await page.evaluate(() => { window.taskConflictsError = "I/O error: O disco falhou."; });
  await button(panel(page), "Pedir ao agente").click();
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await button(panel(page), "Resolver conflito").click();
  await expect(panel(page).getByRole("status").getByText("Faltam 2 arquivos.")).toBeVisible();
  await expect(conflict(page, "src/Login.tsx")).toBeVisible();
});

test("nothing waits for a reading of the conflicts", async ({ page }) => {
  await page.evaluate(() => {
    window.conflictsGate = new Promise((resolve) => { window.openGate = resolve; });
    window.replyHold = new Promise(() => {});
  });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await prompt(page).fill("Corrija o botão");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  // A stop reaches the request, which is not in a line.
  await button(chat(page), "Cancelar").click();
  await button(page.getByRole("dialog", { name: "Pedido em andamento" }), "Cancelar pedido").click();
  await expect(button(chat(page), "Enviar pedido")).toBeVisible();
  await button(panel(page), "Concluir").click();
  await expect(ending(page)).toContainText("As alterações da tarefa foram lidas.");
  await page.evaluate(() => window.openGate());
});

test("an older answer about the conflicts never takes the place of a newer one", async ({ page }) => {
  await page.evaluate(() => {
    const found = ["src/Login.tsx", "src/login.css"].map((path) => ({ path, kind: "text", inTask: true, inBase: true }));
    window.taskUpdates = { login: { found, left: found } };
  });
  await toTasks(page);
  const first = await holdAnswer(page, "task_conflicts");
  await row(page, "Corrigir login").click();
  await first.held();
  await page.evaluate(() => { window.solvedFiles = ["src/Login.tsx"]; });
  await prompt(page).fill("Junte o login");
  await prompt(page).press("Enter");
  await button(panel(page), "Resolver conflito").click();
  const status = panel(page).getByRole("status").getByText("Falta 1 arquivo.");
  await expect(status).toBeVisible();
  await first.release();
  await expect(status).toBeVisible();
  await expect(conflict(page, "src/Login.tsx")).toHaveCount(0);
});

test("an update that stops on conflicts stays open when an older reading arrives", async ({ page }) => {
  await toTasks(page);
  const reading = await holdAnswer(page, "task_conflicts");
  await page.evaluate(() => { window.updateConflicts = [{ path: "src/Login.tsx", kind: "text" }]; });
  await row(page, "Corrigir login").click();
  await reading.held();
  await update(page).click();
  await expect(conflictsHeading(page)).toBeVisible();
  await reading.release();
  await expect(conflictsHeading(page)).toBeVisible();
  await expect(conflict(page, "src/Login.tsx")).toBeVisible();
});

test("a merge that is not the update opens no conflicts, and an action says why", async ({ page }) => {
  await page.evaluate(() => { window.otherMerge = true; });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(chat(page)).toBeVisible();
  await expect(button(panel(page), "Resolver conflito")).toHaveCount(0);
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  await update(page).click();
  await expect(panel(page).getByRole("alert")).toHaveText(/^O merge em andamento na cópia não é da atualização desta tarefa/);
  await expect(conflictsHeading(page)).toHaveCount(0);
});

test("a long refusal scrolls inside its own box", async ({ page }) => {
  const names = Array.from({ length: 200 }, (_, i) => `src/arquivo-${i}.log`).join(", ");
  const refusal = `Invalid input: Nada foi alterado: isto apagaria arquivos que só existem no seu disco: ${names}.`;
  const scrolls = async () => {
    const alert = panel(page).getByRole("alert");
    await expect(alert).toContainText("arquivo-199");
    const [content, height, tabIndex] = await alert.evaluate((el) => [el.scrollHeight, el.clientHeight, el.tabIndex]);
    expect(content).toBeGreaterThan(height);
    expect(height).toBeLessThanOrEqual(160);
    expect(tabIndex).toBe(0);
  };
  await page.evaluate((refusal) => {
    window.updateTaskError = refusal;
    window.taskUpdates = { login: { found: [], left: [] } };
  }, refusal);
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await button(panel(page), "Resolver conflito").click();
  await button(panel(page), "Terminar atualização").click();
  await scrolls();
  await expect(cancelUpdate(page)).toBeInViewport();

  await cancelUpdate(page).click();
  await expect(chat(page)).toBeVisible();
  await update(page).click();
  await scrolls();
  await expect(prompt(page)).toBeInViewport();
});

test("a request for permission takes the place of the conflicts", async ({ page }) => {
  await updateLogin(page, [text("src/Login.tsx")]);
  await button(panel(page), "Pedir ao agente").click();
  await page.evaluate(() => { window.permissionRequests = [{ title: "Editar src/Login.tsx" }]; });
  await expect(prompt(page)).toHaveValue(/^Resolva os conflitos/);
  const asking = await delay(page, "acp_send_prompt");
  await prompt(page).press("Enter");
  await asking.held();
  await button(panel(page), "Resolver conflito").click();
  await expect(chat(page)).toBeHidden();
  await asking.release();
  await expect(button(chat(page), "Permitir uma vez")).toBeVisible();
  await button(panel(page), "Resolver conflito").click();
  await expect(panel(page)).toContainText("O agente espera uma resposta sua na conversa.");
});

test("the screen of the person stays when an update reads the .fig files again", async ({ page }) => {
  await page.evaluate(() => { window.figsChanged = window.baseNews = true; });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await update(page).click();
  await expect(notice(page, "A tarefa recebeu o que estava em main.")).toBeVisible();
  await openDesigner(page);
  await expect(page.getByRole("button", { name: "Seleção enviada ao agente · Checkout" })).toBeVisible();
});

/** In a card. The one of the question has no title, which is in its heading. */
const historyOf = (container) => button(container, "Histórico");
const chatTab = (container) => button(container, "Chat");
const goBack = (container) => container.getByRole("button", { name: /^Voltar este pedido: / });
const goneText = "Este pedido já saiu da tarefa";
const goingBack = (page) => page.getByRole("dialog", { name: "Voltar um pedido" });
const leaving = (page) => goingBack(page).getByRole("list", { name: "Pedidos seguintes" });
/** Sends a request in `container`, which is over when its answer is there. */
async function ask(container, text) {
  const field = container.getByRole("textbox", { name: "Pedido ao agente" });
  await field.fill(text);
  await field.press("Enter");
  await expect(container.getByRole("article").filter({ hasText: text })).toContainText("Concluído");
}
const turn = (container, text) => container.getByRole("article").filter({ hasText: text });

test("each request of a task shows its commit, its files and what stayed out", async ({ page }) => {
  await page.evaluate(() => {
    window.commits = [
      { title: "Add login form", withheld: [".env", "server.key"],
        files: [{ path: "src/Login.tsx", kind: "added" }, { path: "src/App.tsx", kind: "modified" }] },
      // A question, with the same file still out.
      { withheld: [".env"] },
      { title: "Remove old form", files: [{ path: "src/Old.tsx", kind: "deleted" }] },
    ];
  });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  for (const text of ["Crie o login", "O que falta?", "Apague o antigo"]) await ask(chat(page), text);

  await expect(turn(chat(page), "Crie o login")).toHaveCount(0);
  await historyOf(chat(page)).click();
  const first = turn(chat(page), "Crie o login");
  await expect(first).toContainText("Commit · Add login form");
  await first.getByText("2 arquivos alterados neste pedido").click();
  await expect(first.getByRole("list", { name: "Arquivos do pedido" }).getByRole("listitem")).toHaveText(["Criado · src/Login.tsx", "Alterado · src/App.tsx"]);
  await expect(first).toContainText("Ficam fora do resultado da tarefa:");
  await expect(first.getByRole("list", { name: "Fora do resultado da tarefa" }).getByRole("listitem")).toHaveText([".env", "server.key"]);
  const second = turn(chat(page), "O que falta?");
  await expect(second).not.toContainText("Commit");
  await expect(goBack(second)).toHaveCount(0);
  const third = turn(chat(page), "Apague o antigo");
  await expect(goBack(chat(page))).toHaveCount(2);
  await expect(goBack(first)).toHaveAccessibleName("Voltar este pedido: Add login form");
  await expect(goBack(third)).toHaveAccessibleName("Voltar este pedido: Remove old form");
  await expect(third).toContainText("1 arquivo alterado neste pedido");
  await expect(third).not.toContainText("Ficam fora");
  expect(await fits(chat(page))).toBe(true);

  // The single conversation keeps the cards in History only.
  await chatTab(chat(page)).click();
  await expect(first).toHaveCount(0);
  await historyOf(chat(page)).click();
  await expect(first).toContainText("Commit · Add login form");
  await goBack(first).click();
  await expect(leaving(page).getByRole("listitem")).toHaveText(["Tarefas · Remove old form"]);
});

test("the warnings of a request are lines of their own, and stay on screen when its card grows", async ({ page }) => {
  await page.evaluate(() => {
    window.mockAgentReply = "Feito.\n\n".repeat(40);
    const files = [{ path: "src/Login.tsx", kind: "added" }];
    window.commits = [{ files, warnings: ["O .env fica de fora.", "Nada foi enviado."] }, { files }];
  });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(prompt(page)).toBeVisible();
  // The WebKit of the app does not keep the place of what is on screen by itself.
  const log = chat(page).getByRole("log");
  await log.evaluate((el) => { el.style.overflowAnchor = "none"; });
  const reading = await holdAnswer(page, "list_tasks");
  await ask(chat(page), "Crie o login");
  await reading.held();
  const last = chat(page).getByText("Nada foi enviado.");
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(last.locator("..")).toHaveText(/\nO \.env fica de fora\.\nNada foi enviado\.$/, { useInnerText: true });

  // The button comes only with the list.
  await expect(goBack(chat(page))).toHaveCount(0);
  await reading.release();
  await expect(goBack(chat(page))).toBeVisible();
  await expect(last).toBeInViewport({ ratio: 1 });

  // Who went up to read stays there.
  const again = await holdAnswer(page, "list_tasks");
  await ask(chat(page), "Crie os testes");
  await again.held();
  await log.evaluate((el) => { el.scrollTop = 100; });
  await twoFrames(page);
  await again.release();
  await expect(goBack(chat(page))).toHaveCount(1);
  await expect(log).toHaveJSProperty("scrollTop", 100);
  await historyOf(chat(page)).click();
  await expect(goBack(chat(page))).toHaveCount(2);
});

test("going back says that later requests leave too", async ({ page }) => {
  await page.evaluate(() => {
    const files = [{ path: "src/Login.tsx", kind: "modified" }];
    window.commits = ["Add form", "Draw screen", "Add tests"].map((title) => ({ title, files }));
  });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await ask(chat(page), "Crie o login");
  await openDesigner(page);
  await ask(designer(page), "Desenhe a tela");
  await toTasks(page);
  await ask(chat(page), "Crie os testes");

  // The last one takes nothing else.
  await goBack(turn(chat(page), "Crie os testes")).click();
  await expect(goingBack(page)).toContainText(
    "Voltar ao que havia antes deste pedido? Nada é apagado do histórico: o Braid cria um commit novo.");
  await expect(leaving(page)).toHaveCount(0);
  await button(goingBack(page), "Cancelar").click();

  await prompt(page).fill("Ainda não enviei");
  await historyOf(chat(page)).click();
  const undo = goBack(turn(chat(page), "Crie o login"));
  await undo.click();
  await expect(goingBack(page)).toContainText(
    "Voltar ao que havia antes deste pedido? Os pedidos seguintes também saem. Nada é apagado do histórico: o Braid cria um commit novo.");
  await expect(leaving(page).getByRole("listitem")).toHaveText(["Designer · Draw screen", "Tarefas · Add tests"]);
  await expect(goingBack(page).getByRole("heading")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(goingBack(page)).toHaveCount(0);
  await expect(undo).toBeFocused();
  expect(await read(page, "goneBack")).toBeUndefined();

  // A refusal is said in the dialog, and nothing that was written goes away.
  await page.evaluate(() => {
    window.goBackError = "Invalid input: Nada foi alterado: isto apagaria arquivos que só existem no seu disco: notas.txt.";
    window.goBackWarning = "Estes arquivos ficaram como estão no disco: .env.";
  });
  await undo.click();
  const confirm = button(goingBack(page), "Voltar este pedido");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(goingBack(page).getByRole("alert")).toHaveText("Nada foi alterado: isto apagaria arquivos que só existem no seu disco: notas.txt.");
  await page.evaluate(() => { window.goBackError = null; });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(goingBack(page)).toHaveCount(0);
  await expect(notice(page, "A tarefa voltou ao que era antes de “Add form”. Estes arquivos ficaram como estão no disco: .env.")).toBeVisible();
  // The button went away with the request.
  await expect(undo).toHaveCount(0);
  await expect(turn(chat(page), "Crie o login").getByText(goneText)).toBeFocused();
  await chatTab(chat(page)).click();
  await expect(prompt(page)).toHaveValue("Ainda não enviei");
  const [{ requests }] = await read(page, "tasks");
  expect(await read(page, "goneBack")).toEqual([requests[0].id]);
});

test("an undo that says why it stopped leaves the focus in the card of a request that is gone", async ({ page }) => {
  await page.evaluate(() => {
    const files = [{ path: "src/Login.tsx", kind: "modified" }];
    window.commits = ["Add form", "Add tests"].map((title) => ({ title, files }));
  });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  for (const text of ["Crie o login", "Crie os testes"]) await ask(chat(page), text);
  await historyOf(chat(page)).click();
  const undo = async (text, before, reason) => {
    const card = turn(chat(page), text);
    await goBack(card).click();
    await expect(goingBack(page)).toBeVisible();
    await page.evaluate(before);
    await button(goingBack(page), "Voltar este pedido").click();
    await expect(goingBack(page).getByRole("alert")).toHaveText(reason);
    await page.keyboard.press("Escape");
    await expect(goingBack(page)).toHaveCount(0);
    await expect(card.getByText(goneText, { exact: true })).toBeFocused();
  };
  // It had left already.
  await undo("Crie os testes", () => { window.tasks[0].requests[1].undone = true; }, "Este pedido já saiu da tarefa.");
  // It left now, and the documents could not be read again.
  await undo("Crie o login", () => { window.goBackReadError = "Figma parse error: Telas.fig está danificado."; }, "Telas.fig está danificado.");
});

test("a card says why it cannot look for its request, and tries again", async ({ page }) => {
  await page.evaluate(() => {
    window.commits = [{ title: "Add form", files: [{ path: "src/Login.tsx", kind: "modified" }] }];
    const { invoke } = window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke = (command, ...args) =>
      command === window.failing ? Promise.reject("I/O error: O disco falhou.") : invoke(command, ...args);
  });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await expect(prompt(page)).toBeVisible();
  await page.evaluate(() => { window.failing = "list_tasks"; });
  await ask(chat(page), "Crie o login");
  const card = turn(chat(page), "Crie o login");
  await expect(card.getByRole("alert")).toHaveText("Não foi possível ler esta tarefa de novo: O disco falhou.");
  await expect(goBack(card)).toHaveCount(0);
  const retry = button(card, "Tentar de novo");
  await retry.press("Enter");
  await expect(retry).toHaveAttribute("aria-disabled", "false");
  await expect(retry).toBeFocused();
  await page.evaluate(() => { window.failing = ""; });
  await retry.press("Enter");
  await expect(goBack(card)).toBeFocused();
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await fits(chat(page))).toBe(true);
});

test("an undo after an undo names only what is still in the task", async ({ page }) => {
  await page.evaluate(() => {
    const files = [{ path: "src/Login.tsx", kind: "modified" }];
    window.commits = ["Add form", "Fix form", "Add docs", "Add tests", "Add tests"].map((title) => ({ title, files }));
  });
  const undo = async (container) => {
    await goBack(container).click();
    await expect(button(goingBack(page), "Voltar este pedido")).toHaveAttribute("aria-disabled", "false");
  };
  const confirm = async () => {
    await button(goingBack(page), "Voltar este pedido").click();
    await expect(goingBack(page)).toHaveCount(0);
  };
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await ask(chat(page), "Pedido um");
  await ask(chat(page), "Pedido dois");
  await openDesigner(page);
  await ask(designer(page), "Pedido três");
  await toTasks(page);
  await historyOf(chat(page)).click();
  await undo(turn(chat(page), "Pedido dois"));
  await expect(leaving(page).getByRole("listitem")).toHaveText(["Designer · Add docs"]);
  await confirm();

  // The card stays in both chats, and nothing that left can bring something back.
  const second = turn(chat(page), "Pedido dois");
  await expect(second).toContainText("Commit · Fix form");
  await expect(second).toContainText(goneText);
  await expect(turn(chat(page), "Pedido um")).not.toContainText(goneText);
  await expect(goBack(chat(page))).toHaveCount(1);
  await openDesigner(page);
  await historyOf(designer(page)).click();
  await expect(turn(designer(page), "Pedido três")).toContainText(goneText);
  await expect(goBack(designer(page))).toHaveCount(0);
  await toTasks(page);

  // Two with the same title are two.
  await chatTab(chat(page)).click();
  await ask(chat(page), "Pedido quatro");
  await ask(chat(page), "Pedido cinco");
  await historyOf(chat(page)).click();
  await undo(turn(chat(page), "Pedido um"));
  await expect(leaving(page).getByRole("listitem")).toHaveText(["Tarefas · Add tests", "Tarefas · Add tests"]);
  await button(goingBack(page), "Cancelar").click();

  // Reopening the history keeps the state of every commit.
  await chatTab(chat(page)).click();
  await expect(second).toHaveCount(0);
  await historyOf(chat(page)).click();
  await expect(second).toContainText(goneText);
  await expect(goBack(chat(page))).toHaveCount(3);

  await undo(turn(chat(page), "Pedido um"));
  await confirm();
  await expect(chat(page).getByText(goneText)).toHaveCount(4);
  await expect(goBack(chat(page))).toHaveCount(0);
});

test("a request that the task does not know has no way back", async ({ page }) => {
  await page.evaluate(() => { window.commits = [{ title: "Add form", files: [{ path: "src/Login.tsx", kind: "modified" }] }]; });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await ask(chat(page), "Crie o login");
  await expect(goBack(chat(page))).toBeEnabled();
  await page.evaluate(() => { window.tasks[0].requests = []; });
  await back(page).click();
  await row(page, "Corrigir login").click();
  await expect(goBack(chat(page))).toHaveCount(0);
  await expect(chat(page)).toContainText("Commit · Add form");
  await expect(chat(page)).not.toContainText(goneText);
});

test("no request goes back while an agent works or an update is open", async ({ page }) => {
  await page.evaluate(() => { window.commits = [{ files: [{ path: "src/Login.tsx", kind: "modified" }] }]; });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  await ask(chat(page), "Crie o login");
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.reply = resolve; }); });
  await prompt(page).fill("Mais um");
  await prompt(page).press("Enter");
  await historyOf(chat(page)).click();
  await expect(goBack(chat(page))).toBeDisabled();
  await expect(goBack(chat(page))).toHaveAttribute("title", "Aguarde o agente para voltar um pedido.");
  await page.evaluate(() => window.reply());
  await expect(goBack(chat(page))).toBeEnabled();

  await page.evaluate((found) => { window.updateConflicts = found; }, [text("src/Login.tsx")]);
  await update(page).click();
  await button(panel(page), "Ver conversa").click();
  await expect(goBack(chat(page))).toBeDisabled();
  await expect(goBack(chat(page))).toHaveAttribute("title", "Termine ou cancele a atualização para voltar um pedido.");
});

const checkpoint = { id: "turn-one", files: [{ path: "src/Buy.tsx", kind: "modified" }] };
const takeChanges = (page) => button(chat(page), "Criar tarefa com estas alterações");

test("the free conversation keeps its restore point", async ({ page }) => {
  await page.evaluate((point) => {
    window.confirmAnswer = true;
    window.checkpoint = point;
    window.commits = [{ title: "Add form", files: point.files }];
  }, checkpoint);
  await toTasks(page);
  await row(page, "Conversa livre").click();
  await ask(chat(page), "Ajuste a compra");
  await expect(goBack(chat(page))).toHaveCount(0);
  await button(chat(page), "Restaurar ponto anterior").click();
  await expect(chat(page).getByText("Arquivos restaurados.")).toBeVisible();
  expect(await read(page, "restoredCheckpoint")).toBe("turn-one");
  expect((await read(page, "confirmRequests")).at(-1).message).toContain("Alterado · src/Buy.tsx");

  await back(page).click();
  await row(page, "Corrigir login").click();
  await ask(chat(page), "Crie o login");
  await expect(goBack(chat(page))).toBeVisible();
  await expect(button(chat(page), "Restaurar ponto anterior")).toHaveCount(0);
  await expect(takeChanges(page)).toHaveCount(0);
});

test("Criar tarefa com estas alterações opens the draft and starts with the changes", async ({ page }) => {
  await page.evaluate((point) => {
    window.startOffer = { base: "main", withheld: [], localFiles: [], revision: "offered", changes: point.files };
  }, checkpoint);
  await toTasks(page);
  await row(page, "Conversa livre").click();
  await ask(chat(page), "Explique a compra");
  await expect(takeChanges(page)).toHaveCount(0);
  await page.evaluate((point) => { window.checkpoint = point; }, checkpoint);
  await ask(chat(page), "Ajuste a compra");
  await ask(chat(page), "Ajuste o preço");
  await page.evaluate(() => { window.checkpoint = { id: "turn-four", files: [] }; });
  await ask(chat(page), "Está bom?");
  // It takes everything that is in the folder, so it is offered once.
  await expect(takeChanges(page)).toHaveCount(1);
  await expect(button(turn(chat(page), "Ajuste o preço"), "Criar tarefa com estas alterações")).toBeVisible();
  await prompt(page).fill("Ainda não enviei");
  await takeChanges(page).click();

  await expect(heading(page, "Nova tarefa")).toBeVisible();
  const title = panel(page).getByLabel("Título");
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("");
  await expect(panel(page).getByLabel("Descrição")).toHaveValue("");
  await title.fill("Compra nova");
  await begin(page).click();
  const carry = dialog(page).getByRole("radio", { name: "Levar para a tarefa. A pasta do projeto não muda." });
  await expect(carry).toBeChecked();
  await expect(dialog(page)).toContainText("Alterado · src/Buy.tsx");
  // The choice of the click stays with the form.
  await button(dialog(page), "Cancelar").click();
  await begin(page).click();
  await expect(carry).toBeChecked();
  await confirmStart(page).click();
  await expect(heading(page, "Compra nova")).toBeVisible();
  expect(await read(page, "startChoices")).toEqual([{ carry: true, localFiles: [], revision: "offered" }]);

  // The text that was not sent is of the free conversation.
  await back(page).click();
  await row(page, "Conversa livre").click();
  await expect(prompt(page)).toHaveValue("Ainda não enviei");
});

test("a task made of changes that are not in the folder any more says so", async ({ page }) => {
  await page.evaluate((point) => { window.checkpoint = point; }, checkpoint);
  await toTasks(page);
  await row(page, "Conversa livre").click();
  await ask(chat(page), "Ajuste a compra");
  await takeChanges(page).click();
  await panel(page).getByLabel("Título").fill("Compra nova");
  await begin(page).click();
  await expect(dialog(page)).toContainText("A pasta não tem mais alterações sem commit para levar.");
});

test("a suggested layer enters the context only after a click", async ({ page }) => {
  await page.evaluate(() => {
    window.tasks[1].context = [];
    window.mockAgentReply = `Pronto.\n\n\`\`\`braid-context\n${JSON.stringify([
      { file: "design/Telas.fig", nodeId: "1:1" }, { file: "design/Telas.fig", nodeId: "1:3" }, { file: "design/Telas.fig", nodeId: "7:7" },
    ])}\n\`\`\``;
  });
  await toTasks(page);
  await row(page, "Conversa livre").click();
  await ask(chat(page), "Pedido livre");
  const suggested = chat(page).getByRole("group", { name: "O agente sugere para o contexto da tarefa" });
  await expect(suggested).toHaveCount(0);
  await back(page).click();
  await row(page, "Filtro de datas").click();
  await ask(chat(page), "Crie o filtro");
  await expect(chat(page)).not.toContainText("braid-context");
  await expect(chat(page)).not.toContainText("nodeId");
  await expect(suggested.getByRole("button")).toHaveText(["Checkout", "Login"]);
  const context = chat(page).getByRole("group", { name: "Contexto da tarefa", exact: true });
  await expect(context).toHaveCount(0);
  expect((await read(page, "tasks"))[1].context).toEqual([]);

  // What was not saved stays, with the reason.
  await page.evaluate(() => {
    const { invoke } = window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke = (command, ...args) => {
      if (command !== "save_task") return invoke(command, ...args);
      window.__TAURI_INTERNALS__.invoke = invoke;
      return Promise.reject("Invalid input: A tarefa aceita até 20 itens de contexto.");
    };
  });
  await button(suggested, "Adicionar Checkout ao contexto").click();
  await expect(suggested.getByRole("alert")).toHaveText("A tarefa aceita até 20 itens de contexto.");
  await button(suggested, "Adicionar Checkout ao contexto").click();
  await expect(suggested.getByRole("button")).toHaveText(["Login"]);
  await expect(suggested.getByText("O agente sugere para o contexto da tarefa")).toBeFocused();
  await expect(context.getByRole("button")).toHaveText(["Checkout"]);
  // In the context, and not yet in a request.
  await expect(button(context, "Checkout")).toHaveAttribute("aria-pressed", "false");
  await button(suggested, "Adicionar Login ao contexto").click();
  await expect(suggested).toHaveCount(0);
  await expect(prompt(page)).toBeFocused();
  expect((await read(page, "tasks"))[1]).toMatchObject({ title: "Filtro de datas", context: [
    { file: "design/Telas.fig", nodeId: "1:1", name: "Checkout" }, { file: "design/Telas.fig", nodeId: "1:3", name: "Login" },
  ] });
  expect((await read(page, "prompts")).map(({ prompt }) => prompt)).toEqual(["Pedido livre", "Crie o filtro"]);
});

test("searching and opening another worktree leave the running task in its own window", async ({ page }) => {
  await toTasks(page);
  const search = page.getByRole("searchbox", { name: "Pesquisar tarefas" });
  await search.fill("pagina");
  await expect(row(page, "Nova página")).toBeVisible();
  await expect(row(page, "Corrigir login")).toHaveCount(0);
  await search.fill("braid/tarefa-login");
  await expect(row(page, "Corrigir login")).toBeVisible();
  await row(page, "Corrigir login").click();
  await page.evaluate(() => { window.replyHold = new Promise((resolve) => { window.reply = resolve; }); });
  await prompt(page).fill("Corrija o botão");
  await prompt(page).press("Enter");
  await expect(chat(page).getByRole("log")).toContainText("Resposta de code");
  await back(page).click();
  await search.fill("codigo");
  await expect(row(page, "Corrigir login").getByTitle("Código")).toBeVisible();
  await expect(row(page, "Filtro de datas")).toHaveCount(0);
  await search.clear();
  await expect(button(page, "Abrir Corrigir login em outra janela")).toHaveCount(0);
  await button(page, "Abrir Filtro de datas em outra janela").click();
  await expect.poll(() => read(page, "taskWindowRequests")).toEqual(["dates"]);
  await expect(row(page, "Filtro de datas")).toHaveAccessibleName("Filtro de datas Outra janela");
  await expect(button(page, "Descartar Filtro de datas")).toHaveCount(0);
  expect(await read(page, "openTaskRequests")).toEqual(["login"]);
  await expect(row(page, "Corrigir login")).toHaveAccessibleName("Corrigir login Agente trabalhando Aberta");
  await page.evaluate(() => window.reply());
});

test("task attachments stay with the chosen agent and the receipt contains no file contents", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  const panel = chat(page);
  await button(panel, "Adicionar contexto").click();
  const picker = page.getByRole("dialog", { name: "Selecionar contexto" });
  await picker.getByRole("combobox").fill("Título");
  await picker.getByRole("treeitem", { name: /Título/ }).first().click();
  const attach = (detail) => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent("braid:attach-context", { detail }));
  }, detail);
  await attach({ kind: "file", path: "src/Card.tsx" });
  await attach({ kind: "message", text: "Somente este trecho" });
  const items = panel.getByRole("group", { name: "Anexos do pedido" });
  await expect(items.getByRole("button", { name: /^Remover/ })).toHaveCount(3);
  await items.getByRole("button", { name: /^Remover Mensagem/ }).click();
  await expect(items.getByRole("button", { name: /^Remover/ })).toHaveCount(2);
  await button(items, "Escolher versão de src/Card.tsx").click();
  const version = page.getByRole("dialog", { name: "Qual versão enviar?" });
  await version.getByRole("radio", { name: /Atualizar até o envio/ }).check();
  await button(version, "Aplicar ao pedido").click();
  await expect(items).toContainText("Ao enviar");
  await ask(panel, "Compare os dois");
  const sent = (await read(page, "prompts")).at(-1);
  expect(sent.prompt).toContain("Produtos");
  expect(sent.prompt).toContain("Título");
  expect(sent.prompt).not.toContain("Somente este trecho");
  await expect(items).toHaveCount(0);
  await historyOf(panel).click();
  const receipt = turn(panel, "Compare os dois");
  await expect(receipt).toContainText("src/Card.tsx");
  await expect(receipt).toContainText("ao enviar");
  await expect(receipt).not.toContainText("Produtos");
  await openDesigner(page);
  await historyOf(designer(page)).click();
  await designer(page).getByTitle("Anexar pedido ao chat de Design").click();
  await ask(designer(page), "Refaça a tela");
  const shared = (await read(page, "prompts")).at(-1);
  expect(shared.mode).toBe("design");
  expect(shared.prompt).toContain("Compare os dois");
  expect(shared.prompt).not.toMatch(/Produtos|src\/Card|Título/);
});

test("a task keeps its agent, attachments and preview when switching between files and layers", async ({ page }) => {
  await button(page.getByRole("banner"), "Tarefas").click();
  await row(page, "Corrigir login").click();
  const project = page.getByRole("region", { name: "Arquivos do projeto" });
  const agent = page.getByRole("combobox", { name: "Agente do pedido" });
  await agent.selectOption("presentation");
  await project.getByRole("button", { name: /Loja/ }).click();
  await project.getByText("Aplicação", { exact: true }).click();
  await button(project, "src").click();
  await button(project, "Card.tsx").click();
  await expect(page.getByRole("region", { name: "Conteúdo do arquivo" })).toContainText("Produtos");
  await button(project, "Anexar src/Card.tsx").click();
  await expect(button(page, "Escolher versão de src/Card.tsx")).toBeVisible();
  await project.getByText("Design", { exact: true }).click();
  await button(project, "Telas.fig").click();
  await expect(page.getByRole("tab", { name: /^Layers/ })).toHaveAttribute("aria-selected", "true");
  const layers = await page.getByRole("tab", { name: /^Layers/ }).boundingBox();
  const canvas = await page.getByRole("region", { name: /Canvas editor/ }).boundingBox();
  expect(canvas.width).toBeGreaterThan(400);
  expect(layers.x).toBeGreaterThan(canvas.x + canvas.width);
  await expect(agent).toHaveValue("presentation");
  const slides = page.getByRole("region", { name: "Chat de Apresentação" });
  await ask(slides, "Prepare os slides");
  await agent.selectOption("code");
  await ask(chat(page), "Ajuste o site");
  expect((await read(page, "prompts")).map(({ mode }) => mode)).toEqual(["presentation", "code"]);
  expect((await read(page, "prompts"))[1].prompt).not.toContain("Produtos");
  await historyOf(chat(page)).click();
  await expect(chat(page)).toContainText("Prepare os slides");
  await expect(chat(page)).toContainText("Ajuste o site");
});

test("creates a slide deck and presents its editable frames without leaving the task", async ({ page }) => {
  await page.evaluate(() => {
    const deck = window.projectDocuments.documents[0];
    deck.name = "Produto.slides.fig";
    deck.filePath = "/projects/Loja/design/Produto.slides.fig";
  });
  await button(page, "Projetos").click();
  await button(page, "Abrir projeto").click();
  await toTasks(page);
  await row(page, "Corrigir login").click();
  const project = page.getByRole("region", { name: "Arquivos do projeto" });
  await project.getByRole("button", { name: /Loja/ }).click();
  await project.getByText("Apresentação", { exact: true }).click();
  await button(project, "Produto.slides.fig").click();
  const present = button(page, "Apresentar slides");
  await present.click();
  const viewer = page.getByRole("dialog", { name: "Produto.slides.fig" });
  await expect(viewer.getByRole("status")).toHaveText("1 / 2");
  await expect(button(viewer, "Anterior")).toBeDisabled();
  await button(viewer, "Próximo").click();
  await expect(viewer.getByRole("status")).toHaveText("2 / 2");
  await expect(button(viewer, "Próximo")).toBeDisabled();
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByRole("status")).toHaveText("1 / 2");
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(present).toBeFocused();
  await button(project, "Criar apresentação").click();
  await expect(button(project, "Apresentação.slides.fig")).toBeVisible();
  await expect(heading(page, "Corrigir login")).toBeVisible();
  await present.click();
  const created = page.getByRole("dialog", { name: "Apresentação.slides.fig" });
  await expect(created.getByRole("status")).toHaveText("1 / 1");
  await expect(created).toContainText("Slide 1");
  await button(created, "Sair").click();
  await expect(created).toBeHidden();
  await expect(button(project, "Produto.slides.fig")).toBeVisible();
});

test("agent access belongs to the project and confirmation preserves a declined draft", async ({ page }) => {
  await toTasks(page);
  await row(page, "Corrigir login").click();
  const agent = page.getByRole("combobox", { name: "Agente do pedido" });
  await agent.selectOption("presentation");
  await page.getByTitle("Configurar agente", { exact: true }).filter({ visible: true }).click();
  const profile = page.getByRole("dialog", { name: "Acessos de Apresentação" });
  await profile.getByLabel("Confirmar antes de enviar pedidos de edição").check();
  await button(profile, "Salvar acessos").click();
  const field = page.getByRole("textbox", { name: "Pedido ao agente" });
  await field.fill("Um slide");
  await field.press("Enter");
  await expect.poll(() => read(page, "confirmRequests")).toHaveLength(1);
  await expect(field).toHaveValue("Um slide");
  expect(await read(page, "prompts")).toHaveLength(0);
  await agent.selectOption("code");
  await ask(chat(page), "Revise meu app");
  await agent.selectOption("presentation");
  await page.getByTitle("Configurar agente", { exact: true }).filter({ visible: true }).click();
  await profile.getByLabel("Permitir edição").uncheck();
  await profile.getByLabel("MCP do Braid").uncheck();
  await button(profile, "Salvar acessos").click();
  await field.press("Enter");
  await expect.poll(() => read(page, "agentAccess")).toMatchObject({ presentation: { readOnly: true, disableMcp: true } });
  expect(await read(page, "confirmRequests")).toHaveLength(1);
});

test("opens a repository slide deck in the canvas and can attach its frames", async ({ page }) => {
  await page.evaluate(() => { window.configuredFile = "Novidades.slides.fig"; });
  await toTasks(page);
  await row(page, "Corrigir login").click();
  const project = page.getByRole("region", { name: "Arquivos do projeto" });
  await project.getByRole("button", { name: /Loja/ }).click();
  await project.getByText("Aplicação", { exact: true }).click();
  await button(project, "Novidades.slides.fig").click();
  await expect(button(page, "Apresentar slides")).toBeVisible();
  await button(project, "Anexar Novidades.slides.fig").click();
  await expect(button(page, "Escolher versão de Novidades.slides.fig")).toBeVisible();
  await expect(heading(page, "Corrigir login")).toBeVisible();
});
