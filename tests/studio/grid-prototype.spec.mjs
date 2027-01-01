import { test, expect, origin, serveApp, openDesigner, twoFrames } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const panel = (page) => page.getByRole("complementary", { name: "Inspetor de propriedades" });
const layer = (page, name) => page.getByRole("complementary").first().getByText(name, { exact: true }).first();
const review = async (page, view) => {
  const dir = process.env.BRAID_STUDIO_SCREENSHOTS;
  if (dir) await page.screenshot({ path: `${dir}/grid-prototype-${page.viewportSize().width}-${view}.png`, animations: "disabled" });
};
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

test("the state panel tests a branch, switches a mode, explains a cancelled sequence and restores the values", async ({ page }) => {
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const [screen] = doc.pages[0].children;
    const guid = (localID) => ({ sessionID: 1, localID });
    const alias = (localID) => ({ value: { alias: { guid: guid(localID) } } });
    const number = (floatValue) => ({ value: { floatValue } });
    const expr = (expressionFunction, ...expressionArguments) => ({ value: { expressionValue: { expressionFunction, expressionArguments } } });
    doc.variableCollections = [{ id: "1:71", name: "Estado", defaultModeId: "1:81", modes: [{ modeId: "1:81", name: "Claro" }, { modeId: "1:82", name: "Escuro" }] }];
    const variable = (id, name, valueType, value, modeValues = {}) => ({ id, docId: "app", name, valueType, value, modeValues, collectionId: "1:71", collectionName: "Estado" });
    doc.variables.push(variable("1:72", "liberado", "BOOLEAN", false), variable("1:73", "fundo", "COLOR", "#FFFFFF", { "1:81": "#FFFFFF", "1:82": "#112233" }),
      variable("1:74", "estado", "STRING", "Normal"),
      { ...variable("1:75", "color/primary", "COLOR", "#C2410C"), docId: "library", collectionId: "9:1", collectionName: "Tokens" });
    screen.fills = [{ paintType: "SOLID", visible: true, opacity: 1, color: { r: 1, g: 1, b: 1, a: 1 }, boundVariable: "fundo" }];
    const label = screen.children.at(-1);
    const text = (id, name, ...actions) => ({ ...label, id, name, y: 460, boundVariables: {}, text: { ...label.text, characters: name },
      interactions: actions.length ? [{ ...label.interactions[0], id: id + "-link", action: "CONDITIONAL", source: { actions } }] : [] });
    const go = (id, navigationType = "NAVIGATE") => ({ connectionType: "INTERNAL_NODE", navigationType, transitionNodeID: guid(id) });
    const variant = (id, Estado) => ({ ...label, id, name: `Estado=${Estado}`, nodeType: "SYMBOL", text: null, boundVariables: {}, interactions: [],
      variantProperties: { Estado }, children: [{ ...text(id + "0", Estado), y: 0 }] });
    screen.children.push(
      text("1:91", "Continuar", { connectionType: "CONDITIONAL", conditionalActions: [{ condition: alias(72), actions: [go(11, "OVERLAY")] }] }),
      text("1:92", "Dividir", { connectionType: "SET_VARIABLE", targetVariableID: guid(70), targetVariableValue: expr("DIVIDE", number(1), alias(70)) }),
      { ...variant("1:93", "Normal"), name: "Selo", nodeType: "INSTANCE", y: 500,
        instanceRef: { symbolId: "1:51", componentName: "Estado=Normal", overrides: {}, resolution: "local", componentKey: null, sourceDocId: "app" },
        variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Estado", value: alias(74) }] } } } },
    );
    screen.children.at(-2).y = 480;
    screen.height = 560;
    screen.interactions = [{ ...label.interactions[0], id: "1:97", trigger: "ON_KEY_DOWN", keyCodes: [75], action: "OVERLAY", destinationId: "1:11", source: null }];
    doc.pages[0].children.push({ ...screen, id: "1:11", name: "Confirmação", x: 500, width: 200, height: 120, children: [{ ...text("1:95", "Tudo certo"), y: 10 }] },
      { ...screen, id: "1:50", name: "Selo", x: 900, isComponentSet: true, autoLayout: null, children: [variant("1:51", "Normal"), variant("1:52", "Pago")] });
    window.emitWorkspaceUpdate({ documents: [structuredClone(doc)] });
  });
  await layer(page, "Preferências").click();
  await openDesigner(page, "prototype");
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const toggle = button(dialog, "Estado");
  const state = dialog.getByRole("complementary", { name: "Estado da reprodução" });
  const field = (name) => state.getByLabel(name, { exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(state).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(state).toBeFocused();
  const [side, area] = [await state.boundingBox(), await dialog.locator("[data-prototype-stage]").first().boundingBox()];
  expect(side.x).toBeGreaterThanOrEqual(area.x + area.width);
  const variables = state.getByRole("list", { name: "Variáveis de Estado" });
  const restore = button(state, "Restaurar valores");
  const recent = state.getByRole("list", { name: "Ações recentes" }).getByRole("listitem");
  await expect(variables.getByRole("listitem")).toHaveCount(4);
  // The tokens of a library stay closed until someone wants them.
  await expect(field("color/primary")).toHaveCount(0);
  await state.getByText("Tokens (1)").click();
  await expect(field("color/primary")).toHaveValue("#C2410C");
  await expect(restore).toBeDisabled();

  // The branch depends on the variable, and the panel changes it.
  const go = dialog.getByRole("button", { name: /^Continuar/ });
  await go.click();
  await expect(dialog.getByRole("dialog", { name: "Confirmação" })).toHaveCount(0);
  await field("liberado").check();
  await expect(variables).toContainText("Inicial: falso");
  await go.click();
  await expect(dialog.getByRole("dialog", { name: "Confirmação" })).toBeVisible();
  await expect(state.getByRole("list", { name: "Overlays abertos" }).getByRole("listitem")).toHaveText(["Confirmação"]);
  await expect(recent).toHaveText(["Continuar · Condição"]);
  await review(page, "panel");
  await button(dialog, "Voltar").click();
  await expect(state.getByRole("list", { name: "Overlays abertos" })).toHaveCount(0);

  // The counter starts at zero, so the division cancels the sequence until its value changes.
  const counter = dialog.getByRole("button", { name: /^Contador/ });
  const divide = dialog.getByRole("button", { name: /^Dividir/ });
  await divide.click();
  await expect(recent.first()).toHaveText("Dividir · CondiçãoCancelada. Divisão por zero.");
  await divide.click();
  await expect(recent).toHaveCount(2);
  const count = field("count");
  await count.fill("4");
  await count.press("Enter");
  await expect(counter).toHaveText("4");
  await divide.click();
  await expect(counter).toHaveText("0.25");
  await expect(count).toHaveValue("0.25");

  const color = field("fundo");
  await color.fill("azul");
  await expect(color).toHaveAttribute("aria-invalid", "true");
  await count.focus();
  await expect(color).toHaveValue("#FFFFFF");
  await field("Modo de Estado").selectOption({ label: "Escuro" });
  await expect(color).toHaveValue("#112233");
  const background = dialog.locator('[data-playing] [data-fig-layer="1:10"]');
  await expect(background).toHaveCSS("background-color", "rgb(17, 34, 51)");
  // What changed in one mode stays there until it comes back.
  await expect(counter).toHaveText("0");
  await expect(button(state, "Restaurar count")).toHaveCount(0);
  await field("Modo de Estado").selectOption({ label: "Claro" });
  await expect(counter).toHaveText("0.25");
  await button(state, "Restaurar count").click();
  await expect(counter).toHaveText("0");
  await expect(field("liberado")).toBeChecked();
  await field("Modo de Estado").selectOption({ label: "Escuro" });
  await expect(field("liberado")).not.toBeChecked();
  await field("liberado").check();

  const badge = dialog.locator('[data-playing] [data-fig-layer="1:93"]');
  const swapped = state.getByRole("list", { name: "Variantes trocadas" }).getByRole("listitem");
  await field("estado").fill("Pago");
  await field("estado").press("Enter");
  await expect(badge).toHaveText("Pago");
  await expect(swapped).toHaveText(["Selo · Estado=Pago"]);
  await field("estado").fill("Vencido");
  await field("estado").press("Enter");
  await expect(badge).toHaveText("Pago");
  await expect(swapped).toContainText("Nenhuma variante tem a combinação pedida. A instância continua com esta.");
  await review(page, "unmatched");

  // The keys typed in a field are neither shortcuts nor links of the prototype.
  await field("estado").fill("");
  await field("estado").pressSequentially("kr");
  await expect(dialog.getByRole("dialog", { name: "Confirmação" })).toHaveCount(0);
  // Escape gives up what was typed and closes the panel.
  await field("estado").press("Escape");
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(field("estado")).toHaveValue("Vencido");
  await expect(field("liberado")).toBeChecked();
  // The panel comes back with the controls and with the expanded preview, and only a click on its button takes the focus.
  const focusInside = () => page.evaluate(() => !!document.activeElement.closest("aside[aria-label='Estado da reprodução']"));
  expect(await focusInside()).toBe(true);
  await button(dialog, "Ocultar controles").click();
  await expect(state).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(state).toBeVisible();
  expect(await focusInside()).toBe(false);
  await button(dialog, "Fixar prévia").click();
  await button(page.getByRole("dialog", { name: "Prévia do protótipo" }), "Expandir prévia").click();
  await expect(state).toBeVisible();
  expect(await focusInside()).toBe(false);
  await restore.click();
  await expect(field("liberado")).not.toBeChecked();
  await expect(field("Modo de Estado")).toHaveValue("1:81");
  await expect(background).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(badge).toHaveText("Normal");
  await expect(swapped).toHaveCount(0);
  await expect(restore).toBeDisabled();
  // The only change can also go back by itself.
  await field("liberado").check();
  await expect(restore).toBeEnabled();
  await button(state, "Restaurar liberado").click();
  await expect(restore).toBeDisabled();
  await button(dialog, "Reiniciar").click();
  await expect(recent).toHaveCount(0);

  await field("count").press("Escape");
  await expect(state).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => [window.editorRequests.length, window.undoRedoRequests.length])).toEqual([0, 0]);
});

