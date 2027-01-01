import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect, origin, readPixels, serveApp, openDesigner } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

const HOSTILE = "</script><img src=x onerror=window.hacked=1>";
const button = (container, name) => container.getByRole("button", { name, exact: true });
/** Colors at points in the pixels of the design, whose left top corner is the one of `box`. */
async function pixels(page, file, box, points) {
  const { x, y } = await box.boundingBox();
  const { width, height } = file.viewportSize();
  return readPixels(page, (await file.screenshot()).toString("base64"), points.map(([left, top]) => [(x + left) / width, (y + top) / height]));
}
const exportDialog = (page) => page.getByRole("dialog", { name: "Exportar em HTML" });

// Runs in the page. A login that opens a dashboard with a confirmation, and a screen that only a timer reaches.
function installPrototype(hostile) {
  const solid = (r, g, b, a = 1) => [{ paintType: "SOLID", color: { r, g, b, a }, opacity: 1, visible: true }];
  const base = {
    docId: "flow", nodeType: "FRAME", x: 0, y: 0, rotation: 0, opacity: 1, visible: true, cornerRadius: 0, cornerRadii: null, fills: [],
    strokes: [], strokeWeight: 0, effects: [], children: [], boundVariables: {}, variantProperties: {}, autoLayout: null, text: null,
  };
  const link = (action, destinationId = null, fields = {}) => ({
    id: `${action}-${destinationId}`, trigger: "ON_CLICK", action, destinationId, transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC", ...fields,
  });
  const box = (id, name, y, interactions, fields) => ({ ...base, id, name, x: 40, y, width: 300, height: 50, fills: solid(0.1, 0.3, 0.9), interactions, ...fields });
  const text = (id, characters, y) => ({ ...base, id, name: "Texto", nodeType: "TEXT", x: 40, y, width: 300, height: 20, fills: solid(0, 0, 0),
    text: { characters, fontFamily: "Inter", fontStyle: "Regular", fontWeight: 400, fontSize: 16, lineHeight: 20, letterSpacing: 0, textAlign: "LEFT" } });
  const canvas = Object.assign(document.createElement("canvas"), { width: 8, height: 8 });
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0f0";
  ctx.fillRect(0, 0, 8, 8);
  const photo = (id, fields) => ({ ...base, id, name: "Foto", width: 100, height: 100, fills: [{ paintType: "IMAGE", imageHash: "green", imageScaleMode: "FILL", opacity: 1, visible: true }], ...fields });
  const gradient = (id, r, g, b) => ({ ...base, id, name: "Faixa", nodeType: "RECTANGLE", x: 200, y: 400, width: 100, height: 100, fills: [{ paintType: "GRADIENT_LINEAR", opacity: 1, visible: true,
    gradientStops: [0, 1].map((position) => ({ position, color: { r, g, b, a: 1 } })) }] });
  const screen = (id, name, children, fields) => ({ ...base, id, name, width: 390, height: 700, fills: solid(1, 1, 1), clipsContent: true, children, ...fields });
  const overlay = { width: 200, height: 150, overlayPositionType: "BOTTOM_RIGHT", overlayBackgroundInteraction: "CLOSE_ON_CLICK_OUTSIDE",
    overlayBackgroundAppearance: { backgroundType: "SOLID_COLOR", backgroundColor: { r: 0, g: 0, b: 0, a: 0.5 } } };
  const small = { x: 10, width: 180, height: 30 };
  const screens = [
    screen("login", "Login", [box("enter", "Entrar", 100, [link("NAVIGATE", "home")]), text("title", hostile, 40), photo("photo", { x: 40, y: 400 }), gradient("red", 1, 0, 0),
      box("resume", "Retomar", 550, [link("BACK")]), box("wait", "Espera", 200, [link("NAVIGATE", "late", { trigger: "AFTER_TIMEOUT" })])], { flowStart: { name: "Acesso", description: "", position: "!" } }),
    screen("home", hostile, [box("confirm", "Excluir", 1900, [link("OVERLAY", "ask")]), box("back", "Sair", 100, [link("BACK")]),
      box("site", "Site", 200, [link("URL", null, { source: { actions: [{ connectionURL: "https://example.com/" }] } })]), gradient("blue", 0, 0, 1),
      { ...base, id: "mask", name: "Máscara", isMask: true, x: 40, y: 400, width: 50, height: 100, fills: solid(0, 0, 0) }, photo("cut", { x: 40, y: 400 })], { height: 2000 }),
    screen("ask", "Confirmar", [box("swap", "Continuar", 10, [link("SWAP", "done")], small), box("more", "Detalhes", 50, [link("OVERLAY", "help")], small), box("no", "Cancelar", 100, [link("CLOSE")], small)], overlay),
    screen("done", "Excluído", [box("close", "Fechar", 10, [link("CLOSE")], small)], { ...overlay, height: 100, overlayPositionType: "TOP_LEFT", overlayBackgroundInteraction: "NONE", overlayBackgroundAppearance: undefined }),
    screen("help", "Ajuda", [box("restart", "Recomeçar", 10, [link("NAVIGATE", "login")], small)], { ...overlay, overlayPositionType: "CENTER", overlayBackgroundInteraction: "NONE" }),
    screen("late", "Depois", []),
  ].map((item, index) => ({ ...item, x: index * 500 }));
  window.prototypeDocument = {
    id: "flow", name: "Banco.fig", role: "screen", filePath: null, images: { green: canvas.toDataURL() }, components: [], variables: [], variableCollections: [],
    nodeCount: 24, pages: [{ ...base, id: "page", nodeType: "CANVAS", name: "Telas", width: 0, height: 0, children: screens,
      presentation: { background: { r: 0.2, g: 0.4, b: 0.6, a: 1 } } }],
  };
}

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.addInitScript(installPrototype, HOSTILE);
});

