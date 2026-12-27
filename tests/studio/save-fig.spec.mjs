import { test, expect, origin, serveApp } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const PATH = "/projects/Loja/Biblioteca.ds.fig";
const button = (container, name) => container.getByRole("button", { name, exact: true });
// In a narrow window the button only has its icon.
const save = (page) => page.getByTitle(/^Salvar arquivo \.fig/);
const question = (page) => page.getByRole("dialog", { name: "Biblioteca.ds.fig mudou no disco" });
const saved = (page) => page.evaluate(() => window.savedFiles ?? []);

// Runs in the page. A library with edits that nobody saved.
function installLibrary(path) {
  const frame = {
    docId: "ds", id: "1:1", nodeType: "FRAME", name: "Botões", width: 400, height: 300, x: 0, y: 0, rotation: 0,
    opacity: 1, visible: true, fills: [], strokes: [], effects: [], children: [], boundVariables: {}, variantProperties: {},
  };
  window.projectDocuments = {
    documents: [{
      id: "ds", name: "Biblioteca.ds.fig", filePath: path, role: "design_system", images: {}, components: {},
      variableCollections: [], variables: [], nodeCount: 2,
      pages: [{ ...frame, id: "1:0", nodeType: "CANVAS", name: "Componentes", children: [frame] }],
    }],
    history: { ds: { dirty: true } },
  };
}

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.addInitScript(installLibrary, PATH);
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

const changeOnDisk = (page) => page.evaluate((path) => { window.diskFiles = { changed: [path] }; }, PATH);

test("Salvar .fig does not ask about a file that nobody else changed", async ({ page }) => {
  await save(page).click();
  await expect(page.getByText(`Salvo em ${PATH}`)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await saved(page)).toEqual([{ docId: "ds", path: PATH }]);
});

test("Cancelar and Escape leave the newer file as it is", async ({ page }) => {
  await changeOnDisk(page);
  for (const leave of [(dialog) => button(dialog, "Cancelar").click(), () => page.keyboard.press("Escape")]) {
    await save(page).click();
    const dialog = question(page);
    await expect(dialog).toContainText("Salvar agora substitui a versão mais nova");
    expect(await saved(page)).toEqual([]);
    await leave(dialog);
    await expect(dialog).toHaveCount(0);
    await expect(save(page)).toBeFocused();
  }
  expect(await saved(page)).toEqual([]);
  // The changes are still there to save.
  await page.evaluate(() => window.requestClose());
  expect(await page.evaluate(() => window.confirmRequests[0].message)).toContain("Biblioteca.ds.fig");
});

test("Substituir writes over the newer file, once", async ({ page }) => {
  await changeOnDisk(page);
  await save(page).click();
  await button(question(page), "Substituir").click();
  await expect(page.getByText(`Salvo em ${PATH}`)).toBeVisible();
  expect(await saved(page)).toEqual([{ docId: "ds", path: PATH }]);
  await save(page).click();
  await expect.poll(async () => (await saved(page)).length).toBe(2);
  await expect(question(page)).toHaveCount(0);

  // The next change asks again.
  await changeOnDisk(page);
  await save(page).click();
  await expect(question(page)).toBeVisible();
  expect((await saved(page)).length).toBe(2);
});

test("Salvar como… keeps both versions", async ({ page }) => {
  await changeOnDisk(page);
  // Leaving the system dialog without a name, or choosing the same file, writes nothing.
  await page.evaluate(() => { window.savePath = null; });
  await save(page).click();
  await button(question(page), "Salvar como…").click();
  await expect(question(page)).toHaveCount(0);
  await page.evaluate((path) => { window.savePath = path; }, PATH);
  await save(page).click();
  await button(question(page), "Salvar como…").click();
  await expect(question(page)).toBeVisible();
  expect(await saved(page)).toEqual([]);

  const copy = "/projects/Loja/Minha.ds.fig";
  await page.evaluate((path) => { window.savePath = path; }, copy);
  await button(question(page), "Salvar como…").click();
  await expect(page.getByText(`Salvo em ${copy}`)).toBeVisible();
  expect(await saved(page)).toEqual([{ docId: "ds", path: copy }]);
});