test("one Escape only closes the state panel after a restore, or after a layer that hides itself", async ({ page }) => {
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const [screen] = doc.pages[0].children;
    doc.variables.push({ ...doc.variables[0], id: "1:72", valueType: "BOOLEAN", name: "aviso", value: true });
    const label = screen.children.at(-1);
    screen.children.push({ ...label, id: "1:90", name: "Dispensar", y: 455, text: { ...label.text, characters: "Dispensar" }, boundVariables: { VISIBLE: "aviso" },
      interactions: [{ ...label.interactions[0], id: "1:91", source: { actions: [{ connectionType: "SET_VARIABLE",
        targetVariableID: { sessionID: 1, localID: 72 }, targetVariableValue: { value: { boolValue: false } } }] } }] });
    window.emitWorkspaceUpdate({ documents: [structuredClone(doc)] });
  });
  await layer(page, "Preferências").click();
  await openDesigner(page, "prototype");
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const state = dialog.getByRole("complementary", { name: "Estado da reprodução" });
  const count = state.getByLabel("count", { exact: true });
  const escape = async () => {
    await page.keyboard.press("Escape");
    await expect(state).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(button(dialog, "Estado")).toBeFocused();
  };
  for (const [name, focused] of [["Restaurar count", count], ["Restaurar valores", state]]) {
    await button(dialog, "Estado").click();
    await count.fill("4");
    await count.press("Enter");
    await button(state, name).click();
    await expect(count).toHaveValue("0");
    await expect(button(state, "Restaurar valores")).toBeDisabled();
    await expect(focused).toBeFocused();
    await escape();
  }
  await button(dialog, "Estado").click();
  const notice = dialog.getByRole("button", { name: /^Dispensar/ });
  await notice.click();
  await expect(notice).toHaveCount(0);
  await escape();
});