test.afterEach(async ({ page }) => {
  if (!page.url().startsWith(origin)) return;
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

async function review(page, view) {
  const dir = process.env.BRAID_STUDIO_SCREENSHOTS;
  if (dir) await page.screenshot({ path: join(dir, `html-export-${page.viewportSize().width}-${view}.png`) });
}

async function openExport(page) {
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
  await button(page, "Criar tela em branco").click();
  await openDesigner(page, "prototype");
  await button(page, "Exportar em HTML").click();
  return exportDialog(page);
}

/** Saves the file, then opens it from the disk in a page of its own that cannot use the network. */
async function openFile(page, check) {
  await button(exportDialog(page), "Exportar").click();
  await expect(exportDialog(page).getByRole("status")).toContainText("Arquivo salvo em");
  const [asset] = await page.evaluate(() => window.exportedAssets);
  expect(asset).toMatchObject({ path: "/projects/Loja/saida", format: "html" });
  const folder = await mkdtemp(join(tmpdir(), "braid-html-"));
  const context = await page.context().browser().newContext({ viewport: page.viewportSize(), offline: true });
  try {
    const address = join(folder, "prototipo.html");
    await writeFile(address, asset.payload);
    const file = await context.newPage();
    const problems = [];
    file.on("console", (message) => problems.push(message.text()));
    file.on("pageerror", (error) => problems.push(String(error)));
    file.on("request", (request) => { if (!/^(file|data):/.test(request.url())) problems.push(request.url()); });
    await file.goto(pathToFileURL(address).href);
    await check(file, asset.payload);
    expect(await file.evaluate(() => window.hacked)).toBeUndefined();
    expect(problems).toEqual([]);
  } finally {
    await context.close();
    await rm(folder, { recursive: true });
  }
}

test("the file of a flow plays its clicks from the disk without the network", async ({ page }) => {
  const dialog = await openExport(page);
  await expect(dialog.getByLabel("Conteúdo")).toHaveValue("login");
  await expect(dialog).toContainText("5 telas");
  const warnings = dialog.getByRole("list", { name: "O que não funciona no arquivo" });
  await expect(warnings).toContainText("Nenhum clique do arquivo leva a estas telas, que ficam de fora: Depois.");
  await expect(warnings).toContainText("Login · Espera · Ligação 1. Só os cliques funcionam no arquivo.");
  await expect(warnings).toContainText("Site · Ligação 1. A ação “Abrir link” não funciona no arquivo.");

  await review(page, "dialog");
  await openFile(page, async (file, html) => {
    expect(html).not.toContain("example.com");
    // The picture is on two screens and in the file only once.
    expect(html.match(/data:image\/png/g)).toHaveLength(1);
    const screen = (name) => file.getByRole("region", { name, exact: true });
    await expect(file).toHaveTitle("Acesso");
    await expect(file.locator("body")).toHaveCSS("background-color", "rgb(51, 102, 153)");
    await expect(screen("Login").getByText(HOSTILE)).toBeVisible();
    expect(await pixels(page, file, screen("Login"), [[90, 450], [250, 450]])).toEqual(["0,255,0", "255,0,0"]);

    await button(file, `Entrar. Ir para ${HOSTILE}`).click();
    await expect(screen(HOSTILE)).toBeFocused();
    await expect(screen("Login")).toBeHidden();
    // Half of the picture is behind the mask, and the gradient is the one of this screen.
    expect(await pixels(page, file, screen(HOSTILE), [[60, 450], [120, 450], [250, 450]])).toEqual(["0,255,0", "255,255,255", "0,0,255"]);
    await expect(file.getByRole("button", { name: /^Site\./ })).toBeDisabled();
    await expect(file.getByRole("link")).toHaveCount(0);

    // The overlay sits on the visible part of the long screen.
    const opener = button(file, "Excluir. Abrir overlay Confirmar");
    await opener.click();
    const overlay = (name) => file.getByRole("dialog", { name, exact: true });
    const corner = async (name) => {
      const [box, layer] = await Promise.all([overlay(name).boundingBox(), file.locator(".layer").last().boundingBox()]);
      return [box.x - layer.x, box.y - layer.y, layer.width, layer.height].map(Math.round);
    };
    const { height } = page.viewportSize();
    expect(await corner("Confirmar")).toEqual([190, height - 150, 390, height]);
    await review(file, "file");
    await expect(file.locator(".layer")).toHaveCSS("background-color", "rgba(0, 0, 0, 0.5)");
    await opener.evaluate((element) => element.focus());
    await expect(opener).not.toBeFocused();
    await file.keyboard.press("Escape");
    await expect(overlay("Confirmar")).toBeHidden();
    await expect(opener).toBeFocused();

    await file.keyboard.press("Enter");
    await file.keyboard.press("Tab");
    await expect(button(file, "Continuar. Trocar overlay Excluído")).toBeFocused();
    await file.keyboard.press("Enter");
    await expect(overlay("Confirmar")).toBeHidden();
    // As in Figma, the place, the background and the outside click are the ones of the overlay that was there first.
    expect((await corner("Excluído")).slice(0, 2)).toEqual([190, height - 100]);
    await expect(file.locator(".layer")).toHaveCSS("background-color", "rgba(0, 0, 0, 0.5)");
    await file.locator(".layer").click({ position: { x: 380, y: 300 } });
    await expect(file.locator(".layer")).toHaveCount(0);
    expect(await file.locator('section[aria-label="Excluído"]').evaluate((section) => section.style.placeSelf)).toBe("start");

    // Two overlays, the top one without the outside click. Going to a screen closes both.
    await opener.click();
    await button(file, "Detalhes. Abrir overlay Ajuda").click();
    await file.locator(".layer").last().click({ position: { x: 5, y: 5 } });
    await expect(file.locator(".layer")).toHaveCount(2);
    const scrollTop = await file.locator(".base").evaluate((base) => base.scrollTop);
    expect(scrollTop).toBeGreaterThan(900);
    await button(file, "Recomeçar. Ir para Login").click();
    await expect(file.locator(".layer")).toHaveCount(0);
    await expect(screen("Login")).toBeVisible();

    // Going back finds the long screen where it was, and then the first screen. There is nothing before it.
    await button(file, "Retomar. Voltar").click();
    await expect(file.locator(".base")).toHaveJSProperty("scrollTop", scrollTop);
    await button(file, "Sair. Voltar").click();
    await button(file, "Retomar. Voltar").click();
    await expect(screen("Login")).toBeVisible();
    await expect(file.getByRole("navigation")).toHaveCount(0);
  });
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

test("in the file, a link that goes back leaves the overlay and its screen", async ({ page }) => {
  await page.addInitScript(() => {
    const [, home, ask] = window.prototypeDocument.pages[0].children;
    const leave = (id, name) => ({ ...ask.children[2], id, name, interactions: [{ ...home.children[1].interactions[0], id }] });
    ask.children[2] = leave("leave", "Desistir");
  });
  await openExport(page);
  await openFile(page, async (file) => {
    await button(file, /^Entrar\./).click();
    await button(file, "Excluir. Abrir overlay Confirmar").click();
    await expect(file.locator(".layer")).toHaveCount(1);
    await button(file, "Desistir. Voltar").click();
    await expect(file.locator(".layer")).toHaveCount(0);
    await expect(file.getByRole("region", { name: "Login" })).toBeVisible();
  });
});

test("the file of a page steps through its visible screens in order and fits the window", async ({ page }) => {
  await page.addInitScript(() => {
    const [file] = window.prototypeDocument.pages;
    const [login, home, ask, done, help, late] = file.children;
    late.width = 3000;
    ask.visible = false;
    // Names that do not leave the project: the document, a hidden screen and a layer without a click.
    window.prototypeDocument.name = "SEGREDO.fig";
    ask.name = "SEGREDO";
    login.children[1].name = "SEGREDO";
    file.children = [login, late, { ...help, id: "set", name: "Conjunto", isComponentSet: true }, home, ask];
    file.presentation = { device: { type: "PRESET", preset: "APPLE_IPHONE_8", width: 375, height: 500 } };
  });
  const dialog = await openExport(page);
  await dialog.getByLabel("Conteúdo").selectOption({ label: "Página · Telas" });
  await expect(dialog).toContainText("3 telas");
  await expect(dialog).toContainText("Apple iPhone 8 (375×500)");
  await expect(dialog).toContainText("Excluir · Ligação 1. A tela de destino não entra no arquivo.");
  await openFile(page, async (file, html) => {
    expect(html).not.toContain("SEGREDO");
    const step = file.getByRole("navigation", { name: "Telas" });
    await expect(step).toContainText("1 / 3");
    await expect(button(step, "Tela anterior")).toBeDisabled();
    const box = await file.locator(".base").boundingBox();
    expect([box.width, box.height]).toEqual([375, 500]);
    await button(step, "Próxima tela").click();
    await expect(file.getByRole("region", { name: "Depois" })).toBeVisible();
    await button(step, "Próxima tela").click();
    await expect(step).toContainText("3 / 3");
    await expect(button(step, "Próxima tela")).toBeDisabled();
    await expect(button(step, "Tela anterior")).toBeFocused();
    await expect(file.getByRole("button", { name: /^Excluir\./ })).toBeDisabled();
  });
});

test("a wide screen shrinks to the window and a manual overlay opens beside its button", async ({ page }) => {
  await page.addInitScript(() => {
    const [login, home, ask] = window.prototypeDocument.pages[0].children;
    login.width = 2880;
    Object.assign(login.children[0].interactions[0], { action: "OVERLAY", destinationId: "ask",
      source: { actions: [{ overlayRelativePosition: { x: 20, y: 60 } }] } });
    ask.overlayPositionType = "MANUAL";
    login.children.push({ ...home.children[0], id: "far", name: "Longe", x: 2500, y: 100, interactions: [] });
  });
  await openExport(page);
  await openFile(page, async (file) => {
    expect(await file.locator(".base").evaluate((base) => base.scrollWidth - base.clientWidth)).toBe(0);
    await button(file, "Entrar. Abrir overlay Confirmar").click();
    const box = await file.getByRole("dialog", { name: "Confirmar" }).boundingBox();
    const login = await file.getByRole("region", { name: "Login", includeHidden: true }).boundingBox();
    const scale = login.width / 2880;
    expect(scale).toBeLessThan(page.viewportSize().width / 2880 + 0.001);
    expect(Math.abs(box.x - login.x - 60 * scale)).toBeLessThan(1);
    expect(Math.abs(box.y - login.y - 160 * scale)).toBeLessThan(1);
    expect(Math.abs(box.width - 200 * scale)).toBeLessThan(1);
    await button(file, "Continuar. Trocar overlay Excluído").click();
    const next = await file.getByRole("dialog", { name: "Excluído" }).boundingBox();
    expect([next.x, next.y].map(Math.round)).toEqual([box.x, box.y].map(Math.round));
  });
});

for (const current of [true, false]) test(`a screen opens and comes back where ${current ? "it was left" : "a link from before May 2023 asks for"}`, async ({ page }) => {
  await page.addInitScript((version) => {
    const [login, home] = window.prototypeDocument.pages[0].children;
    const [open] = login.children[0].interactions;
    home.children[1].interactions[0].source = { ...version, actions: [{}] };
    const go = (id, y, action) => ({ ...home.children[1], id, name: id, y, interactions: [{ ...open, id, destinationId: "long", source: { ...version, actions: [action] } }] });
    // The file shows this one at half of its size, and the positions are in the pixels of the design.
    Object.assign(home, { name: "Início", width: innerWidth * 2, height: 4000, scrollOffset: { x: 0, y: 300 } });
    window.prototypeDocument.pages[0].children.push({ ...home, id: "long", name: "Longa", width: 390, scrollOffset: undefined, children: [home.children[1]] });
    const back = { ...home.children[1].interactions[0], id: "back", source: { stateManagementVersion: 1, actions: [{ transitionResetScrollPosition: !!version.stateManagementVersion }] } };
    window.prototypeDocument.pages[0].children.at(-1).children = [home.children[1], { ...home.children[1], id: "other", name: "Outra saída", y: 200, interactions: [back] }];
    home.children.push(go("Manter", 1000, { transitionPreserveScroll: true }), go("Zerar", 1100, { transitionResetScrollPosition: true }), go("Abrir", 1200, {}));
  }, current ? { stateManagementVersion: 1 } : {});
  await openExport(page);
  await openFile(page, async (file) => {
    const base = file.locator(".base");
    // In the pixels of the design. Half of a pixel of the window can be lost.
    const scale = () => file.locator("main").evaluate((element) => Number(element.style.getPropertyValue("--scale")));
    const at = (top) => expect.poll(async () => await base.evaluate((element) => element.scrollTop) / await scale()).toBeCloseTo(top, -1);
    // Playwright would scroll the button into view first.
    const press = (name) => button(file, name).evaluate((element) => element.click());
    await press("Entrar. Ir para Início");
    expect(await scale()).toBeLessThan(0.51);
    await at(300);
    await base.evaluate((element, top) => { element.scrollTop = top; }, 900 * await scale());
    await press("Manter. Ir para Longa");
    await at(current ? 0 : 900);
    await base.evaluate((element, top) => { element.scrollTop = top; }, 600 * await scale());
    await press("Sair. Voltar");
    await at(current ? 900 : 600);
    await press("Abrir. Ir para Longa");
    await at(current ? 600 : 0);
    await press("Sair. Voltar");
    await at(current ? 900 : 300);
    await press("Zerar. Ir para Longa");
    await at(0);
    await press("Sair. Voltar");
    await at(current ? 900 : 300);
    // This one has the rule of today: it asks for the top, or finds nothing because an older link left the screen.
    await press("Manter. Ir para Longa");
    await press("Outra saída. Voltar");
    await at(300);
    await base.evaluate((element, top) => { element.scrollTop = top; }, 300 * await scale());
    const { width, height } = page.viewportSize();
    await file.setViewportSize({ width: width / 2, height });
    await expect.poll(scale).toBeLessThan(0.26);
    await at(300);
  });
});

test("what nobody sees stays out of the file, and an invisible layer keeps its click", async ({ page }) => {
  await page.addInitScript(() => {
    const { images, pages: [{ children: [login] }] } = window.prototypeDocument;
    const [enter, title, photo] = login.children;
    const picture = (imageHash, fields) => ({ ...photo.fills[0], imageHash, ...fields });
    const box = (id, x, fields) => ({ ...photo, id, name: id, x, y: 250, width: 40, height: 40, fills: [], ...fields });
    const canvas = Object.assign(document.createElement("canvas"), { width: 8, height: 8 });
    const ctx = canvas.getContext("2d");
    for (const [hash, color] of [["outline", "#00f"], ["faint", "#f00"]]) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 8, 8);
      images[hash] = canvas.toDataURL();
    }
    // It cannot be read, which would stop the export if it counted.
    images.stroke = "data:image/png;base64,U0VHUkVETw==";
    login.children.push(
      box("Contorno", 40, { nodeType: "VECTOR", vectorNetwork: { vertices: [], segments: [], regions: [] }, strokes: [picture("outline")], strokeWeight: 1,
        vectorPaths: [{ data: "M0 0 L40 0 L40 40 L0 40 Z", windingRule: "NONZERO", isStroke: true }] }),
      box("Borda", 100, { strokes: [picture("stroke")], strokeWeight: 4 }),
      box("Fraca", 160, { fills: [picture("faint", { opacity: 0 })] }),
      box("Atalho", 40, { y: 400, width: 100, height: 100, opacity: 0, interactions: enter.interactions, fills: [picture("gone")],
        children: [{ ...title, id: "note", text: { ...title.text, characters: "SEGREDO" } }] }),
    );
  });
  const dialog = await openExport(page);
  await expect(dialog.getByRole("list")).not.toContainText("A imagem não está");
  await openFile(page, async (file, html) => {
    const images = await page.evaluate(() => window.prototypeDocument.images);
    expect([html.includes(images.outline), html.includes(images.stroke), html.includes(images.faint), html.includes("SEGREDO")]).toEqual([true, false, false, false]);
    const login = file.getByRole("region", { name: "Login" });
    expect(await pixels(page, file, login, [[60, 270], [90, 450]])).toEqual(["0,0,255", "0,255,0"]);
    const { x, y } = await login.boundingBox();
    await file.mouse.click(x + 90, y + 450);
    await expect(login).toBeHidden();
  });
});

test("a click reaches the highest link under it, whatever covers that link", async ({ page }) => {
  await page.addInitScript(() => {
    const [login] = window.prototypeDocument.pages[0].children;
    const [enter, , , , , wait] = login.children;
    const frame = (id, x, width, fields) => ({ ...wait, id, name: id, x, y: 0, width, interactions: [], ...fields });
    // Over "Entrar": a decorative shape on the left and a frame on the right.
    login.children.push({ ...frame("shape", 40, 100), y: 100 }, { ...frame("sheet", 240, 100), y: 100, children: [frame("inside", 0, 10)] });
    // A card that goes back has a link of its own on the left, and a frame covers half of it.
    // The content of the last card passes its lower edge.
    login.children.push({ ...frame("tall", 40, 300, { height: 20, interactions: enter.interactions }), y: 610,
      children: [frame("body", 0, 300, { height: 80, children: [frame("text", 0, 10)] })] });
    login.children.push({ ...frame("card", 40, 300, { interactions: [{ ...enter.interactions[0], id: "card", action: "BACK", destinationId: null }] }), y: 300,
      children: [frame("part", 0, 200, { interactions: enter.interactions }), frame("cover", 100, 100, { children: [frame("label", 0, 10)] })] });
    // Two masks of the same parent, with a frame above them, over a link.
    const at = (id, width, fields) => ({ ...frame(id, 40, width, fields), y: 250 });
    login.children.push(at("under", 300, { interactions: enter.interactions }), at("first", 300, { isMask: true }), at("second", 300, { isMask: true }), at("above", 50));
  });
  await openExport(page);
  await openFile(page, async (file) => {
    const login = file.getByRole("region", { name: "Login" });
    const { x, y } = await login.boundingBox();
    const goes = async (left, top) => {
      await file.mouse.click(x + left, y + top);
      const moved = await login.isHidden();
      if (moved) await button(file, "Sair. Voltar").click();
      await expect(login).toBeVisible();
      return moved;
    };
    expect(await goes(290, 120)).toBe(true);
    expect(await goes(60, 120)).toBe(true);
    expect(await goes(60, 320)).toBe(true);
    expect(await goes(200, 320)).toBe(true);
    expect(await goes(300, 320)).toBe(false);
    expect(await goes(60, 670)).toBe(true);
    expect(await goes(60, 270)).toBe(true);
    expect(await goes(200, 270)).toBe(true);
  });
});

test("limits, cancelling and a failed save say what happened and write nothing", async ({ page }) => {
  await page.addInitScript(() => { window.prototypeDocument.pages[0].children[1].height = 17000; });
  const dialog = await openExport(page);
  await button(dialog, "Exportar").click();
  await expect(dialog.getByRole("alert")).toContainText("passa de 16.384 px em um lado ou de 16 megapixels");

  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.savePath = null;
    window.prototypeDocument.pages[0].children[1].height = 900;
    window.__TAURI_INTERNALS__.invoke = (name, args, options) =>
      name === "export_asset_file" ? Promise.reject("Invalid input: Sem espaço no disco") : invoke(name, args, options);
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button(page, "Exportar em HTML")).toBeFocused();

  // Any edit makes the app read the document again.
  await button(page, "Remover fluxo").click();
  await button(page, "Exportar em HTML").click();
  await expect(dialog.getByLabel("Conteúdo").locator("option")).toHaveText(["Página · Telas"]);
  await button(dialog, "Exportar").click();
  await expect(button(dialog, "Exportar")).toBeEnabled();
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.evaluate(() => { window.savePath = "/projects/Loja/banco.html"; });
  await button(dialog, "Exportar").click();
  await expect(dialog.getByRole("alert")).toHaveText("Sem espaço no disco");
  expect(await page.evaluate(() => window.exportedAssets)).toEqual([]);
});

test("pictures above the pixel limit are refused before choosing the destination", async ({ page }) => {
  await page.addInitScript(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 4097, height: 4097 });
    window.prototypeDocument.images.green = canvas.toDataURL();
    window.savePath = null;
  });
  const dialog = await openExport(page);
  await button(dialog, "Exportar").click();
  await expect(dialog.getByRole("alert")).toContainText("As imagens passam do limite de pixels.");
});

