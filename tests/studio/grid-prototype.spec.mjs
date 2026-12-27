import { test, expect, origin, serveApp, openDesigner } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const panel = (page) => page.getByRole("complementary", { name: "Inspetor de propriedades" });
const layer = (page, name) => page.getByRole("complementary").first().getByText(name, { exact: true }).first();
const player = (page) => page.getByRole("dialog", { name: "Reprodução do protótipo" });

function installControls() {
  const base = {
    docId: "app", nodeType: "FRAME", x: 0, y: 0, width: 280, height: 36, rotation: 0, opacity: 1, visible: true, cornerRadius: 0, cornerRadii: null,
    fills: [], strokes: [], strokeWeight: 0, effects: [], children: [], boundVariables: {}, variantProperties: {}, autoLayout: null, text: null,
    instanceRef: null, isComponentSet: false, interactions: [],
  };
  const controls = [
    ["Avisos", "switch/false/false"], ["Termos", "checkbox/true/false"], ["Nome", "input/default"], ["Notas", "textarea/default"],
    ["Cidade", "select/default"], ["Vistas", "tabs/first"], ["Volume", "slider/default"], ["Bloqueado", "checkbox/false/true"],
  ].map(([name, key], i) => ({
    ...base, id: "1:" + (20 + i), name, nodeType: "INSTANCE", x: 24, y: 16 + i * 48, liveControl: i !== 0,
    instanceRef: { symbolId: "2:" + i, componentName: name, overrides: {}, resolution: "cross_file_ds", componentKey: "shadcn:" + key, sourceDocId: "ds" },
  }));
  const guid = (localID) => ({ sessionID: 1, localID });
  const counter = { ...base, name: "Contador", id: "1:88", nodeType: "TEXT", x: 24, y: 425, text: {
    characters: "0", fontSize: 16, fontWeight: 500, fontFamily: "Inter", letterSpacing: 0, lineHeight: 20,
  }, boundVariables: { TEXT_DATA: "count" }, interactions: [{
    id: "1:89", trigger: "ON_CLICK", action: "SET_VARIABLE", destinationId: null, transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC",
    source: { actions: [{ connectionType: "SET_VARIABLE", targetVariableID: guid(70), targetVariableValue: {
      expressionValue: { expressionFunction: "ADDITION", expressionArguments: [{ value: { alias: { guid: guid(70) } } }, { value: { floatValue: 1 } }] },
    } }] },
  }] };
  window.prototypeDocument = {
    id: "app", name: "App.fig", role: "screen", filePath: null, images: {}, components: [],
    variables: [{ id: "1:70", docId: "app", valueType: "FLOAT", name: "count", collectionId: "1:71", collectionName: "Estado", value: 0, modeValues: {} }],
    variableCollections: [], nodeCount: 11,
    pages: [{ ...base, id: "page", nodeType: "CANVAS", name: "Telas", children: [
      { ...base, id: "1:10", name: "Preferências", width: 340, height: 480, children: [...controls, counter],
        autoLayout: { mode: "VERTICAL", spacing: 12, paddingLeft: 0, paddingTop: 0, paddingRight: 0, paddingBottom: 0, primarySizing: "FIXED", counterSizing: "FIXED", primaryAlign: "MIN", counterAlign: "MIN", wrap: false } },
    ] }],
  };
}

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.addInitScript(installControls);
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
  await button(page, "Criar tela em branco").click();
  await page.getByRole("tab", { name: /^Layers/ }).click();
  const expand = button(page, "Expandir Preferências");
  if (await expand.count()) await expand.click();
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

test("Grid inspector keeps track IDs and sends cell anchors and spans through editor ops", async ({ page }) => {
  await layer(page, "Preferências").click();
  await button(panel(page), "Grid").click();
  const columns = panel(page).getByLabel("Colunas", { exact: true });
  await expect(columns).toHaveValue("1fr 1fr");
  const initial = await page.evaluate(() => window.prototypeDocument.pages[0].children[0].grid.columns);
  await columns.fill("80px 2fr hug");
  await columns.press("Enter");
  await expect.poll(() => page.evaluate(() => window.prototypeDocument.pages[0].children[0].grid.columns.length)).toBe(3);
  const saved = await page.evaluate(() => window.prototypeDocument.pages[0].children[0].grid);
  expect(saved.columns.map((track) => track.kind)).toEqual(["FIXED", "FLEX", "HUG"]);
  expect(saved.columns[1].id).toBe(initial[1].id);
  await layer(page, "Avisos").click();
  await panel(page).getByLabel("Coluna inicial").selectOption(initial[1].id);
  await panel(page).getByLabel("Ocupar colunas").fill("2");
  await expect.poll(() => page.evaluate(() => window.editorRequests.at(-1).ops[0].patch.grid))
    .toMatchObject({ columnAnchor: initial[1].id, columnSpan: 2 });
});

const nodeOf = (page, name) => page.evaluate((name) => {
  const screen = window.prototypeDocument.pages[0].children[0];
  return screen.name === name ? screen : screen.children.find((node) => node.name === name);
}, name);
const gridOf = async (page, name) => (await nodeOf(page, name)).grid;