test("library controls read and write the variables bound to them and keep the others on their own", async ({ page }) => {
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const [screen] = doc.pages[0].children;
    const guid = (localID) => ({ sessionID: 1, localID });
    const [toggle, , name, notes, city, tabs, volume] = screen.children;
    const label = screen.children.at(-1);
    const variable = (id, name, valueType, value) => ({ id, docId: "app", name, valueType, value, modeValues: {}, collectionId: "1:71", collectionName: "Estado" });
    doc.variables.push(variable("1:72", "avisos", "BOOLEAN", true), variable("1:73", "nome", "STRING", ""), variable("1:74", "notas", "STRING", "Oi"),
      variable("1:75", "cidade", "STRING", ""), variable("1:76", "aba", "STRING", "Análises"), variable("1:77", "volume", "FLOAT", 20));
    const bind = (node, field, name, id) => Object.assign(node, { boundVariables: { [field]: name }, variableBindings: { [field]: id } });
    const text = (id, name, characters) => ({ ...label, id, name, x: 0, y: 0, boundVariables: {}, interactions: [], text: { ...label.text, characters } });
    toggle.liveControl = true;
    toggle.variableBindings = { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "checked", value: { value: { alias: { guid: guid(72) } } } }] } } };
    name.children = [bind(text("1:60", "placeholder", ""), "TEXT_DATA", "nome", "1:73")];
    bind(notes, "characters", "notas", "1:74");
    city.children = [text("1:61", "placeholder", "Cidade | Recife | Curitiba")];
    bind(city, "value", "cidade", "1:75");
    bind(tabs, "value", "aba", "1:76");
    bind(volume, "value", "volume", "1:77");
    // The typed name decides the branch, and the next screen shows it.
    screen.children.push({ ...text("1:62", "Avançar", "Avançar"), y: 460, interactions: [{ ...label.interactions[0], id: "1:63", action: "CONDITIONAL",
      source: { actions: [{ connectionType: "CONDITIONAL", conditionalActions: [{
        condition: { value: { expressionValue: { expressionFunction: "NOT_EQUAL", expressionArguments: [{ value: { alias: { guid: guid(73) } } }, { value: { textValue: "" } }] } } },
        actions: [{ connectionType: "INTERNAL_NODE", navigationType: "NAVIGATE", transitionNodeID: guid(11) }] }] }] } }] });
    screen.height = 500;
    doc.pages[0].children.push({ ...screen, id: "1:11", name: "Resumo", x: 500, height: 300, children: [
      bind({ ...text("1:64", "Nome escolhido", ""), y: 10 }, "TEXT_DATA", "nome", "1:73"),
      { ...bind({ ...volume }, "value", "volume", "1:77"), id: "1:65", name: "Volume final", y: 60 }] });
    window.emitWorkspaceUpdate({ documents: [structuredClone(doc)] });
  });
  await layer(page, "Preferências").click();
  await openDesigner(page, "prototype");
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const screen = dialog.locator("[data-playing]");
  const toggle = screen.getByRole("switch", { name: "Avisos" });
  const name = screen.getByRole("textbox", { name: "Nome" });
  const notes = screen.getByRole("textbox", { name: "Notas" });
  const city = screen.getByRole("combobox", { name: "Cidade" });
  const tab = (label) => screen.getByRole("tab", { name: label });
  const slider = screen.getByRole("slider", { name: "Volume" });
  // They open with the values of the variables, without any action.
  await expect(toggle).toBeChecked();
  await expect(name).toHaveValue("");
  await expect(notes).toHaveValue("Oi");
  await expect(city).toHaveValue("");
  await expect(tab("Análises")).toHaveAttribute("aria-selected", "true");
  await expect(slider).toHaveValue("20");

  await button(dialog, "Estado").click();
  const state = dialog.getByRole("complementary", { name: "Estado da reprodução" });
  const field = (name) => state.getByLabel(name, { exact: true });
  await toggle.press("Space");
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeFocused();
  await expect(field("avisos")).not.toBeChecked();
  const forward = screen.getByRole("button", { name: /^Avançar/ });
  await forward.click();
  await expect(dialog.getByRole("heading", { name: "Preferências" })).toBeVisible();
  await name.pressSequentially("Ana Maria");
  await expect(name).toHaveValue("Ana Maria");
  await expect(name).toBeFocused();
  await expect(field("nome")).toHaveValue("Ana Maria");
  await notes.fill("Tchau");
  await expect(field("notas")).toHaveValue("Tchau");
  await city.selectOption("Curitiba");
  await expect(field("cidade")).toHaveValue("Curitiba");
  await tab("Análises").press("ArrowRight");
  await expect(tab("Relatórios")).toBeFocused();
  await expect(field("aba")).toHaveValue("Relatórios");
  await slider.press("ArrowRight");
  await expect(field("volume")).toHaveValue("21");

  // The other way around: what changes the variable changes the control.
  await field("cidade").fill("Olinda");
  await field("cidade").press("Enter");
  await expect(city).toHaveValue("Olinda");
  await field("avisos").check();
  await expect(toggle).toBeChecked();
  // Without a variable, the value belongs to the control.
  await screen.getByRole("checkbox", { name: "Termos" }).uncheck();
  await review(page, "controls");

  await forward.click();
  await expect(dialog.getByRole("heading", { name: "Resumo" })).toBeVisible();
  await expect(dialog.locator('[data-playing] [data-fig-layer="1:64"]')).toHaveText("Ana Maria");
  await expect(screen.getByRole("slider", { name: "Volume final" })).toHaveValue("21");
  await button(dialog, "Voltar").click();
  await button(state, "Restaurar valores").click();
  await expect(name).toHaveValue("");
  await expect(notes).toHaveValue("Oi");
  await expect(screen.getByRole("checkbox", { name: "Termos" })).not.toBeChecked();
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(0);
});

