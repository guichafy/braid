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
const layoutOf = async (page, name) => (await nodeOf(page, name)).autoLayout;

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

/** The fields of Auto Layout. The label of a number is the text before it. */
function autoLayout(page) {
  const section = panel(page).locator("section").filter({ has: page.getByRole("heading", { name: "Auto Layout", exact: true }) });
  return {
    number: (label) => section.locator(`span:text-is("${label}") + input`),
    sizing: (axis) => section.getByRole("combobox").nth(axis === "Principal" ? 0 : 1),
    button: (name) => button(section, name),
  };
}

test("Auto Layout edits made before the previous answer add up", async ({ page }) => {
  await layer(page, "Preferências").click();
  const layout = autoLayout(page);
  await expect(layout.number("Gap")).toHaveValue("12");

  await holdAnswers(page);
  await layout.number("Gap").fill("24");
  await layout.number("T").fill("8");
  await layout.number("L").fill("16");
  await layout.sizing("Principal").selectOption("AUTO");
  await layout.sizing("Secundário").selectOption("FILL");
  await layout.button("Row").click();
  await layout.button("Space Between").click();
  await layout.button("Wrap").click();
  await layout.number("Gap").fill("30");
  const expected = {
    mode: "HORIZONTAL", spacing: 30, paddingTop: 8, paddingRight: 0, paddingBottom: 0, paddingLeft: 16,
    primarySizing: "AUTO", counterSizing: "FILL", primaryAlign: "SPACE_BETWEEN", counterAlign: "MIN", wrap: true,
  };
  expect(await waiting(page)).toBe(9);
  expect(await layoutOf(page, "Preferências")).toEqual(expected);
  const shown = async () => {
    await expect(layout.number("Gap")).toHaveValue("30");
    await expect(layout.number("T")).toHaveValue("8");
    await expect(layout.number("L")).toHaveValue("16");
    await expect(layout.sizing("Principal")).toHaveValue("AUTO");
    await expect(layout.sizing("Secundário")).toHaveValue("FILL");
  };
  await shown();
  // A second click takes the first one back, even without its answer.
  await layout.button("Wrap").click();
  await layout.button("Space Between").click();
  while (await waiting(page)) {
    await answer(page);
    await shown();
  }
  expect(await layoutOf(page, "Preferências")).toEqual({ ...expected, primaryAlign: "MIN", wrap: false });
});

test("Auto Layout and Grid edits add up while the frame becomes a grid", async ({ page }) => {
  await layer(page, "Preferências").click();
  const layout = autoLayout(page);
  const field = (name) => panel(page).getByLabel(name, { exact: true });
  await expect(layout.number("Gap")).toHaveValue("12");

  await holdAnswers(page);
  await layout.number("T").fill("8");
  await layout.number("Gap").fill("24");
  await layout.button("Grid").click();
  await field("Entre linhas").fill("6");
  await layout.number("B").fill("10");
  expect(await waiting(page)).toBe(5);
  const shown = async () => {
    await expect(layout.button("Grid")).toHaveAttribute("aria-pressed", "true");
    await expect(field("Colunas")).toHaveValue("1fr 1fr");
    await expect(field("Entre colunas")).toHaveValue("24");
    await expect(field("Entre linhas")).toHaveValue("6");
    await expect(layout.number("T")).toHaveValue("8");
    await expect(layout.number("B")).toHaveValue("10");
  };
  await shown();
  while (await waiting(page)) {
    await answer(page);
    await shown();
  }
  const { autoLayout: saved, grid } = await nodeOf(page, "Preferências");
  expect(saved).toMatchObject({ mode: "GRID", spacing: 24, paddingTop: 8, paddingBottom: 10, primarySizing: "FIXED" });
  expect(grid).toMatchObject({ columnGap: 24, rowGap: 6, columns: [{ value: 1 }, { value: 1 }] });
});

test("a refused Auto Layout edit gives the field back to the document", async ({ page }) => {
  await layer(page, "Preferências").click();
  const layout = autoLayout(page);
  await expect(layout.number("Gap")).toHaveValue("12");

  await holdAnswers(page);
  await page.evaluate(() => { window.refuseEdit = () => true; });
  await layout.number("Gap").fill("24");
  await layout.sizing("Principal").selectOption("AUTO");
  await expect(layout.number("Gap")).toHaveValue("24");
  await expect(layout.sizing("Principal")).toHaveValue("AUTO");
  await refuse(page);
  await expect(layout.number("Gap")).toHaveValue("12");
  await expect(layout.sizing("Principal")).toHaveValue("AUTO");
  await refuse(page);
  await expect(layout.sizing("Principal")).toHaveValue("FIXED");
  await expect(page.getByText(/Erro ao editar layout/)).toBeVisible();

  // The next edit starts from the document, without the refused ones.
  await page.evaluate(() => { window.refuseEdit = null; });
  await layout.number("T").fill("8");
  await answer(page);
  await expect(layout.number("T")).toHaveValue("8");
  expect(await layoutOf(page, "Preferências")).toMatchObject({ spacing: 12, paddingTop: 8, primarySizing: "FIXED" });
});