/** Keep the answers of the next edits. `answer` and `refuse` let the oldest one go. */
async function holdAnswers(page) {
  await page.evaluate(() => { window.heldEdits = []; });
}
const waiting = (page) => page.evaluate(() => window.heldEdits.length);
/** The fields already had the values before the answer. Its own name for a layer says that it arrived. */
async function answer(page) {
  await expect.poll(() => waiting(page)).toBeGreaterThan(0);
  const name = await page.evaluate(() => {
    window.answers = (window.answers ?? 0) + 1;
    const name = `Contador ${window.answers}`;
    window.heldEdits.shift()((doc) => { doc.pages[0].children[0].children.at(-1).name = name; });
    return name;
  });
  await expect(layer(page, name)).toBeVisible();
}
async function refuse(page) {
  await expect.poll(() => waiting(page)).toBeGreaterThan(0);
  await page.evaluate(() => { window.heldEdits.shift()(); });
}
/** Someone else changes a layer, as the agent does. */
const outside = (page, name, change) => page.evaluate(([name, change]) => {
  const screen = window.prototypeDocument.pages[0].children[0];
  const node = screen.name === name ? screen : screen.children.find((node) => node.name === name);
  for (const [key, value] of Object.entries(change)) node[key] = { ...node[key], ...value };
  window.emitWorkspaceUpdate({ documents: [structuredClone(window.prototypeDocument)] });
}, [name, change]);

test("Grid edits made before the previous answer add up", async ({ page }) => {
  await layer(page, "Preferências").click();
  await button(panel(page), "Grid").click();
  const field = (name) => panel(page).getByLabel(name, { exact: true });
  await expect(field("Colunas")).toHaveValue("1fr 1fr");
  const { columns: [first, second] } = await gridOf(page, "Preferências");

  await holdAnswers(page);
  await field("Entre colunas").fill("24");
  await field("Entre linhas").fill("8");
  await field("Linhas").fill("40px hug");
  await field("Linhas").press("Enter");
  await field("Colunas").fill("80px 2fr hug");
  await field("Colunas").press("Enter");
  await field("Colunas").fill("80px 3fr hug");
  await field("Colunas").press("Enter");
  expect(await waiting(page)).toBe(5);
  expect(await gridOf(page, "Preferências")).toMatchObject({
    columnGap: 24, rowGap: 8, rows: [{ kind: "FIXED" }, { kind: "HUG" }], columns: [{ value: 80 }, { value: 3 }, { kind: "HUG" }],
  });
  const third = (await page.evaluate(() => window.editorRequests.at(-2).ops[0].patch.grid.columns[2])).id;
  const shown = async () => {
    await expect(field("Entre colunas")).toHaveValue("24");
    await expect(field("Entre linhas")).toHaveValue("8");
    await expect(field("Linhas")).toHaveValue("40px hug");
    await expect(field("Colunas")).toHaveValue("80px 3fr hug");
  };
  await shown();
  while (await waiting(page)) {
    await answer(page);
    await shown();
  }
  // The tracks keep the ids that the cells use, even the one that no answer had yet.
  expect((await gridOf(page, "Preferências")).columns).toEqual([
    { id: first.id, kind: "FIXED", value: 80 }, { id: second.id, kind: "FLEX", value: 3 }, { id: third, kind: "HUG", value: 1 },
  ]);
});

test("Grid cell edits made before the previous answer add up", async ({ page }) => {
  await layer(page, "Preferências").click();
  await button(panel(page), "Grid").click();
  await expect(panel(page).getByLabel("Colunas", { exact: true })).toHaveValue("1fr 1fr");
  const { columns, rows } = await gridOf(page, "Preferências");
  await layer(page, "Avisos").click();
  // The label of a select also has the text of its options.
  const field = (name) => panel(page).getByLabel(name);

  await holdAnswers(page);
  await field("Coluna inicial").selectOption(columns[1].id);
  await field("Ocupar colunas").fill("2");
  await field("Linha inicial").selectOption(rows[0].id);
  await field("Ocupar linhas").fill("3");
  expect(await waiting(page)).toBe(4);
  expect(await gridOf(page, "Avisos")).toMatchObject({
    columnAnchor: columns[1].id, columnSpan: 2, rowAnchor: rows[0].id, rowSpan: 3,
  });
  const shown = async () => {
    await expect(field("Coluna inicial")).toHaveValue(columns[1].id);
    await expect(field("Ocupar colunas")).toHaveValue("2");
    await expect(field("Linha inicial")).toHaveValue(rows[0].id);
    await expect(field("Ocupar linhas")).toHaveValue("3");
  };
  await shown();
  while (await waiting(page)) {
    await answer(page);
    await shown();
  }
});