test("typing in a bound field and dragging a bound slider keep the recalculated layout on screen", async ({ page }) => {
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const [screen] = doc.pages[0].children;
    const variable = (id, name, valueType, value) => ({ id, docId: "app", name, valueType, value, modeValues: {}, collectionId: "1:71", collectionName: "Estado" });
    doc.variables.push(variable("1:73", "nome", "STRING", ""), variable("1:77", "volume", "FLOAT", 20));
    const bind = (name, field, id) => Object.assign(screen.children.find((item) => item.name === name),
      { boundVariables: { value: field }, variableBindings: { value: id } });
    bind("Nome", "nome", "1:73");
    bind("Volume", "volume", "1:77");
    // The backend takes its time, and moves the counter down by 20.
    window.answers = [];
    window.layoutOf = (layers, move) => layers.map(({ x, y, width, height }, i) => [x, i === layers.length - 1 ? y + move : y, width, height]);
    window.mockPresentationLayout = (layers) => new Promise((resolve) => setTimeout(() => resolve(window.layoutOf(layers, 20)), 60));
    window.emitWorkspaceUpdate({ documents: [structuredClone(doc)] });
  });
  await layer(page, "Preferências").click();
  await openDesigner(page, "prototype");
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Escala").selectOption("actual");
  const name = dialog.getByRole("textbox", { name: "Nome" });
  const slider = dialog.getByRole("slider", { name: "Volume" });
  const counter = dialog.locator('[data-playing] [data-fig-layer="1:88"]');
  const top = async () => (await counter.boundingBox()).y;
  const saved = await top();
  await name.press("A");
  await expect.poll(top).toBe(saved + 20);

  // Every frame counts, because the jump lasted only until the next answer.
  await page.evaluate(() => {
    window.tops = new Set();
    const look = () => {
      window.tops.add(document.querySelector('[data-playing] [data-fig-layer="1:88"]').getBoundingClientRect().top);
      window.looking = requestAnimationFrame(look);
    };
    look();
  });
  await name.pressSequentially("na Maria", { delay: 30 });
  const track = await slider.boundingBox();
  await page.mouse.move(track.x + track.width * 0.2, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.9, track.y + track.height / 2, { steps: 15 });
  await page.mouse.up();
  expect(Number(await slider.inputValue())).toBeGreaterThan(80);
  await expect(name).toHaveValue("Ana Maria");
  expect(await page.evaluate(() => [...window.tops])).toEqual([saved + 20]);

  // The answers can come out of order, and the last change decides.
  await page.evaluate(() => {
    cancelAnimationFrame(window.looking);
    window.mockPresentationLayout = (layers) => new Promise((resolve) => window.answers.push((move) => resolve(window.layoutOf(layers, move))));
  });
  const waiting = () => page.evaluate(() => window.answers.length);
  await name.press("End");
  await name.press("1");
  await expect.poll(waiting).toBe(1);
  await name.press("2");
  await expect.poll(waiting).toBe(2);
  await page.evaluate(() => window.answers[1](40));
  await expect.poll(top).toBe(saved + 40);
  await page.evaluate(() => window.answers[0](90));
  await twoFrames(page);
  expect(await top()).toBe(saved + 40);
  // While a long drag goes on, the answer to an earlier point is still better than none.
  await name.press("3");
  await expect.poll(waiting).toBe(3);
  await name.press("4");
  await expect.poll(waiting).toBe(4);
  await page.evaluate(() => window.answers[2](60));
  await expect.poll(top).toBe(saved + 60);
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(0);
});