test("an Auto Layout edit on its way stays with its layer, and the document wins afterwards", async ({ page }) => {
  const initial = await layoutOf(page, "Preferências");
  for (const name of ["Avisos", "Termos"]) await outside(page, name, { autoLayout: initial });
  await layer(page, "Preferências").click();
  const layout = autoLayout(page);
  await expect(layout.number("Gap")).toHaveValue("12");

  await holdAnswers(page);
  await layout.number("Gap").fill("24");
  await layer(page, "Avisos").click();
  await expect(layout.number("Gap")).toHaveValue("12");
  await layout.number("T").fill("2");
  await layer(page, "Termos").click();
  await expect(layout.number("T")).toHaveValue("0");
  await layout.number("B").fill("3");
  await layer(page, "Avisos").click();
  await expect(layout.number("T")).toHaveValue("2");
  await expect(layout.number("B")).toHaveValue("0");
  await layout.number("B").fill("4");
  await layer(page, "Preferências").click();
  await expect(layout.number("Gap")).toHaveValue("24");
  await layout.number("T").fill("8");
  expect(await waiting(page)).toBe(5);
  while (await waiting(page)) await answer(page);
  expect(await layoutOf(page, "Preferências")).toMatchObject({ spacing: 24, paddingTop: 8, paddingBottom: 0 });
  expect(await layoutOf(page, "Avisos")).toMatchObject({ spacing: 12, paddingTop: 2, paddingBottom: 4 });
  expect(await layoutOf(page, "Termos")).toMatchObject({ spacing: 12, paddingTop: 0, paddingBottom: 3 });

  // The agent changes the layer while an edit is on its way, and again after the answer.
  await layout.number("Gap").fill("30");
  await outside(page, "Preferências", { autoLayout: { paddingTop: 16 } });
  await expect(layout.number("T")).toHaveValue("16");
  await expect(layout.number("Gap")).toHaveValue("30");
  await answer(page);
  await outside(page, "Preferências", { autoLayout: { spacing: 40, paddingTop: 20 } });
  await expect(layout.number("Gap")).toHaveValue("40");
  await expect(layout.number("T")).toHaveValue("20");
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

test("variables with the same name change spacing, variant and text by ID, and an invalid action changes nothing", async ({ page }) => {
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const [screen] = doc.pages[0].children;
    const guid = (localID) => ({ sessionID: 1, localID });
    const alias = (localID) => ({ value: { alias: { guid: guid(localID) } } });
    const set = (localID, targetVariableValue) => ({ connectionType: "SET_VARIABLE", targetVariableID: guid(localID), targetVariableValue });
    const link = (id, ...actions) => ({ id, trigger: "ON_CLICK", action: actions.length > 1 ? "MULTIPLE" : "SET_VARIABLE", destinationId: null,
      transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC", source: { actions } });
    const variable = (id, name, valueType, value, collection) => ({ id, docId: "app", name, valueType, value, modeValues: {},
      collectionId: collection, collectionName: collection });
    // The other collection comes last, so its variables used to take the name.
    doc.variables.push(variable("1:72", "gap", "FLOAT", 12, "A"), variable("1:74", "ligado", "BOOLEAN", false, "A"),
      variable("1:73", "gap", "FLOAT", 4, "B"), variable("1:75", "ligado", "BOOLEAN", true, "B"));

    const label = screen.children.at(-1);
    const text = (id, characters) => ({ ...label, id, name: "Estado", x: 0, y: 0, boundVariables: {}, interactions: [], text: { ...label.text, characters } });
    const variant = (id, Ativo, child) => ({ ...label, id, name: `Ativo=${Ativo}`, nodeType: "SYMBOL", text: null, boundVariables: {}, interactions: [],
      variantProperties: { Ativo }, children: [child] });
    doc.pages[0].children.push({ ...screen, id: "1:50", name: "Chave", x: 900, isComponentSet: true, autoLayout: null, children: [
      variant("1:51", "False", text("1:53", "Desligado")), variant("1:52", "True", text("1:54", "Ligado")),
    ] });
    Object.assign(screen, { boundVariables: { itemSpacing: "gap", paddingTop: "gap" }, variableBindings: { itemSpacing: "1:72", paddingTop: "1:72" } });
    Object.assign(label.interactions[0].source, { actions: [
      ...label.interactions[0].source.actions, set(72, { value: { floatValue: 40 } }),
      set(74, { value: { expressionValue: { expressionFunction: "NOT", expressionArguments: [alias(74)] } } }),
    ] });
    screen.children.push(
      { ...label, id: "1:90", name: "Chave", nodeType: "INSTANCE", y: 460, text: null, boundVariables: {}, interactions: [], children: [text("1:91", "Desligado")],
        instanceRef: { symbolId: "1:51", componentName: "Ativo=False", overrides: {}, resolution: "local", componentKey: null, sourceDocId: "app" },
        variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Ativo", value: alias(74) }] } } } },
      { ...text("1:92", "Quebrar"), name: "Quebrar", y: 500, interactions: [link("1:93", set(72, { value: { floatValue: 99 } }), set(99, { value: { floatValue: 1 } }))] },
    );
    screen.height = 560;
    // A name that looks like the missing ID must not stand for it.
    doc.variables.push(variable("1:76", "1:99", "FLOAT", 0, "B"));
    window.layouts = [];
    window.mockPresentationLayout = (layers) => {
      const { spacing, paddingTop } = layers[0].autoLayout;
      window.layouts.push([spacing, paddingTop]);
      return layers.map(({ x, y, width, height }) => [x, y, width, height]);
    };
    window.emitWorkspaceUpdate({ documents: [structuredClone(doc)] });
  });
  await layer(page, "Preferências").click();
  await openDesigner(page, "prototype");
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const state = dialog.locator('[data-fig-layer="1:90"]');
  const counter = dialog.getByRole("button", { name: /^Contador/ });
  const lastLayout = () => page.evaluate(() => window.layouts.at(-1));
  await expect(state).toHaveText("Desligado");

  await dialog.locator("details").getByText("1 aviso de compatibilidade").click();
  await expect(dialog.locator("details").getByRole("listitem")).toHaveText("Quebrar · Ligação 1. A variável não foi encontrada.");
  await dialog.getByRole("button", { name: /^Quebrar/ }).click();
  await expect(state).toHaveText("Desligado");
  expect(await page.evaluate(() => window.layouts.flat().includes(99))).toBe(false);

  await counter.click();
  await expect(counter).toHaveText("1");
  await expect(state).toHaveText("Ligado");
  await expect.poll(lastLayout).toEqual([40, 40]);
  await counter.click();
  await expect(state).toHaveText("Desligado");
  await counter.click();
  await expect(state).toHaveText("Ligado");
  await button(dialog, "Reiniciar").click();
  await expect(counter).toHaveText("0");
  await expect(state).toHaveText("Desligado");
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(0);
});

test("hovering a bound variant keeps working after a variable action and gives way to its own variable", async ({ page }) => {
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const [screen] = doc.pages[0].children;
    const guid = (localID) => ({ sessionID: 1, localID });
    doc.variables.push({ id: "1:74", docId: "app", name: "estado", valueType: "STRING", value: "Normal", modeValues: {}, collectionId: "1:71", collectionName: "Estado" });
    const label = screen.children.at(-1);
    const text = (id, characters) => ({ ...label, id, name: "Rótulo", x: 0, y: 0, boundVariables: {}, interactions: [], text: { ...label.text, characters } });
    const link = { trigger: "ON_CLICK", destinationId: null, transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC" };
    const box = { ...label, text: null, boundVariables: {}, interactions: [] };
    doc.pages[0].children.push({ ...screen, id: "1:50", name: "Botão", x: 900, isComponentSet: true, autoLayout: null,
      children: ["Normal", "Destaque", "Pressionado"].map((Estado, i) => ({ ...box, id: "1:5" + (i + 1), name: `Estado=${Estado}`, nodeType: "SYMBOL",
        variantProperties: { Estado }, children: [text("1:6" + (i + 1), Estado)] })) });
    screen.children.push(
      { ...box, id: "1:90", name: "Botão", nodeType: "INSTANCE", y: 460, children: [text("1:91", "Normal")],
        instanceRef: { symbolId: "1:51", componentName: "Estado=Normal", overrides: {}, resolution: "local", componentKey: null, sourceDocId: "app" },
        interactions: [{ ...link, id: "1:92", trigger: "ON_HOVER", action: "SWAP_STATE", destinationId: "1:52" }],
        variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Estado", value: { value: { alias: { guid: guid(74) } } } }] } } } },
      { ...text("1:93", "Pressionar"), name: "Pressionar", y: 500, interactions: [{ ...link, id: "1:94", action: "SET_VARIABLE",
        source: { actions: [{ connectionType: "SET_VARIABLE", targetVariableID: guid(74), targetVariableValue: { value: { textValue: "Pressionado" } } }] } }] },
    );
    screen.height = 560;
    window.emitWorkspaceUpdate({ documents: [structuredClone(doc)] });
  });
  await layer(page, "Preferências").click();
  await openDesigner(page, "prototype");
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  // The variant that leaves is still there for a moment.
  const bound = dialog.locator('[data-playing] [data-fig-layer="1:90"]');
  const counter = dialog.getByRole("button", { name: /^Contador/ });
  const hover = async (rest) => {
    await expect(bound).toHaveText(rest);
    await bound.hover();
    await expect(bound).toHaveText("Destaque");
    await counter.hover();
    await expect(bound).toHaveText(rest);
  };
  await hover("Normal");
  await counter.click();
  await expect(counter).toHaveText("1");
  await hover("Normal");
  await dialog.getByRole("button", { name: /^Pressionar/ }).click();
  await hover("Pressionado");
  await button(dialog, "Reiniciar").click();
  await expect(counter).toHaveText("0");
  await hover("Normal");
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(0);
});