test("a refused Grid edit gives the field back to the document", async ({ page }) => {
  await layer(page, "Preferências").click();
  await button(panel(page), "Grid").click();
  const field = (name) => panel(page).getByLabel(name, { exact: true });
  await expect(field("Entre colunas")).toHaveValue("12");

  await holdAnswers(page);
  await page.evaluate(() => { window.refuseEdit = () => true; });
  await field("Entre colunas").fill("24");
  await field("Colunas").fill("80px 2fr");
  await field("Colunas").press("Enter");
  await expect(field("Entre colunas")).toHaveValue("24");
  await refuse(page);
  await expect(field("Entre colunas")).toHaveValue("12");
  await expect(field("Colunas")).toHaveValue("80px 2fr");
  await refuse(page);
  await expect(field("Colunas")).toHaveValue("1fr 1fr");
  await expect(page.getByText(/Erro ao editar layout/)).toBeVisible();

  // The next edit starts from the document, without the refused ones.
  await page.evaluate(() => { window.refuseEdit = null; });
  await field("Entre linhas").fill("8");
  await answer(page);
  await expect(field("Entre linhas")).toHaveValue("8");
  expect(await gridOf(page, "Preferências")).toMatchObject({ columnGap: 12, rowGap: 8, columns: [{ value: 1 }, { value: 1 }] });
});

test("a Grid edit on its way stays with its layer, and the document wins afterwards", async ({ page }) => {
  await layer(page, "Preferências").click();
  await button(panel(page), "Grid").click();
  const field = (name) => panel(page).getByLabel(name, { exact: true });
  await expect(field("Colunas")).toHaveValue("1fr 1fr");

  await holdAnswers(page);
  await field("Entre colunas").fill("24");
  await layer(page, "Avisos").click();
  await field("Ocupar colunas").fill("2");
  await layer(page, "Termos").click();
  await expect(field("Ocupar colunas")).toHaveValue("1");
  await field("Ocupar linhas").fill("3");
  await layer(page, "Avisos").click();
  await expect(field("Ocupar colunas")).toHaveValue("2");
  await expect(field("Ocupar linhas")).toHaveValue("1");
  await field("Ocupar linhas").fill("4");
  await layer(page, "Preferências").click();
  await expect(field("Entre colunas")).toHaveValue("24");
  await field("Entre linhas").fill("8");
  expect(await waiting(page)).toBe(5);
  while (await waiting(page)) await answer(page);
  expect(await gridOf(page, "Preferências")).toMatchObject({ columnGap: 24, rowGap: 8 });
  expect(await gridOf(page, "Avisos")).toMatchObject({ columnSpan: 2, rowSpan: 4 });
  expect(await gridOf(page, "Termos")).toMatchObject({ columnSpan: 1, rowSpan: 3 });
  await expect(field("Entre linhas")).toHaveValue("8");

  // The agent changes the grid while an edit is on its way, and again after the answer.
  await field("Entre colunas").fill("30");
  await outside(page, "Preferências", { grid: { rowGap: 16 } });
  await expect(field("Entre linhas")).toHaveValue("16");
  await expect(field("Entre colunas")).toHaveValue("30");
  await answer(page);
  await outside(page, "Preferências", { grid: { columnGap: 40, rowGap: 20, columns: [{ id: "9:1", kind: "FIXED", value: 64 }] } });
  await expect(field("Entre colunas")).toHaveValue("40");
  await expect(field("Entre linhas")).toHaveValue("20");
  await expect(field("Colunas")).toHaveValue("64px");
});

test("library controls use keyboard and local state alongside Kiwi actions and restart cleanly", async ({ page }) => {
  await openDesigner(page, "prototype");
  await layer(page, "Avisos").click();
  await panel(page).getByLabel("Controle interativo").check();
  await expect.poll(() => page.evaluate(() => window.editorRequests.at(-1).ops[0].patch.liveControl)).toBe(true);
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const toggle = dialog.getByRole("switch", { name: "Avisos" });
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  await page.keyboard.press("Tab");
  const checkbox = dialog.getByRole("checkbox", { name: "Termos" });
  await expect(checkbox).toBeFocused();
  await checkbox.press("Space");
  await expect(checkbox).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Bloqueado" })).toBeDisabled();
  const name = dialog.getByRole("textbox", { name: "Nome" });
  await name.pressSequentially("Ana Maria");
  await expect(name).toHaveValue("Ana Maria");
  await dialog.getByRole("textbox", { name: "Notas" }).fill("Notas da Ana");
  const select = dialog.getByRole("combobox", { name: "Cidade" });
  await select.press("o");
  await expect(select).toHaveValue("Opção 1");
  await dialog.getByRole("tab", { name: "Visão geral" }).press("ArrowRight");
  await expect(dialog.getByRole("tab", { name: "Análises", selected: true })).toBeFocused();
  await dialog.getByRole("slider").press("ArrowRight");
  await expect(dialog.getByRole("slider")).toHaveValue("51");
  const counter = dialog.getByRole("button", { name: /Contador/ });
  await counter.press("Enter");
  await expect(counter).toHaveText("1");
  await expect(name).toHaveValue("Ana Maria");
  await button(dialog, "Reiniciar").click();
  await expect(counter).toHaveText("0");
  await expect(toggle).not.toBeChecked();
  await expect(name).toHaveValue("");
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});