const guid = (localID) => ({ sessionID: 1, localID });
const lastLink = (page) => page.evaluate(() => window.editorRequests.at(-1).ops[0].patch.interactions[0]);
const choose = (scope, name, label) => scope.getByRole("combobox", { name, exact: true }).selectOption({ label });
const type = async (scope, name, value) => {
  await scope.getByRole(/^\d/.test(value) ? "spinbutton" : "textbox", { name, exact: true }).fill(value);
  await scope.getByRole(/^\d/.test(value) ? "spinbutton" : "textbox", { name, exact: true }).press("Enter");
};

/** Another screen, and variables of every type in a collection with two modes. */
async function openWithVariables(page, change = () => {}) {
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const [screen] = doc.pages[0].children;
    doc.pages[0].children.push({ ...screen, id: "1:300", name: "Fim", x: 500, children: [] });
    doc.variableCollections = [{ id: "1:71", name: "Estado", defaultModeId: "1:72", modes: [{ modeId: "1:72", name: "Claro" }, { modeId: "1:73", name: "Escuro" }] }];
    const [count] = doc.variables;
    doc.variables.push({ ...count, id: "1:74", name: "aberto", valueType: "BOOLEAN", value: false }, { ...count, id: "1:75", name: "nome", valueType: "STRING", value: "Ana" },
      { ...count, id: "1:76", name: "cor", valueType: "COLOR", value: "#336699" }, { ...count, id: "theme", name: "sem ID", valueType: "FLOAT", value: 0 });
  });
  await page.evaluate(change);
  await openDesigner(page, "prototype");
  await layer(page, "Avisos").click();
  await panel(page).getByLabel("Controle interativo").check(); // brings the changed document
  await layer(page, "Contador").click();
  return panel(page).getByRole("group", { name: "Ligação 1" });
}