// Runs in the page. The pictures of the document come from `window.read` when the export reads them.
function installPhotos() {
  const { images } = window.prototypeDocument;
  const png = Uint8Array.from(atob(images.green.split(",")[1]), (char) => char.charCodeAt(0));
  images.green = "/photo-green.png";
  window.photo = (padding) => new Response(new Blob([png, new Uint8Array(padding)], { type: "image/png" }));
  window.photoSize = png.length;
  window.read = () => window.photo(0);
  window.readPhotos = [];
  const load = window.fetch;
  window.fetch = async (address, options) => {
    if (!String(address).startsWith("/photo-")) return load(address, options);
    window.readPhotos.push(address);
    return window.read(address);
  };
}

test("pictures and a file above 64 MiB are refused, and the export stops reading at the limit", async ({ page }) => {
  await page.route("**/photo-*.png", (route) => route.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
  await page.addInitScript(installPhotos);
  await page.addInitScript(() => {
    const { images, pages: [{ children: [login] }] } = window.prototypeDocument;
    for (const hash of ["a", "b"]) {
      images[hash] = `/photo-${hash}.png`;
      login.children.push({ ...login.children[2], id: hash, fills: [{ ...login.children[2].fills[0], imageHash: hash }] });
    }
    window.read = () => window.photo(26 * 1024 * 1024);
  });
  const dialog = await openExport(page);
  await button(dialog, "Exportar").click();
  await expect(dialog.getByRole("alert")).toContainText("As imagens passam de 64 MiB.");
  expect(await page.evaluate(() => window.readPhotos)).toEqual(["/photo-green.png", "/photo-a.png"]);

  // The three pictures fill the limit, and the rest of the file passes it.
  await page.evaluate(() => {
    const encoded = Math.floor((64 * 1024 * 1024 / 3 - "data:image/png;base64,".length) / 4);
    window.read = () => window.photo(encoded * 3 - window.photoSize);
  });
  await button(dialog, "Exportar").click();
  await expect(dialog.getByRole("alert")).toContainText("O arquivo passa de 64 MiB.", { timeout: 15_000 });
  expect(await page.evaluate(() => window.exportedAssets)).toEqual([]);
});

test("a picture that is missing or cannot be read is named, and Cancelar stops the export", async ({ page }) => {
  await page.route("**/photo-*.png", (route) => route.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
  await page.addInitScript(installPhotos);
  await page.addInitScript(() => {
    const [login] = window.prototypeDocument.pages[0].children;
    login.children.push({ ...login.children[2], id: "gap", name: "Lacuna", fills: [{ ...login.children[2].fills[0], imageHash: "gone" }] });
    const { invoke } = window.__TAURI_INTERNALS__;
    window.destinations = 0;
    window.__TAURI_INTERNALS__.invoke = (name, ...rest) => {
      if (name === "plugin:dialog|save") window.destinations += 1;
      return invoke(name, ...rest);
    };
  });
  const dialog = await openExport(page);
  await expect(dialog.getByRole("list")).toContainText("Login · Lacuna. A imagem não está no arquivo .fig e não aparece.");
  for (const status of [404, 200]) {
    await page.evaluate((status) => { window.read = () => new Response("text", { status, headers: { "Content-Type": "image/png" } }); }, status);
    await button(dialog, "Exportar").click();
    await expect(dialog.getByRole("alert")).toContainText("A imagem da camada “Foto”, na tela “Login”, não pôde ser lida.");
  }

  await page.evaluate(() => { window.read = () => new Promise((resolve) => { window.answer = () => resolve(window.photo(0)); }); });
  await button(dialog, "Exportar").click();
  await expect(button(dialog, "Exportando…")).toBeDisabled();
  await button(dialog, "Cancelar").click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => { window.answer(); window.read = () => window.photo(0); });
  // A second export takes longer than what was left of the first one.
  await button(page, "Exportar em HTML").click();
  await button(dialog, "Exportar").click();
  await expect(dialog.getByRole("status")).toContainText("Arquivo salvo em");
  expect(await page.evaluate(() => window.destinations)).toBe(1);
});