test("builds a sequence with variables, a mode and a condition, and plays it", async ({ page }) => {
  const link = await openWithVariables(page);
  // The imported action uses the older fields, and it is the same as one of the form.
  const variable = link.getByRole("combobox", { name: "Variável", exact: true });
  await expect(variable.locator("option")).toHaveText(["count", "aberto", "nome", "cor"]);
  await expect(link.getByRole("combobox", { name: "Operação" })).toHaveValue("ADDITION");
  await type(link, "Valor fixo", "2");
  const plus = (value) => ({ connectionType: "SET_VARIABLE", targetVariableID: guid(70), targetVariableValue: { expressionValue: {
    expressionFunction: "ADDITION", expressionArguments: [
      { dataType: "ALIAS", resolvedDataType: "FLOAT", value: { alias: { guid: guid(70) } } },
      { dataType: "FLOAT", resolvedDataType: "FLOAT", value: { floatValue: value } }] } } });
  expect(await lastLink(page)).toMatchObject({ id: "1:89", action: "SET_VARIABLE", source: { actions: [plus(2)] } });

  await button(link, "Adicionar ação").click();
  const second = link.getByRole("group", { name: "Ação 2", exact: true });
  await choose(second, "Ação", "Condição");
  const when = second.getByRole("group", { name: "Se", exact: true });
  await choose(when, "Comparador", "é maior ou igual a");
  await type(when, "Valor fixo", "3");
  await button(when, "Adicionar comparação").click();
  const other = when.getByRole("group", { name: "Comparação 2" });
  await choose(other, "Variável", "aberto");
  await choose(other, "Valor fixo", "Verdadeiro");
  await choose(when, "Juntar comparações com", "Ou (pelo menos uma verdadeira)");
  const then = second.getByRole("group", { name: "Então" });
  await button(then, "Adicionar ação").click();
  await expect(then.getByLabel("Destino")).toHaveValue("1:300");
  const otherwise = second.getByRole("group", { name: "Senão" });
  await button(otherwise, "Adicionar ação").click();
  await choose(otherwise, "Ação", "Trocar modo");
  await expect(otherwise.getByRole("combobox", { name: "Modo", exact: true })).toHaveValue("1:73");
  await button(otherwise, "Adicionar ação").click();
  const text = otherwise.getByRole("group", { name: "Ação 2" });
  await choose(text, "Ação", "Definir variável");
  await choose(text, "Variável", "nome");
  await choose(text, "Operação", "Juntar ao fim");
  await type(text, "Valor fixo", " Maria");
  await review(page, "actions");

  const alias = (localID, resolvedDataType) => ({ value: { alias: { guid: guid(localID) } }, dataType: "ALIAS", resolvedDataType });
  const call = (expressionFunction, resolvedDataType, ...expressionArguments) =>
    ({ value: { expressionValue: { expressionFunction, expressionArguments } }, dataType: "EXPRESSION", resolvedDataType });
  const saved = await lastLink(page);
  expect(saved.action).toBe("MULTIPLE");
  expect(saved.source.actions).toEqual([plus(2), { connectionType: "CONDITIONAL", conditionalActions: [
    { condition: call("OR", "BOOLEAN",
      call("GREATER_THAN_OR_EQUAL", "BOOLEAN", alias(70, "FLOAT"), { value: { floatValue: 3 }, dataType: "FLOAT", resolvedDataType: "FLOAT" }),
      call("EQUALS", "BOOLEAN", alias(74, "BOOLEAN"), { value: { boolValue: true }, dataType: "BOOLEAN", resolvedDataType: "BOOLEAN" })),
    actions: [{ connectionType: "INTERNAL_NODE", navigationType: "NAVIGATE", transitionNodeID: guid(300) }] },
    { actions: [{ connectionType: "SET_VARIABLE_MODE", targetVariableSetID: { guid: guid(71) }, targetVariableModeID: guid(73) },
      { connectionType: "SET_VARIABLE", targetVariable: { id: { guid: guid(75) } }, targetVariableData: call("ADDITION", "STRING", alias(75, "STRING"),
        { value: { textValue: " Maria" }, dataType: "STRING", resolvedDataType: "STRING" }) }] },
  ] }]);

  // The focus goes with the action, so the keyboard can keep moving it.
  await second.getByRole("button", { name: "Mover para cima" }).first().press("Enter");
  expect((await lastLink(page)).source.actions).toEqual([saved.source.actions[1], plus(2)]);
  await expect(link.getByRole("group", { name: "Ação 1", exact: true }).first().getByRole("button", { name: "Mover para baixo" }).first()).toBeFocused();
  await page.keyboard.press("Enter");
  expect((await lastLink(page)).source.actions).toEqual(saved.source.actions);

  const edits = await page.evaluate(() => window.editorRequests.length);
  await button(page, "Reproduzir").click();
  const counter = player(page).getByRole("button", { name: /Contador/ });
  // The first sum is in the mode of the start, and the sequence then changes to one that has not counted yet.
  await counter.press("Enter");
  await expect(counter).toHaveText("0");
  await counter.press("Enter");
  await expect(counter).toHaveText("2");
  await counter.press("Enter");
  await expect(player(page).getByRole("heading", { name: "Fim" })).toBeVisible();
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(edits);
});

test("keeps what the form cannot show, and says why nothing else fits at a limit", async ({ page }) => {
  const link = await openWithVariables(page, () => {
    const guid = (localID) => ({ sessionID: 1, localID });
    const alias = (localID) => ({ value: { alias: { guid: guid(localID) } } });
    const call = (expressionFunction, ...expressionArguments) => ({ value: { expressionValue: { expressionFunction, expressionArguments } }, kept: 1 });
    const [screen] = window.prototypeDocument.pages[0].children;
    const counter = screen.children.at(-1);
    const back = { connectionType: "BACK" };
    const deepest = Array(16).fill().reduce((inner) => ({ connectionType: "CONDITIONAL", conditionalActions: [{ actions: [inner] }] }), back);
    counter.interactions = [{ ...counter.interactions[0], action: "MULTIPLE", source: { custom: 1, actions: [
      { connectionType: "SET_VARIABLE", targetVariable: { id: { guid: guid(70) } }, targetVariableData: call("TERNARY", alias(74), alias(70), { value: { floatValue: 1.5 } }) },
      { connectionType: "CONDITIONAL", conditionalActions: [{ condition: call("NOT", alias(74)), actions: [back] }, { actions: [] }] },
      { connectionType: "UPDATE_MEDIA_RUNTIME", mediaAction: "PLAY" },
      { connectionType: "SET_VARIABLE", targetVariable: { id: { guid: guid(76) } }, targetVariableData: { value: { colorValue: { r: 0, g: 0, b: 0, a: 0.5 } } } },
      deepest, ...Array(122).fill(back),
    ] } }];
  });
  const before = await page.evaluate(() => window.prototypeDocument.pages[0].children[0].children.at(-1).interactions[0].source);
  const action = (n) => link.locator(":scope > ol > li").nth(n - 1);
  await expect(action(1)).toContainText("count = se(aberto; count; 1,5)Criada no Figma. Fica preservada no arquivo.");
  await expect(action(1).getByRole("combobox")).toHaveCount(1);
  await expect(action(2).getByRole("group", { name: "Se", exact: true })).toContainText("não(aberto)Criada no Figma.");
  await expect(action(3)).toContainText("Outra ação");
  await expect(action(5).getByRole("combobox", { name: "Ação", exact: true }).last().locator("option", { hasText: "Condição" }))
    .toHaveText("Condição (limite de 16 condições)");
  await expect(link.locator(":scope > button")).toBeEnabled();
  await link.locator(":scope > button").click();
  await expect(link.locator(":scope > button")).toBeDisabled();
  await expect(link).toContainText("Cada lista aceita até 128 ações.");

  // One gesture in the color picker is a single step to undo, and the opacity stays.
  await action(4).getByLabel("Valor fixo", { exact: true }).fill("#ff0000");
  const request = await page.evaluate(() => window.editorRequests.at(-1));
  expect(request.coalesceKey).toBe("link:1:88");
  await button(action(2).getByRole("group", { name: "Então" }), "Remover ação").click();
  await button(action(3), "Mover para cima").click();
  const { source } = await lastLink(page);
  expect(source.custom).toBe(1);
  expect(source.actions.slice(0, 5)).toEqual([before.actions[0], before.actions[2],
    { ...before.actions[1], conditionalActions: [{ ...before.actions[1].conditionalActions[0], actions: [] }, { actions: [] }] },
    { ...before.actions[3], targetVariableData: { value: { colorValue: { r: 1, g: 0, b: 0, a: 0.5 } }, dataType: "COLOR", resolvedDataType: "COLOR" } },
    before.actions[4]]);
});

test("link edits made before the previous answer add up, and a refused one goes back", async ({ page }) => {
  const link = await openWithVariables(page, () => {
    const [button] = window.prototypeDocument.pages[0].children[0].children.slice(-1);
    button.interactions.push({ id: "1:90", trigger: "MOUSE_ENTER", action: "NAVIGATE", destinationId: "1:300", transition: "DISSOLVE", durationMs: 300,
      easing: "LINEAR", inherited: false, source: { id: { sessionID: 1, localID: 90 }, event: { interactionType: "MOUSE_ENTER" }, actions: [
        { connectionType: "INTERNAL_NODE", navigationType: "NAVIGATE", transitionNodeID: { sessionID: 1, localID: 300 }, transitionType: "DISSOLVE",
          transitionDuration: 0.3, easingType: "LINEAR" }] } });
  });
  const second = panel(page).getByRole("group", { name: "Ligação 2" });
  const actions = async (index) => (await page.evaluate(() => window.editorRequests.at(-1).ops[0].patch.interactions))[index].source.actions;
  const value = (scope) => scope.getByRole("spinbutton", { name: "Valor fixo", exact: true });

  // The click commits the text and adds an action, before any answer.
  await holdAnswers(page);
  await value(link).fill("7");
  await button(link, "Adicionar ação").click();
  await second.getByLabel("Duração (ms)").fill("450");
  await button(second, "Adicionar ação").click();
  await link.getByRole("group", { name: "Ação 2", exact: true }).getByRole("button", { name: "Mover para cima" }).click();
  expect(await waiting(page)).toBe(5);
  const amount = (action) => action.targetVariableValue.expressionValue.expressionArguments[1].value.floatValue;
  const [moved, changed] = await actions(0);
  expect([moved.navigationType, amount(changed)]).toEqual(["NAVIGATE", 7]);
  expect(await actions(1)).toMatchObject([{ transitionDuration: 0.45, transitionNodeID: guid(300) }, { navigationType: "NAVIGATE" }]);
  const shown = async () => {
    await expect(value(link.getByRole("group", { name: "Ação 2", exact: true }))).toHaveValue("7");
    await expect(second.getByLabel("Duração (ms)").first()).toHaveValue("450");
    await expect(second.getByRole("group", { name: /^Ação \d$/ })).toHaveCount(2);
  };
  await shown();
  // Each answer renames the layer in its own document, which the panel follows.
  while (await waiting(page)) {
    await page.evaluate(() => { window.heldEdits.shift()(); });
    await shown();
  }

  await page.evaluate(() => { window.refuseEdit = () => true; });
  await value(link).fill("9");
  await value(link).press("Enter");
  await expect(value(link)).toHaveValue("9");
  await refuse(page);
  await expect(page.getByText("Edição recusada")).toBeVisible();
  await expect(value(link)).toHaveValue("7");
});

test("removing an action keeps the focus in its list", async ({ page }) => {
  const link = await openWithVariables(page);
  const add = button(link, "Adicionar ação").last();
  await add.click();
  await add.click();
  const remove = (n) => button(link.getByRole("group", { name: `Ação ${n}`, exact: true }), "Remover ação");
  await remove(3).press("Enter");
  await expect(remove(2)).toBeFocused();
  // An action alone has no buttons of its own.
  await page.keyboard.press("Enter");
  await expect(remove(1)).toHaveCount(0);
  await expect(add).toBeFocused();

  await choose(link, "Ação", "Condição");
  const then = link.getByRole("group", { name: "Então" });
  await button(then, "Adicionar ação").click();
  await button(then, "Remover ação").press("Enter");
  await expect(button(then, "Adicionar ação")).toBeFocused();
});

test("says that a file with only colors has nothing to compare", async ({ page }) => {
  const link = await openWithVariables(page, () => {
    const doc = window.prototypeDocument;
    doc.variables = doc.variables.filter((variable) => variable.valueType === "COLOR");
  });
  const option = link.getByRole("combobox", { name: "Ação", exact: true }).locator("option", { hasText: "Condição" });
  await expect(option).toHaveText("Condição (nenhuma variável do arquivo pode ser comparada)");
  await expect(option).toHaveAttribute("disabled", "");
});
