import { test, expect, origin, serveApp, holdAnswer, openDesigner, readPixels, twoFrames } from "./app.mjs";
import { join } from "node:path";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const player = (page) => page.getByRole("dialog", { name: "Reprodução do protótipo" });
const preview = (page) => page.getByRole("dialog", { name: "Prévia do protótipo" });
const heading = (page, name) => player(page).getByRole("heading", { name, exact: true });
const lastPatch = (page) => page.evaluate(() => window.editorRequests.at(-1).ops[0]);

async function review(page, view) {
  const dir = process.env.BRAID_STUDIO_SCREENSHOTS;
  if (!dir) return;
  const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? "");
  await page.screenshot({ path: join(dir, `prototype-${page.viewportSize().width}-${view}${theme}.png`), animations: "disabled" });
}

// Runs in the page. The banking flow has a screen for each step of a transfer.
function installFlow() {
  const solid = (r, g, b) => [{ paintType: "SOLID", color: { r, g, b, a: 1 }, opacity: 1, visible: true }];
  const base = {
    docId: "flow", nodeType: "FRAME", x: 0, y: 0, rotation: 0, opacity: 1, visible: true, cornerRadius: 0, cornerRadii: null,
    strokes: [], strokeWeight: 0, effects: [], children: [], boundVariables: {}, variantProperties: {}, autoLayout: null, text: null,
  };
  const link = (destinationId, fields) => ({
    id: `link-${destinationId}`, trigger: "ON_CLICK", action: "NAVIGATE", destinationId,
    transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC", ...fields,
  });
  const screens = [
    ["login", "Tela de Login", [["Entrar", [link("dashboard")]]]],
    ["dashboard", "Dashboard", [["Transferir", [link("transfer", { transition: "PUSH_FROM_RIGHT" })]], ["Ver extrato", [link("statement")]]]],
    ["transfer", "Transferências", [["Continuar", [link("confirm")]]]],
    ["confirm", "Confirmação", [["Confirmar", [link("done")]]]],
    ["done", "Transferência concluída", [["Ir ao início", [link("dashboard")]]]],
    ["statement", "Extrato", [["Fechar", [link(null, { id: "close", action: "BACK" })]], ["Ajuda", []]]],
  ].map(([id, name, actions], index) => ({
    ...base, id, name, x: index * 470, width: 390, height: 700, fills: solid(1, 1, 1), clipsContent: true,
    children: actions.map(([label, interactions], row) => ({
      ...base, id: `${id}-${row}`, name: label, x: 40, y: 100 + row * 90, width: 310, height: 56, cornerRadius: 12,
      fills: solid(0.1, 0.3, 0.9), interactions,
      children: [{
        ...base, id: `${id}-${row}-text`, name: "Texto", nodeType: "TEXT", x: 20, y: 18, width: 270, height: 20, fills: solid(1, 1, 1),
        text: { characters: label, fontFamily: "Inter", fontStyle: "Bold", fontWeight: 700, fontSize: 16, lineHeight: 20, letterSpacing: 0, textAlign: "CENTER" },
      }],
    })),
  }));
  screens[0].flowStart = { name: "Transferência", description: "", position: "!" };
  window.prototypeDocument = {
    id: "flow", name: "Banco.fig", role: "screen", filePath: null, images: {}, components: [], variables: [], variableCollections: [],
    nodeCount: 24, pages: [{ ...base, id: "page", nodeType: "CANVAS", name: "Telas", width: 0, height: 0, fills: [], children: screens }],
  };
}

test.beforeEach(async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.addInitScript(installFlow);
  await page.goto(origin);
  await button(page, "Abrir projeto").click();
  await button(page, "Criar tela em branco").click();
  await page.getByRole("tab", { name: /^Layers/ }).click();
  await openDesigner(page, "prototype");
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

const layer = (page, name) => page.getByRole("complementary").first().getByText(name, { exact: true }).first();

test("plays the whole transfer flow and never edits the document", async ({ page }) => {
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Entrar").click(); // a nested layer, so the Canvas shortcuts would apply to it
  await expect(page.getByRole("heading", { name: "Entrar" })).toBeVisible();
  await button(page, "Reproduzir").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await review(page, "player");
  // The Canvas listens on the window. The layer behind the player must stay as it is.
  const pressCanvasShortcuts = async () => {
    for (const key of ["Delete", "ControlOrMeta+d", "ControlOrMeta+g"]) await page.keyboard.press(key);
  };
  await pressCanvasShortcuts();
  for (const [action, next] of [
    ["Entrar. Ir para Dashboard", "Dashboard"], ["Transferir. Ir para Transferências", "Transferências"],
    ["Continuar. Ir para Confirmação", "Confirmação"], ["Confirmar. Ir para Transferência concluída", "Transferência concluída"],
    ["Ir ao início. Ir para Dashboard", "Dashboard"], ["Ver extrato. Ir para Extrato", "Extrato"], ["Fechar. Voltar", "Dashboard"],
  ]) {
    await button(player(page), action).click();
    await expect(heading(page, next)).toBeVisible();
    await pressCanvasShortcuts(); // the focused layer has just been removed with its screen
  }
  await button(player(page), "Voltar").click();
  await expect(heading(page, "Transferência concluída")).toBeVisible();
  await button(player(page), "Reiniciar").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await expect(button(player(page), "Voltar")).toBeDisabled();
  await pressCanvasShortcuts();
  await page.keyboard.press("Escape");
  await expect(player(page)).toBeHidden();
  await expect(button(page, "Reproduzir")).toBeFocused();
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

test("pinned preview follows inspector edits and keeps playback when expanded", async ({ page }) => {
  await button(page, "Expandir Dashboard").click();
  await layer(page, "Transferir").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await button(dialog, "Entrar. Ir para Dashboard").click();
  await dialog.getByLabel("Escala").selectOption("actual");
  await button(dialog, "Tela cheia").click();
  await expect(button(dialog, "Sair da tela cheia")).toBeVisible();
  await button(dialog, "Fixar prévia").click();
  const panel = preview(page);
  await expect(panel.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.windowFullscreen)).toBe(false);
  await review(page, "pinned");
  await page.keyboard.press("ControlOrMeta+d");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await page.evaluate(() => [window.editorRequests, window.undoRedoRequests])).toEqual([[], []]);

  const target = page.getByRole("group", { name: "Ligação 1" }).getByLabel("Destino");
  await target.selectOption({ label: "Confirmação" });
  await button(panel, "Transferir. Ir para Confirmação").click();
  await expect(panel.getByRole("heading", { name: "Confirmação" })).toBeVisible();
  await page.keyboard.press("Delete");
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
  await button(panel, "Voltar").click();
  await button(panel, "Expandir prévia").click();
  await expect(heading(page, "Dashboard")).toBeVisible();
  await expect(dialog.getByLabel("Escala")).toHaveValue("actual");
  await button(dialog, "Fixar prévia").click();
  await button(page, "Reproduzir").click();
  await expect(heading(page, "Dashboard")).toBeVisible();
  await button(dialog, "Fixar prévia").click();
  await button(panel, "Reiniciar").click();
  await expect(panel.getByRole("heading", { name: "Tela de Login" })).toBeVisible();
  await openDesigner(page, "canvas");
  await button(page, "Zoom (Z)").click();
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await layer(page, "Transferir").click();
  await page.keyboard.press("ControlOrMeta+d");
  await expect(layer(page, "Transferir Copy")).toBeVisible();
  await button(panel, "Fechar").click();
  await expect(panel).toBeHidden();
  await openDesigner(page, "prototype");
  await button(page, "Reproduzir").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("pinned preview restarts on a remaining screen after its origin is deleted", async ({ page }) => {
  await button(page, "Reproduzir").click();
  await button(player(page), "Fixar prévia").click();
  const panel = preview(page);
  await page.evaluate(() => {
    window.prototypeDocument.pages[0].children.shift();
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await expect(panel.getByRole("alert")).toBeVisible();
  await button(panel, "Reiniciar").click();
  await expect(panel.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await page.evaluate(() => {
    window.prototypeDocument.pages[0].children = [];
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await expect(button(panel, "Reiniciar")).toBeDisabled();
  await expect(panel.getByRole("alert")).toContainText(/feche/i);
});

test("pinned preview restores interaction when the active overlay is deleted", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    login.children[0].interactions[0].action = "OVERLAY";
    dashboard.height = 300;
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  await button(player(page), "Fixar prévia").click();
  const panel = preview(page);
  const enter = panel.getByRole("button", { name: /^Entrar\./ });
  await enter.click();
  await expect(panel.getByRole("dialog", { name: "Dashboard" })).toBeVisible();
  await page.evaluate(() => {
    const screens = window.prototypeDocument.pages[0].children;
    screens.splice(1, 1);
    Object.assign(screens[0].children[0].interactions[0], { action: "NAVIGATE", destinationId: "confirm" });
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await expect(panel.getByRole("heading", { name: "Tela de Login" })).toBeVisible();
  await enter.click();
  await expect(panel.getByRole("heading", { name: "Confirmação" })).toBeVisible();
});

test("the explicit selection command starts a new flow even while a preview is pinned", async ({ page }) => {
  await button(page, "Reproduzir").click();
  await button(player(page), "Entrar. Ir para Dashboard").click();
  await button(player(page), "Fixar prévia").click();
  await layer(page, "Tela de Login").click();
  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox", { name: "Buscar comando" });
  await search.fill("Reproduzir a partir da seleção");
  await search.press("Enter");
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await expect(button(player(page), "Voltar")).toBeDisabled();
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

test("timed navigation in a pinned preview leaves focus in the editor", async ({ page }) => {
  await page.clock.install();
  await page.evaluate(() => {
    const [login] = window.prototypeDocument.pages[0].children;
    Object.assign(login.children[0].interactions[0], { trigger: "AFTER_TIMEOUT", timeoutMs: 60000 });
  });
  await button(page, "Adicionar ligação").click();
  await button(page, "Reproduzir").click();
  await button(player(page), "Fixar prévia").click();
  const name = page.getByLabel("Nome do fluxo");
  await name.focus();
  await page.clock.fastForward(60000);
  await expect(preview(page).getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(name).toBeFocused();
  await button(page, "Projetos").click();
  await expect(preview(page)).toBeHidden();
});

test("pinned preview closes when another document opens", async ({ page }) => {
  await button(page, "Reproduzir").click();
  await button(player(page), "Fixar prévia").click();
  await expect(preview(page)).toBeVisible();
  await page.evaluate(() => { window.prototypeDocument = null; });
  await button(page, "Novo arquivo .fig").click();
  await page.getByRole("button", { name: /Tela Desktop/ }).click();
  await expect(preview(page)).toBeHidden();
  await expect(player(page)).toBeHidden();
});

test("the palette starts and restarts on the selected layer's screen even with a different flow", async ({ page }) => {
  await button(page, "Expandir Dashboard").click();
  await layer(page, "Transferir").click();
  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox", { name: "Buscar comando" });
  await search.fill("Reproduzir a partir da seleção");
  await search.press("Enter");
  await expect(heading(page, "Dashboard")).toBeVisible();
  await button(player(page), "Ver extrato. Ir para Extrato").click();
  await button(player(page), "Reiniciar").click();
  await expect(heading(page, "Dashboard")).toBeVisible();
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

test("presentation steps through an unlinked page with buttons and keys even with the toolbar hidden", async ({ page }) => {
  await page.evaluate(() => {
    for (const screen of window.prototypeDocument.pages[0].children) {
      for (const child of screen.children) child.interactions = [];
    }
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await expect(button(dialog, "Tela anterior")).toBeDisabled();
  await button(dialog, "Próxima tela").click();
  await expect(dialog.getByText("2 / 6")).toBeVisible();
  await expect(heading(page, "Dashboard")).toBeVisible();
  await button(dialog, "Ocultar controles").click();
  await expect(dialog.locator("header")).toBeHidden();
  await page.keyboard.press("ArrowRight");
  await expect(dialog.locator('[data-fig-layer="transfer"]')).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await expect(heading(page, "Dashboard")).toBeVisible();
  await button(dialog, "Reiniciar").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("local variant swaps keep the linear navigation and a flow start turns it off", async ({ page }) => {
  await page.evaluate(() => {
    for (const screen of window.prototypeDocument.pages[0].children) {
      for (const child of screen.children) for (const link of child.interactions) Object.assign(link, { action: "SWAP_STATE", trigger: "ON_HOVER" });
    }
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  await expect(player(page).getByText("1 / 6")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(heading(page, "Dashboard")).toBeVisible();
  await page.keyboard.press("Backspace");
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await page.keyboard.press("Escape");
  await button(page, "Iniciar fluxo aqui").click();
  await button(page, "Reproduzir").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await expect(button(player(page), "Próxima tela")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(heading(page, "Tela de Login")).toBeVisible();
});

test("presentation shortcuts work in the player and never reach the document", async ({ page }) => {
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Entrar").click(); // the Canvas would delete this layer on Backspace
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await button(dialog, "Entrar. Ir para Dashboard").click();
  await button(dialog, "Ver extrato. Ir para Extrato").click();
  await page.keyboard.press("Backspace");
  await expect(heading(page, "Dashboard")).toBeVisible();
  await page.keyboard.press("r");
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await expect(button(dialog, "Voltar")).toBeDisabled();
  await page.keyboard.press("Backspace"); // nothing left to go back to

  for (const [name, keys] of [["Voltar", "Backspace"], ["Reiniciar", "R"], ["Tela cheia", "F"], ["Ocultar controles", "⌘\\ ou Ctrl+\\"]]) {
    await expect(button(dialog, name)).toHaveAttribute("title", `${name} (${keys})`);
  }
  const scale = dialog.getByLabel("Escala");
  await expect(scale).toHaveAttribute("title", "Escala (Z)");
  for (const value of ["actual", "width", "fit", "auto"]) {
    await page.keyboard.press("z");
    await expect(scale).toHaveValue(value);
  }
  const hints = dialog.getByLabel("Dicas de clique");
  await expect(hints).toHaveAttribute("title", "Dicas de clique (H)");
  await page.keyboard.press("h");
  await expect(hints).toHaveValue("always");
  await expect(dialog.locator("[data-reveal]")).toHaveCount(1);
  await page.keyboard.press("h");
  await expect(hints).toHaveValue("never");
  await page.keyboard.press("h");
  await expect(hints).toHaveValue("click");

  await page.keyboard.press("f");
  await expect(button(dialog, "Sair da tela cheia")).toBeVisible();
  await page.keyboard.press("f");
  await expect(button(dialog, "Tela cheia")).toBeVisible();

  for (const modifier of ["Control", "Meta"]) {
    await button(dialog, "Reiniciar").focus(); // it goes away with the bar
    await page.keyboard.press(`${modifier}+Backslash`);
    await expect(dialog.locator("header")).toBeHidden();
    await page.keyboard.press(`${modifier}+Backslash`);
    await expect(dialog.locator("header")).toBeVisible();
  }
  // Escape still shows the controls before it closes.
  await page.keyboard.press("Control+Backslash");
  await page.keyboard.press("Escape");
  await expect(dialog.locator("header")).toBeVisible();

  await button(dialog, "Entrar. Ir para Dashboard").click();
  for (const key of ["Control+r", "Meta+r", "Alt+r", "Shift+R", "Control+f", "Control+z", "Control+h", "Control+Backspace"]) {
    await dialog.evaluate((el, key) => {
      const [modifier, name] = key.split("+");
      el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, [{ Control: "ctrlKey", Meta: "metaKey", Alt: "altKey", Shift: "shiftKey" }[modifier]]: true }));
    }, key);
  }
  await expect(heading(page, "Dashboard")).toBeVisible();
  await expect(scale).toHaveValue("auto");
  await expect(button(dialog, "Tela cheia")).toBeVisible();
  // Typing, choosing in a list and composing text do not run shortcuts.
  await scale.focus();
  await page.keyboard.press("Backspace");
  await dialog.locator("[data-prototype-stage]").evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true, isComposing: true }));
    for (const html of ["<input>", "<textarea></textarea>", "<div data-live-control><button>Aba</button></div>"]) {
      el.insertAdjacentHTML("beforeend", html);
      const field = el.lastElementChild;
      for (const key of ["r", "Backspace"]) (field.firstElementChild ?? field).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      field.remove();
    }
  });
  await expect(heading(page, "Dashboard")).toBeVisible();

  await button(dialog, "Fixar prévia").click();
  for (const key of ["r", "f", "h", "z", "Backspace", "Control+Backslash"]) await page.keyboard.press(key);
  await expect(preview(page).getByRole("heading", { name: "Dashboard" })).toBeVisible();
  expect(await page.evaluate(() => window.windowFullscreen)).toBe(false);
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

test("shortcuts still work after a button of the bar loses the focus", async ({ page }) => {
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await button(dialog, "Entrar. Ir para Dashboard").click();
  await button(dialog, "Voltar").click(); // disabled now, with nothing left in the history
  await expect(button(dialog, "Voltar")).toBeDisabled();
  await page.keyboard.press("h");
  await expect(dialog.getByLabel("Dicas de clique")).toHaveValue("always");
  await button(dialog, "Ocultar controles").click();
  await button(dialog, "Mostrar controles").click();
  await page.keyboard.press("h");
  await expect(dialog.getByLabel("Dicas de clique")).toHaveValue("never");
});

test("a key of the prototype wins over the shortcuts, except Escape", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard, transfer] = window.prototypeDocument.pages[0].children;
    const link = login.children[0].interactions[0];
    const key = (id, keyCodes, fields) => ({ ...link, id, trigger: "ON_KEY_DOWN", keyCodes, ...fields });
    login.interactions = [key("r", [82], { destinationId: "dashboard" }), key("shift", [16, 75], { destinationId: "statement" }),
      key("esc", [27], { destinationId: "transfer" }), key("back", [8], { action: "BACK", destinationId: null }),
      key("space", [32], { destinationId: "confirm" })];
    dashboard.interactions = [key("open", [90], { action: "OVERLAY", destinationId: "transfer" })];
    transfer.height = 300;
    transfer.interactions = [70, 13].map((code) => key(`close-${code}`, [code], { action: "CLOSE", destinationId: null }));
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await page.keyboard.press("Backspace"); // it matches and has nowhere to go back to
  await page.keyboard.press("k"); // without Shift it is another key
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await page.keyboard.press("Shift+K");
  await expect(heading(page, "Extrato")).toBeVisible();
  await page.keyboard.press("r"); // no link here, so it restarts
  await expect(heading(page, "Tela de Login")).toBeVisible();
  // The focus is on a button of the bar, which keeps Space and gives the other keys away.
  await button(dialog, "Tela cheia").focus();
  await page.keyboard.press("Space");
  await expect(button(dialog, "Sair da tela cheia")).toBeVisible();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await page.keyboard.press("r");
  await expect(heading(page, "Dashboard")).toBeVisible();
  // Only the overlay on top listens, and its key does not reach the shortcut.
  await page.keyboard.press("z");
  await expect(dialog.getByRole("dialog", { name: "Transferências" })).toBeVisible();
  await expect(dialog.getByLabel("Escala")).toHaveValue("auto");
  await page.keyboard.press("f");
  await expect(dialog.getByRole("dialog", { name: "Transferências" })).toHaveCount(0);
  await expect(button(dialog, "Sair da tela cheia")).toBeVisible();
  // The overlay focuses its first clickable layer, which must not take Enter from the link.
  await page.keyboard.press("z");
  await expect(button(dialog, "Continuar. Ir para Confirmação")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("dialog", { name: "Transferências" })).toHaveCount(0);
  await expect(heading(page, "Dashboard")).toBeVisible();
  await page.keyboard.press("f"); // no link on this screen
  await expect(button(dialog, "Tela cheia")).toBeVisible();

  await page.keyboard.press("r");
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await dialog.locator("[data-prototype-stage]").evaluate((el) => {
    const press = (target, fields) => target.dispatchEvent(new KeyboardEvent("keydown", { key: "r", keyCode: 82, bubbles: true, cancelable: true, ...fields }));
    for (const html of ["<input>", "<textarea></textarea>", "<select></select>", "<div data-live-control><button>Aba</button></div>"]) {
      el.insertAdjacentHTML("beforeend", html);
      const field = el.lastElementChild;
      press(field.firstElementChild ?? field);
      field.remove();
    }
    press(el, { isComposing: true });
    press(el, { repeat: true }); // a held key runs its link once
  });
  await twoFrames(page);
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await button(dialog, "Fixar prévia").click();
  await page.keyboard.press("Shift+K");
  await expect(preview(page).getByRole("heading", { name: "Extrato" })).toBeVisible();
  await button(preview(page), "Expandir prévia").click();
  await button(dialog, "Reiniciar").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await dialog.getByText(/1 aviso/).click();
  await expect(dialog.getByRole("list")).toContainText("Esc");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("an address of the prototype opens only when the person asks, and an unsafe one never does", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    const url = (connectionURL) => ({ action: "URL", destinationId: null, source: { actions: [{ connectionType: "URL", connectionURL }] } });
    const copy = (id, name, y, fields) => ({ ...login.children[0], id, name, y, children: [], interactions: [{ ...login.children[0].interactions[0], id, ...fields }] });
    login.children.push(copy("site", "Site", 200, url("https://example.com/ajuda?tema=pix")),
      copy("script", "Script", 300, url("javascript:window.hacked=1")), copy("secret", "Senha", 400, url("https://ana:123@example.com")));
    dashboard.children.push(copy("later", "Depois", 400, { ...url("https://example.com/depois"), trigger: "AFTER_TIMEOUT", timeoutMs: 100 }));
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.copied.push(text); } } });
    window.open = () => { throw new Error("The player must use the opener"); };
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const notice = dialog.getByRole("status");
  await expect(notice).toHaveText("");
  await button(dialog, "Site. Abrir link").click();
  await expect(notice).toContainText("https://example.com/ajuda?tema=pix");
  await review(page, "address");
  // It neither covers the controls nor the screen.
  const banner = await notice.locator("..").boundingBox();
  for (const other of [dialog.locator("header"), dialog.locator("[data-prototype-stage]")]) {
    const box = await other.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(banner.y + 0.5);
  }
  expect(await page.evaluate(() => window.openedPages)).toEqual([]);
  await expect(dialog.getByRole("link")).toHaveCount(0);
  await button(dialog, "Copiar").click();
  await expect(notice).toContainText("Endereço copiado.");
  expect(await page.evaluate(() => window.copied)).toEqual(["https://example.com/ajuda?tema=pix"]);
  await button(dialog, "Abrir").click();
  expect(await page.evaluate(() => window.openedPages)).toEqual(["https://example.com/ajuda?tema=pix"]);
  await button(dialog, "Dispensar aviso").click();
  await expect(notice).toHaveText("");
  await page.keyboard.press("h"); // the keyboard still works after the focused button is gone
  await expect(dialog.getByLabel("Dicas de clique")).toHaveValue("always");

  for (const name of ["Script", "Senha"]) {
    await button(dialog, `${name}. Abrir link`).click();
    await expect(notice).toContainText("não pode ser aberto");
    await expect(notice).not.toContainText(/javascript|123/);
    await expect(button(dialog, "Abrir")).toHaveCount(0);
    await expect(button(dialog, "Copiar")).toHaveCount(0);
    await button(dialog, "Dispensar aviso").click();
  }
  await dialog.getByText(/2 avisos/).click();
  await expect(dialog.getByRole("list")).toContainText("Script");

  // Another screen drops the notice, and an interval shows the address without opening it.
  await button(dialog, "Site. Abrir link").click();
  await button(dialog, "Entrar. Ir para Dashboard").click();
  await expect(notice).toContainText("https://example.com/depois");
  await button(dialog, "Voltar").click();
  await expect(notice).toHaveText("");
  await button(dialog, "Site. Abrir link").click();
  await button(dialog, "Ocultar controles").click();
  await expect(button(dialog, "Abrir")).toBeVisible();
  await page.keyboard.press("Escape");
  await button(dialog, "Fixar prévia").click();
  await expect(preview(page).getByRole("status")).toContainText("https://example.com/ajuda");
  await review(page, "address-pinned");
  expect(await page.evaluate(() => [window.openedPages.length, window.hacked, window.editorRequests.length])).toEqual([1, undefined, 1]);
});

test("presentation changes scale and hotspot hints without resetting the flow", async ({ page }) => {
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await button(dialog, "Entrar. Ir para Dashboard").click();
  await expect(button(dialog, "Próxima tela")).toHaveCount(0);
  const scale = dialog.getByLabel("Escala");
  await scale.selectOption("width");
  const screen = dialog.locator('[data-fig-layer="dashboard"]');
  expect((await screen.boundingBox()).width).toBeGreaterThan(900);
  await scale.selectOption("actual");
  expect((await screen.boundingBox()).width).toBe(390);
  const hints = dialog.getByLabel("Dicas de clique");
  await hints.selectOption("always");
  await expect(dialog.locator("[data-reveal]")).toHaveCount(1);
  await hints.selectOption("never");
  await screen.click({ position: { x: 20, y: 30 } });
  await expect(dialog.locator("[data-reveal]")).toHaveCount(0);
  await expect(heading(page, "Dashboard")).toBeVisible();
});

test("presentation identifies a limited link next to a working one", async ({ page }) => {
  await page.evaluate(() => {
    window.prototypeDocument.pages[0].children[1].children[1].interactions[0].action = "URL";
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  await button(player(page), "Entrar. Ir para Dashboard").click();
  await player(page).getByText(/1 aviso/).click();
  await expect(player(page).getByRole("list")).toContainText("Ver extrato");
  await button(player(page), "Transferir. Ir para Transferências").click();
  await expect(heading(page, "Transferências")).toBeVisible();
});

test("compatibility warnings of an overlay follow the screens that are open under it", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    const sequence = (localID) => ({ action: "MULTIPLE", destinationId: null, source: { actions: [
      { connectionType: "CLOSE" }, { connectionType: "INTERNAL_NODE", navigationType: "SCROLL_TO", transitionNodeID: { sessionID: 1, localID } },
    ] } });
    login.children.push({ ...login.children[0], id: "1:4", name: "Rodapé", y: 1500, interactions: [], children: [] });
    login.height = 1600;
    dashboard.children.push({ ...login.children[1], id: "1:9", name: "Detalhe", y: 300 });
    dashboard.height = 400;
    Object.assign(login.children[0].interactions[0], { action: "OVERLAY" });
    Object.assign(dashboard.children[0].interactions[0], sequence(4));
    Object.assign(dashboard.children[1].interactions[0], sequence(9));
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Escala").selectOption("actual");
  const warnings = dialog.locator("details");
  await expect(warnings).toHaveCount(0);
  await dialog.getByRole("button", { name: /^Entrar\./ }).click();
  const overlay = dialog.getByRole("dialog", { name: "Dashboard" });
  await expect(overlay).toBeVisible();
  await warnings.getByText("1 aviso de compatibilidade").click();
  await expect(warnings.getByRole("listitem")).toHaveText("Ver extrato · Ligação 1. A camada de destino não foi encontrada na tela “Tela de Login”.");
  await overlay.getByRole("button", { name: /^Ver extrato\./ }).click();
  await expect(overlay).toBeVisible();
  await overlay.getByRole("button", { name: /^Transferir\./ }).click();
  await expect(overlay).toBeHidden();
  await expect(warnings).toHaveCount(0);
  await expect.poll(() => dialog.locator("[data-prototype-stage]").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("overlays stack, swap, dismiss and restore focus without navigating the base", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard, transfer, confirm] = window.prototypeDocument.pages[0].children;
    const link = (button, action, destinationId = null) =>
      Object.assign(button.interactions[0], { action, destinationId, transition: "INSTANT_TRANSITION" });
    link(login.children[0], "OVERLAY", dashboard.id);
    link(dashboard.children[0], "OVERLAY", transfer.id);
    link(dashboard.children[1], "CLOSE");
    link(transfer.children[0], "SWAP", confirm.id);
    link(confirm.children[0], "CLOSE");
    for (const frame of [dashboard, transfer, confirm]) {
      frame.height = 300;
      frame.overlayBackgroundInteraction = "CLOSE_ON_CLICK_OUTSIDE";
      frame.overlayBackgroundAppearance = { backgroundType: "SOLID_COLOR", backgroundColor: { r: 0, g: 0, b: 0, a: 0.4 } };
    }
    transfer.overlayPositionType = "BOTTOM_LEFT";
    Object.assign(confirm, { width: 200, overlayPositionType: "TOP_RIGHT", overlayBackgroundInteraction: "NONE", overlayBackgroundAppearance: undefined });
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const enter = dialog.getByRole("button", { name: /^Entrar\./ });
  await enter.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("dialog", { name: "Dashboard" })).toBeVisible();
  await enter.evaluate((element) => element.focus());
  await expect(dialog.getByRole("button", { name: /^Transferir\./ })).toBeFocused();
  await dialog.getByRole("button", { name: /^Transferir\./ }).click();
  await dialog.getByRole("button", { name: /^Continuar\./ }).click();
  const confirmation = dialog.getByRole("dialog", { name: "Confirmação" });
  await expect(confirmation).toBeVisible();
  // As in Figma, the place, the background and the outside click are the ones of the overlay that was there first.
  const backdrop = dialog.locator("[data-overlay-backdrop]").last();
  await expect(backdrop).toHaveCSS("background-color", "rgba(0, 0, 0, 0.4)");
  const [box, area] = await Promise.all([confirmation, backdrop].map((item) => item.boundingBox()));
  expect([box.x - area.x, box.y + box.height - area.y - area.height].map((gap) => Math.abs(Math.round(gap)))).toEqual([0, 0]);
  await backdrop.click({ position: { x: 10, y: 10 } });
  await expect(confirmation).toHaveCount(0);
  await dialog.getByRole("button", { name: /^Transferir\./ }).click();
  await dialog.getByRole("button", { name: /^Continuar\./ }).click();
  await button(dialog, "Voltar").click();
  await expect(dialog.getByRole("dialog", { name: "Dashboard" })).toBeVisible();
  await dialog.getByRole("button", { name: /^Ver extrato\./ }).click();
  await expect(enter).toBeFocused();
  await enter.click();
  await dialog.locator("[data-overlay-backdrop]").click({ position: { x: 10, y: 10 } });
  await expect(enter).toBeFocused();
  await expect(button(dialog, "Voltar")).toBeDisabled();
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("returning to a long page restores its position and restarting clears it", async ({ page }) => {
  await page.evaluate(() => {
    const [screen] = window.prototypeDocument.pages[0].children;
    screen.height = 2400;
    screen.children[0].y = 1200;
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const stage = dialog.locator("[data-prototype-stage]");
  const enter = button(dialog, "Entrar. Ir para Dashboard");
  await expect(enter).toBeVisible();
  await stage.evaluate((element) => { element.scrollTop = 1000; });
  await expect(stage).toHaveJSProperty("scrollTop", 1000);
  await enter.click();
  await button(dialog, "Voltar").click();
  await expect.poll(() => stage.evaluate((element) => element.scrollTop)).toBe(1000);
  await button(dialog, "Reiniciar").click();
  await expect.poll(() => stage.evaluate((element) => element.scrollTop)).toBe(0);
});

test("scroll to a layer honors offset in a device viewport and keeps the chosen preset", async ({ page }) => {
  await page.evaluate(() => {
    const [screen] = window.prototypeDocument.pages[0].children;
    screen.height = 2200;
    const anchor = { ...screen.children[0], id: "destination", y: 1200, name: "Seção", children: [], interactions: [] };
    screen.children.push(anchor);
    Object.assign(screen.children[0].interactions[0], {
      action: "SCROLL_TO", destinationId: anchor.id, source: { actions: [{ extraScrollOffset: { x: 0, y: -50 } }] },
    });
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Dispositivo").selectOption("phone");
  await dialog.getByLabel("Escala").selectOption("actual");
  const viewport = dialog.locator("[data-device-scroll]");
  await expect(viewport).toHaveCSS("height", "844px");
  await dialog.getByRole("button", { name: /^Entrar\./ }).click();
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(1150);
  await button(dialog, "Reiniciar").click();
  await expect(viewport).toHaveCSS("width", "390px");
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0);
  await dialog.getByLabel("Dispositivo").selectOption("tablet");
  await expect(viewport).toHaveCSS("width", "768px");
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("offers the device of the file and shows its background without changing the document", async ({ page }) => {
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const plain = await dialog.evaluate((element) => getComputedStyle(element).backgroundColor);
  await expect(dialog).toHaveCSS("background-image", "none");
  await expect(dialog.getByLabel("Dispositivo").locator("option").nth(1)).toHaveText("Celular · 390 × 844");
  await page.keyboard.press("Escape");

  await page.evaluate(() => {
    const [file] = window.prototypeDocument.pages;
    file.presentation = {
      device: { type: "PRESET", preset: "APPLE_IPHONE_8", width: 320, height: 500, rotation: "NONE" },
      background: { r: 0.2, g: 0.4, b: 0.6, a: 0.5 },
    };
    const [login] = file.children;
    const bar = { ...login.children[0], id: "bar", name: "Barra", y: 640, height: 60, children: [], interactions: [],
      constraints: { horizontal: "STRETCH", vertical: "MAX" }, scrollBehavior: "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" };
    const end = { ...bar, id: "end", name: "Fim", y: 1300, constraints: undefined, scrollBehavior: "SCROLLS" };
    Object.assign(login, { scrollDirection: "VERTICAL", children: [...login.children, end, bar] });
  });
  // Any edit makes the app read the document again.
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  await expect(dialog).toHaveCSS("background-image", "linear-gradient(rgba(51, 102, 153, 0.5), rgba(51, 102, 153, 0.5))");
  await expect(dialog).toHaveCSS("background-color", plain);
  const device = dialog.getByLabel("Dispositivo");
  await expect(device).toHaveValue("");
  await expect(device.locator("option").nth(1)).toHaveText("Do arquivo · Apple iPhone 8 (320×500)");
  await expect(dialog.locator("[data-device-scroll]")).toHaveCount(0);
  await device.selectOption("file");
  await dialog.getByLabel("Escala").selectOption("actual");
  const viewport = dialog.locator("[data-device-scroll]");
  await expect(viewport).toHaveCSS("width", "320px");
  await expect(viewport).toHaveCSS("height", "500px");
  // The screen scrolls its own content, so the fixed bar stays at the bottom of the shorter device.
  await expect(dialog.locator('[data-fig-layer="bar"]')).toBeInViewport({ ratio: 0.99 });
  const scroll = dialog.locator('[data-prototype-scroll="login"]');
  await scroll.evaluate((element) => element.scrollTo(0, 9999));
  await expect(dialog.locator('[data-fig-layer="end"]')).toBeInViewport({ ratio: 0.5 });
  expect(await viewport.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
  await review(page, "file-device");
  await button(dialog, "Fixar prévia").click();
  await expect(preview(page)).toHaveCSS("background-image", /rgba\(51, 102, 153, 0\.5\)/);
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("the drawer starts closed, lists flows and visible screens, and starts from the chosen one", async ({ page }) => {
  await page.evaluate(() => {
    const { children } = window.prototypeDocument.pages[0];
    children[0].flowStart.description = "Do login ao comprovante";
    children[2].visible = false;
    children.push({ ...children[5], id: "set", name: "Conjunto de botões", isComponentSet: true, children: [] });
  });
  await layer(page, "Extrato").click();
  await button(page, "Iniciar fluxo aqui").click(); // reloads the document from the simulated backend
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const toggle = button(dialog, "Fluxos e telas");
  const drawer = dialog.getByRole("navigation", { name: "Fluxos e telas" });
  const stage = dialog.locator("[data-prototype-stage]").first();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(drawer).toHaveCount(0);
  const closed = await stage.boundingBox();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const flows = drawer.getByRole("list", { name: "Fluxos" });
  const screens = drawer.getByRole("list", { name: "Telas" });
  await expect(flows.getByRole("button")).toHaveText(["Fluxo 2", "TransferênciaDo login ao comprovante"]);
  await expect(screens.getByRole("button")).toHaveText(["Tela de Login", "Dashboard", "Confirmação", "Transferência concluída", "Extrato"]);
  await expect(flows.getByRole("button", { name: "Fluxo 2" })).toBeFocused();
  // It takes room from the stage instead of covering it.
  const [side, area] = [await drawer.boundingBox(), await stage.boundingBox()];
  expect(side.x + side.width).toBeLessThanOrEqual(area.x);
  await review(page, "drawer");

  await flows.getByRole("button", { name: /^Transferência/ }).click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await button(dialog, "Entrar. Ir para Dashboard").click();
  await expect(button(dialog, "Voltar")).toBeEnabled();
  await button(screens, "Confirmação").click();
  await expect(heading(page, "Confirmação")).toBeVisible();
  await expect(button(dialog, "Voltar")).toBeDisabled();
  await expect(button(screens, "Confirmação")).toHaveAttribute("aria-current", "true");
  await expect(dialog.getByLabel("Fluxo", { exact: true }).locator("option:checked")).toHaveText("A partir de Confirmação");
  await button(dialog, "Confirmar. Ir para Transferência concluída").click();
  await button(dialog, "Reiniciar").click();
  await expect(heading(page, "Confirmação")).toBeVisible();

  // The first Escape only closes the drawer, wherever the focus is, and also in fullscreen.
  await button(dialog, "Tela cheia").click();
  await expect(button(dialog, "Sair da tela cheia")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  await expect(button(dialog, "Tela cheia")).toBeVisible();
  expect(await stage.boundingBox()).toEqual(closed);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("the player keeps the focus when the list of flows goes away with its last choice", async ({ page }) => {
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const drawer = dialog.getByRole("navigation", { name: "Fluxos e telas" });
  const flows = dialog.getByLabel("Fluxo", { exact: true });
  await button(dialog, "Fluxos e telas").click();
  await button(drawer, "Dashboard").click();
  await expect(heading(page, "Dashboard")).toBeVisible();
  // The only flow is the one that stays, and a list with one item is not shown.
  await flows.focus();
  await flows.selectOption({ label: "Transferência" });
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await expect(flows).toHaveCount(0);
  await expect(dialog.locator("[data-prototype-stage]").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test("hiding the controls and pinning the preview also hide the drawer", async ({ page }) => {
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const drawer = page.getByRole("navigation", { name: "Fluxos e telas" });
  const focusInside = () => page.evaluate(() => !!document.activeElement.closest("nav"));
  await button(dialog, "Fluxos e telas").click();
  expect(await focusInside()).toBe(true);
  await button(dialog, "Ocultar controles").click();
  await expect(drawer).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeVisible();
  // It came back by itself, so the focus stays where it was.
  expect(await focusInside()).toBe(false);
  await button(dialog, "Fixar prévia").click();
  await expect(preview(page)).toBeVisible();
  await expect(drawer).toHaveCount(0);
  await button(preview(page), "Expandir prévia").click();
  await expect(drawer).toBeVisible();
  expect(await focusInside()).toBe(false);
  await button(dialog, "Fixar prévia").click();
  await page.keyboard.press("Escape");
  await expect(preview(page)).toBeHidden();
});

test("a device turns to landscape and takes a custom size within the limits", async ({ page }) => {
  await page.evaluate(() => {
    window.prototypeDocument.pages[0].presentation = {
      device: { type: "PRESET", preset: "APPLE_IPHONE_8", width: 320, height: 500, rotation: "CCW_90" },
    };
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    dashboard.interactions = [{ ...login.children[0].interactions[0], id: "key", trigger: "ON_KEY_DOWN", keyCodes: [75], destinationId: "statement" }];
  });
  await button(page, "Remover fluxo").click(); // reloads the document from the simulated backend
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  const device = dialog.getByLabel("Dispositivo");
  const orientation = dialog.getByLabel("Orientação");
  const [width, height] = [dialog.getByLabel("Largura"), dialog.getByLabel("Altura")];
  const viewport = dialog.locator("[data-device-scroll]");
  const stage = dialog.locator("[data-prototype-stage]").first();
  const expectSize = async (...size) => {
    await expect(viewport).toHaveCSS("width", `${size[0]}px`);
    await expect(viewport).toHaveCSS("height", `${size[1]}px`);
  };
  await dialog.getByLabel("Escala").selectOption("actual");
  await expect(orientation).toHaveCount(0);

  await device.selectOption("phone");
  await expectSize(390, 844);
  await expect(orientation).toHaveValue("portrait");
  await expect(width).toHaveCount(0);
  await orientation.selectOption("landscape");
  await expectSize(844, 390);
  await device.selectOption("tablet");
  await expectSize(768, 1024);
  await device.selectOption("file");
  await expect(device.locator("option:checked")).toHaveText("Do arquivo · Apple iPhone 8 (500×320)");
  await expect(orientation).toHaveValue("landscape");
  await expectSize(500, 320);
  await orientation.selectOption("portrait");
  await expectSize(320, 500);

  await device.selectOption("custom");
  await expect(orientation).toHaveValue("portrait");
  await width.fill("640");
  await width.press("Enter");
  await height.fill("360");
  await height.press("Tab");
  await expectSize(640, 360);
  await expect(orientation).toHaveValue("landscape");
  await review(page, "custom-device");
  await orientation.selectOption("portrait");
  await expectSize(360, 640);
  await expect(width).toHaveValue("360");
  await width.fill("0");
  await expect(width).toHaveAttribute("aria-invalid", "true");
  await height.focus();
  await expect(width).toHaveValue("360");
  await expect(width).toHaveAttribute("aria-invalid", "false");
  await expectSize(360, 640);
  // Escape gives the size back, even when it closes the drawer and takes the focus to its button.
  await button(dialog, "Fluxos e telas").click();
  await width.fill("500");
  await width.press("Escape");
  await expect(button(dialog, "Fluxos e telas")).toBeFocused();
  await expect(width).toHaveValue("360");
  await expectSize(360, 640);
  await width.fill("500");
  await width.press("Enter");
  await expectSize(500, 640);
  // The keys typed in a field are neither shortcuts nor links of the prototype.
  await button(dialog, "Entrar. Ir para Dashboard").click();
  for (const key of ["r", "k", "Backspace", "ArrowLeft"]) await height.press(key);
  await expect(heading(page, "Dashboard")).toBeVisible();
  await stage.press("k");
  await expect(heading(page, "Extrato")).toBeVisible();
  await stage.press("r");
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await device.selectOption("");
  await expect(viewport).toHaveCount(0);
  await expect(orientation).toHaveCount(0);
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("an overlay opened by a timer leaves the focus in the size being typed", async ({ page }) => {
  await page.evaluate(() => {
    const [login] = window.prototypeDocument.pages[0].children;
    login.interactions = [{ ...login.children[0].interactions[0], id: "later", trigger: "AFTER_TIMEOUT", timeoutMs: 1500, action: "OVERLAY", destinationId: "confirm" }];
  });
  await button(page, "Remover fluxo").click(); // reloads the document from the simulated backend
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Dispositivo").selectOption("custom");
  const width = dialog.getByLabel("Largura");
  await width.fill("50");
  await expect(dialog.getByRole("dialog", { name: "Confirmação" })).toBeVisible();
  await expect(width).toBeFocused();
  await width.pressSequentially("0");
  await expect(width).toHaveValue("500");
});

test("an overlay opened by a timer leaves the focus in the lists of the bar", async ({ page }) => {
  await page.evaluate(() => {
    const [login] = window.prototypeDocument.pages[0].children;
    login.interactions = [{ ...login.children[0].interactions[0], id: "later", trigger: "AFTER_TIMEOUT", timeoutMs: 1500, action: "OVERLAY", destinationId: "confirm" }];
  });
  await button(page, "Remover fluxo").click(); // reloads the document from the simulated backend
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Dispositivo").selectOption("phone");
  const orientation = dialog.getByLabel("Orientação");
  await orientation.focus();
  await expect(dialog.getByRole("dialog", { name: "Confirmação" })).toBeVisible();
  await expect(orientation).toBeFocused();
});

test("the pinned preview switches flows and shows warnings only when there are any", async ({ page }) => {
  await button(page, "Reproduzir").click();
  await button(player(page), "Fixar prévia").click();
  const panel = preview(page);
  const flow = panel.getByLabel("Fluxo", { exact: true });
  const warnings = panel.getByRole("button", { name: /de compatibilidade$/ });
  await expect(panel.getByRole("heading", { name: "Tela de Login" })).toBeVisible();
  await expect(flow).toHaveCount(0);
  await expect(warnings).toHaveCount(0);

  await page.evaluate(() => {
    window.prototypeDocument.pages[0].children[5].children[1].interactions = [
      { id: "broken", trigger: "ON_CLICK", action: "NAVIGATE", destinationId: "deleted", transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC" },
    ];
  });
  await layer(page, "Extrato").click();
  await button(page, "Iniciar fluxo aqui").click();
  await expect(warnings).toHaveCount(0);
  await flow.selectOption({ label: "Fluxo 2" });
  await expect(panel.getByRole("heading", { name: "Extrato" })).toBeVisible();
  await expect(warnings).toHaveAccessibleName("1 aviso de compatibilidade");
  await expect(warnings).toHaveAttribute("aria-expanded", "false");
  await review(page, "pinned-flows");
  await warnings.click();
  await expect(warnings).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByRole("listitem")).toHaveText("Ajuda · Ligação 1. A tela de destino não foi encontrada nesta página.");
  await review(page, "pinned-warnings");
  await flow.selectOption({ label: "Transferência" });
  await expect(panel.getByRole("heading", { name: "Tela de Login" })).toBeVisible();
  await expect(panel.getByRole("listitem")).toHaveCount(0);
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("scroll to reveals a layer inside an offscreen scrolling frame", async ({ page }) => {
  await page.evaluate(() => {
    const [screen] = window.prototypeDocument.pages[0].children;
    screen.height = 2000;
    const [enter] = screen.children;
    const anchor = { ...enter, id: "anchor", x: 0, y: 500, children: [], interactions: [] };
    screen.children.push({ ...anchor, id: "list", y: 1100, height: 200, scrollDirection: "VERTICAL",
      clipsContent: true, children: [anchor, { ...anchor, id: "end", y: 844 }] });
    Object.assign(enter.interactions[0], { action: "SCROLL_TO", destinationId: anchor.id,
      source: { actions: [{ extraScrollOffset: { x: 0, y: -50 } }] } });
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Dispositivo").selectOption("phone");
  await dialog.getByRole("button", { name: /^Entrar\./ }).click();
  await expect(dialog.locator('[data-fig-layer="anchor"]')).toBeInViewport({ ratio: 0.99 });
  await expect.poll(() => dialog.locator('[data-prototype-scroll="list"]').evaluate((el) => el.scrollTop)).toBe(450);
});

// A fixed overlay has nothing to scroll, so only the backdrop keeps the action away from the base.
for (const kind of ["scrolling", "fixed"]) test(`scroll to inside a ${kind} overlay reveals the layer and keeps the base still`, async ({ page }) => {
  await page.evaluate((scrolls) => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    login.height = 2000;
    login.children[0].interactions[0].action = "OVERLAY";
    const [go] = dashboard.children;
    const anchor = { ...go, id: "anchor", x: 0, y: 500, children: [], interactions: [] };
    const list = !scrolls ? { ...anchor, y: 300 } : { ...anchor, id: "list", y: 1100, height: 200, scrollDirection: "VERTICAL", clipsContent: true,
      children: [anchor, { ...anchor, id: "end", y: 844 }] };
    Object.assign(dashboard, { height: 500, scrollDirection: scrolls ? "VERTICAL" : "NONE",
      children: [go, list, ...(scrolls ? [{ ...anchor, id: "tail", y: 1400 }] : [])] });
    Object.assign(go.interactions[0], { action: "SCROLL_TO", destinationId: anchor.id, transition: "INSTANT_TRANSITION" });
  }, kind === "scrolling");
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  // Without a device, the stage scrolls the base, and the overlay is inside it.
  await dialog.getByLabel("Escala").selectOption("actual");
  await dialog.getByRole("button", { name: /^Entrar\./ }).click();
  const overlay = dialog.getByRole("dialog", { name: "Dashboard" });
  await overlay.getByRole("button", { name: /^Transferir\./ }).click();
  await expect(overlay.locator('[data-fig-layer="anchor"]')).toBeInViewport({ ratio: 0.99 });
  expect(await dialog.locator("[data-prototype-stage]").evaluate((el) => el.scrollTop)).toBe(0);
});

test("scroll to waits for the device layout and keeps editor coordinates intact", async ({ page }) => {
  await page.evaluate(() => {
    const [screen] = window.prototypeDocument.pages[0].children;
    screen.height = 2400;
    screen.autoLayout = { mode: "VERTICAL", spacing: 12, paddingLeft: 0, paddingTop: 0, paddingRight: 0, paddingBottom: 0,
      primarySizing: "FIXED", counterSizing: "FIXED", primaryAlign: "MIN", counterAlign: "MIN", wrap: false };
    screen.children.push({ ...screen.children[0], id: "destination", y: 800, name: "Seção", children: [], interactions: [] });
    Object.assign(screen.children[0].interactions[0], { action: "SCROLL_TO", destinationId: "destination" });
    window.mockPresentationLayout = (layers) => new Promise((resolve) => {
      window.finishLayout = () => resolve(layers.map(({ x, y, width, height }, index) => [x, index === 3 ? 1200 : y, width, height]));
    });
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Escala").selectOption("actual");
  await dialog.getByLabel("Dispositivo").selectOption("phone");
  await page.waitForFunction(() => !!window.finishLayout);
  await dialog.getByRole("button", { name: /^Entrar\./ }).click();
  await page.evaluate(() => window.finishLayout());
  await expect.poll(() => dialog.locator("[data-device-scroll]").evaluate((element) => element.scrollTop)).toBe(1200);
  expect(await page.evaluate(() => window.prototypeDocument.pages[0].children[0].children[1].y)).toBe(800);
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("the panel and the player are available in the dark theme", async ({ page }) => {
  await button(page, "Ativar modo escuro").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Entrar").click();
  await review(page, "panel");
  await button(page, "Reproduzir").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await review(page, "player");
  await button(player(page), "Fixar prévia").click();
  await review(page, "pinned");
  await page.keyboard.press("Escape");
  await expect(preview(page)).toBeHidden();
  await expect(button(page, "Reproduzir")).toBeFocused();
});

test("hotspots work with the keyboard and a miss reveals them", async ({ page }) => {
  await button(page, "Reproduzir").click();
  const enter = button(player(page), "Entrar. Ir para Dashboard");
  const box = await enter.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height + 120);
  await expect(player(page).locator("[data-reveal]")).toHaveCount(1);
  await expect(player(page).locator("[data-reveal]")).toHaveCount(0);
  await enter.focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Dashboard")).toBeVisible();
});

test("the leaving screen cannot be clicked during a transition and is removed after it", async ({ page }) => {
  await page.evaluate(() => { window.prototypeDocument.pages[0].children[1].children[0].interactions[0].durationMs = 1500; });
  await button(page, "Adicionar ligação").click(); // reloads the document from the simulated backend
  await button(page, "Reproduzir").click();
  await button(player(page), "Entrar. Ir para Dashboard").click();
  await button(player(page), "Transferir. Ir para Transferências").click();
  await expect(heading(page, "Transferências")).toBeVisible();
  const leaving = player(page).locator('[data-fig-layer="dashboard"]');
  await expect(leaving).toHaveCount(1);
  await expect(button(player(page), "Transferir. Ir para Transferências")).toHaveCount(0);
  await expect(leaving).toHaveCount(0);
});

test("creates, edits and removes a link", async ({ page }) => {
  await layer(page, "Extrato").click();
  await button(page, "Adicionar ligação").click();
  expect(await lastPatch(page)).toMatchObject({
    op: "update_node", nodeId: "statement",
    patch: { interactions: [{ id: "", trigger: "ON_CLICK", action: "NAVIGATE", destinationId: "login", transition: "INSTANT_TRANSITION" }] },
  });
  const item = page.getByRole("group", { name: "Ligação 1" });
  await item.getByLabel("Destino").selectOption({ label: "Confirmação" });
  await item.getByLabel("Transição").selectOption({ label: "Empurrar da direita" });
  await item.getByLabel("Duração (ms)").fill("450");
  await item.getByLabel("Duração (ms)").press("Enter");
  await expect(item.getByLabel("Duração (ms)")).toHaveValue("450");
  await review(page, "panel");
  expect((await lastPatch(page)).patch.interactions[0]).toMatchObject({
    id: "statement-0", destinationId: "confirm", transition: "PUSH_FROM_RIGHT", durationMs: 450,
  });
  const action = item.getByRole("combobox", { name: "Ação", exact: true });
  await action.selectOption("OVERLAY");
  expect((await lastPatch(page)).patch.interactions[0]).toMatchObject({ action: "OVERLAY", destinationId: "confirm" });
  await action.selectOption("CLOSE");
  expect((await lastPatch(page)).patch.interactions[0]).toMatchObject({ action: "CLOSE", destinationId: null });
  await action.selectOption({ label: "Voltar" });
  expect((await lastPatch(page)).patch.interactions[0]).toMatchObject({ action: "BACK", destinationId: null });
  await expect(item.getByLabel("Destino")).toHaveCount(0);
  await button(item, "Remover ligação").click();
  expect((await lastPatch(page)).patch.interactions).toEqual([]);
  await expect(item).toHaveCount(0);
});

const edges = (page) => page.locator("[data-edge]");
const outline = (page, id) => page.locator(`[data-screen-outline="${id}"]`);
const connector = (page) => button(page, "Criar ligação: arraste até outra tela");
const requests = (page) => page.evaluate(() => window.editorRequests.length);

async function middle(locator) {
  const { x, y, width, height } = await locator.boundingBox();
  return [x + width / 2, y + height / 2];
}

/** Leaves the button of the mouse down over the middle of `target`. */
async function dragTo(page, handle, target) {
  await page.mouse.move(...await middle(handle));
  await page.mouse.down();
  await page.mouse.move(...await middle(target), { steps: 5 });
}

/** Every screen of the page fits in the Canvas, around the first one. */
async function showPage(page) {
  await page.evaluate(() => {
    const places = [[0, 0], [470, 0], [470, 800], [0, 800], [-470, 800], [-470, 0]];
    window.prototypeDocument.pages[0].children.forEach((screen, index) => { [screen.x, screen.y] = places[index]; });
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await page.getByRole("button", { name: /^Ajustar frame/ }).focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press("-");
  await twoFrames(page);
}

/** A point of the line of an edge. `at` goes from 0, in the layer, to 1, in the destination. */
const pointOn = (edge, at) => edge.locator("path").first().evaluate((path, at) => {
  const { x, y } = path.getPointAtLength(path.getTotalLength() * at).matrixTransform(path.getScreenCTM());
  return [x, y];
}, at);

/** Drags from a point and says how far `moved` went. */
async function dragFrom(page, [x, y], moved, options) {
  // On Linux, the middle button also pastes the selection of the system.
  await page.evaluate(() => window.addEventListener("paste", (event) => event.stopImmediatePropagation(), { capture: true, once: true }));
  const before = await moved.boundingBox();
  await page.mouse.move(x, y);
  await page.mouse.down(options);
  await page.mouse.move(x + 30, y + 20, { steps: 3 });
  await page.mouse.up(options);
  await twoFrames(page);
  const after = await moved.boundingBox();
  return [Math.round(after.x - before.x), Math.round(after.y - before.y)];
}

test("the canvas shows the links and the flows of the page, and only in the prototype page", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard, transfer, confirm, done, statement] = window.prototypeDocument.pages[0].children;
    statement.flowStart = { name: "Consulta", description: "", position: '"' };
    Object.assign(dashboard.children[0].interactions[0], { action: "OVERLAY" });
    transfer.children[0].interactions[0].inherited = true;
    confirm.children[0].interactions[0].destinationId = "deleted";
    done.children[0].interactions[0].destinationId = "deleted";
    login.children.push({ ...login.children[0], id: "end", name: "Rodapé", y: 600, interactions: [] });
    login.children[0].interactions.push({ ...login.children[0].interactions[0], id: "scroll", action: "SCROLL_TO", destinationId: "end" });
  });
  await showPage(page);
  await expect(edges(page).locator("title")).toHaveText([
    "Transferir. Abrir overlay Transferências", "Ver extrato. Ir para Extrato", "Continuar. Ir para Confirmação (herdada do componente)",
    "Confirmar. Ir para uma tela. Destino não encontrado", "Ir ao início. Ir para uma tela. Destino não encontrado",
    "Entrar. Ir para Dashboard", "Entrar. Rolar até Rodapé", // the selected screen comes last, over the others
  ]);
  // The kinds differ by their marks and dashes, not only by the color.
  const shape = (name) => edges(page).filter({ hasText: name }).evaluate((edge) => [edge.querySelector("[data-mark]").dataset.mark, !!edge.querySelector("[stroke-dasharray]")]);
  expect(await shape("Transferir.")).toEqual(["OVERLAY", false]);
  expect(await shape("Ver extrato.")).toEqual(["NAVIGATE", false]);
  expect(await shape("Rolar até")).toEqual(["SCROLL_TO", false]);
  expect(await shape("Continuar.")).toEqual(["NAVIGATE", true]);
  expect(await shape("Confirmar.")).toEqual(["broken", false]);
  await expect(edges(page).and(page.locator("[data-active]")).locator("title")).toHaveText([/^Entrar/, /^Entrar/]);
  await review(page, "canvas-links");

  await button(page, "Reproduzir fluxo Consulta").click();
  await expect(heading(page, "Extrato")).toBeVisible();
  await page.keyboard.press("Escape");
  await button(page, "Reproduzir fluxo Transferência").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await requests(page)).toBe(0);

  await openDesigner(page, "canvas");
  await expect(page.getByRole("toolbar", { name: "Ferramentas do Canvas" })).toBeVisible();
  await expect(edges(page)).toHaveCount(0);
  await expect(page.locator("[data-screen-outline]")).toHaveCount(0);
  await expect(connector(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Reproduzir fluxo/ })).toHaveCount(0);
});

test("a line says what it does under the pointer, and the canvas keeps every gesture over it", async ({ page }) => {
  await page.evaluate(() => {
    const [login] = window.prototypeDocument.pages[0].children;
    const [enter] = login.children;
    const plain = (id, name, y) => ({ ...enter, id, name, y, interactions: [], children: [] });
    login.children = [{ ...enter, interactions: [{ ...enter.interactions[0], action: "SCROLL_TO", destinationId: "end" }] }, plain("middle", "Meio", 340), plain("end", "Rodapé", 600)];
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Rodapé").click();
  const line = edges(page).filter({ hasText: "Entrar. Rolar até Rodapé" });
  await expect(line).not.toHaveAttribute("data-active");
  const color = () => line.locator("path").nth(1).evaluate((path) => getComputedStyle(path).stroke);
  const faint = await color();
  await page.mouse.move(...await pointOn(line, 0.2)); // over the screen, between two layers
  await expect.poll(color).not.toBe(faint);
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest("[data-edge]")?.querySelector("title").textContent, await pointOn(line, 0.2)))
    .toBe("Entrar. Rolar até Rodapé");
  await review(page, "canvas-hover");

  // The line crosses the layer in the middle, which is what a click there means.
  await page.mouse.click(...await pointOn(line, 0.5));
  await expect(page.getByRole("heading", { name: "Meio" })).toBeVisible();
  const screen = outline(page, "login");
  await page.mouse.move(...await pointOn(line, 0.5));
  expect(await dragFrom(page, await pointOn(line, 0.5), screen)).toEqual([0, 0]);
  expect(await requests(page)).toBe(1);
  expect(await lastPatch(page)).toMatchObject({ op: "move_nodes", moves: [{ nodeId: "middle" }] });

  expect(await dragFrom(page, await pointOn(line, 0.2), screen, { button: "middle" })).toEqual([30, 20]);
  const { y } = await screen.boundingBox();
  await page.mouse.wheel(0, 40);
  await expect.poll(async () => Math.round((await screen.boundingBox()).y - y)).toBe(-40);
  await page.keyboard.press("h");
  expect(await dragFrom(page, await pointOn(line, 0.2), screen)).toEqual([30, 20]);
  expect(await requests(page)).toBe(1);
});

test("the badges and the names let the canvas pan, and never cover the open screen", async ({ page }) => {
  await page.evaluate(() => {
    const [, , , confirm, , statement] = window.prototypeDocument.pages[0].children;
    confirm.flowStart = { name: "Comprovante", description: "", position: '"' };
    statement.flowStart = { name: "Consulta", description: "", position: "#" };
  });
  await showPage(page);
  const screen = outline(page, "login");
  const names = ["Reproduzir fluxo Consulta", "Abrir a tela Extrato"];
  for (const name of names) expect(await dragFrom(page, await middle(button(page, name)), screen, { button: "middle" })).toEqual([30, 20]);
  await page.keyboard.press("h");
  for (const name of names) expect(await dragFrom(page, await middle(button(page, name)), screen)).toEqual([30, 20]);
  await expect(player(page)).toHaveCount(0);
  await expect(outline(page, "login").getByRole("button", { name: /^Abrir a tela/ })).toHaveCount(0);
  await page.keyboard.press("v");
  // **Layers** opens any screen with the keyboard, so the names are not stops of Tab.
  await expect(button(page, "Abrir a tela Extrato")).toHaveAttribute("tabindex", "-1");

  // There is room above this screen, and not above the one right below the open screen and its size.
  const box = (locator) => locator.boundingBox();
  const above = await box(button(page, "Reproduzir fluxo Consulta"));
  expect(above.y + above.height).toBeLessThan((await box(outline(page, "statement"))).y);
  const size = await box(page.getByText("390 × 700", { exact: true }));
  const own = await box(outline(page, "confirm"));
  for (const name of ["Reproduzir fluxo Comprovante", "Abrir a tela Confirmação"]) {
    const { x, y } = await box(button(page, name));
    expect(y).toBeGreaterThanOrEqual(Math.max(own.y, size.y + size.height));
    expect(x).toBeGreaterThanOrEqual(own.x);
  }
  await review(page, "canvas-badges");
});

test("a badge hides instead of covering another screen of the open section", async ({ page }) => {
  await page.evaluate(() => {
    const [telas] = window.prototypeDocument.pages;
    const [login, , , , done] = telas.children;
    done.flowStart = { name: "Comprovante", description: "", position: '"' };
    Object.assign(done, { x: 0, y: 780 });
    telas.children = [{ ...login, id: "section", name: "Seção", nodeType: "SECTION", flowStart: undefined, width: 390, height: 1480, children: [login, done] }];
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await expect(button(page, "Reproduzir fluxo Transferência")).toBeVisible();
  await expect(outline(page, "done")).toHaveCount(1);
  await expect(button(page, "Reproduzir fluxo Comprovante")).toHaveCount(0);
  await page.getByRole("button", { name: /^Ajustar frame/ }).focus();
  for (let i = 0; i < 9; i++) await page.keyboard.press("+");
  await page.mouse.move(...await middle(page.getByRole("toolbar", { name: "Ferramentas do Canvas" })));
  await expect(button(page, "Reproduzir fluxo Comprovante")).toBeVisible();
});

test("the badges and the names stay over the lines, and a name only needs its own room", async ({ page }) => {
  /** Changes screens of the page, and the Canvas shows them. */
  const change = async (screens) => {
    await page.evaluate((screens) => {
      for (const screen of window.prototypeDocument.pages[0].children) Object.assign(screen, screens[screen.id]);
      window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
    }, screens);
    await twoFrames(page);
  };
  await showPage(page);
  const zoom = (await outline(page, "login").boundingBox()).width / 390;
  const line = edges(page).filter({ hasText: "Entrar. Ir para Dashboard" });
  const [flow, name] = [button(page, "Reproduzir fluxo Consulta"), button(page, "Abrir a tela Extrato")];
  let [x, y] = [600, 400];
  await change({ dashboard: { x: 1100 }, statement: { x, y, flowStart: { name: "Consulta", description: "", position: "#" } } });
  for (const item of [flow, name]) {
    const [at, now] = [await pointOn(line, 0.5), await middle(item)];
    [x, y] = [x + (at[0] - now[0]) / zoom, y + (at[1] - now[1]) / zoom];
    await change({ statement: { x, y } });
    if (item === flow) await review(page, "canvas-crossing");
    await page.mouse.click(...await pointOn(line, 0.5));
    if (item === name) break;
    await expect(heading(page, "Extrato")).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await expect(page.getByRole("heading", { name: "Extrato" })).toBeVisible();

  // A name is never wider than its screen, so it stays above this one, beside the open screen.
  await change({ login: { flowStart: undefined }, statement: { x: 0, y: 0 }, confirm: { x: -200, y: 300, width: 150 } });
  const [above, own] = [await button(page, "Abrir a tela Confirmação").boundingBox(), await outline(page, "confirm").boundingBox()];
  expect(above.y + above.height).toBeLessThanOrEqual(own.y);
});

test("a badge never covers the open section", async ({ page }) => {
  await page.evaluate(() => {
    const [telas] = window.prototypeDocument.pages;
    const [login, , , confirm] = telas.children;
    confirm.flowStart = { name: "Comprovante", description: "", position: '"' };
    Object.assign(confirm, { x: 0, y: 1500 });
    telas.children = [{ ...login, id: "section", name: "Seção", nodeType: "SECTION", flowStart: undefined, width: 390, height: 1480, children: [login] }, confirm];
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await page.getByRole("button", { name: /^Ajustar frame/ }).focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("-");
  await twoFrames(page);
  const { y } = await outline(page, "confirm").boundingBox();
  expect((await button(page, "Reproduzir fluxo Comprovante").boundingBox()).y).toBeGreaterThanOrEqual(y);
  await expect(button(page, "Reproduzir fluxo Transferência")).toBeVisible();
});

test("dragging from a layer to a screen creates one link, with one step to undo", async ({ page }) => {
  await showPage(page);
  await button(page, "Abrir a tela Extrato").click();
  await expect(page.getByRole("heading", { name: "Extrato" })).toBeVisible();
  await button(page, "Expandir Extrato").click();
  await layer(page, "Ajuda").click();
  await showPage(page);
  await dragTo(page, connector(page), outline(page, "confirm"));
  const target = page.locator("[data-target]");
  await expect(target).toHaveAttribute("data-target", "confirm");
  // The wheel moves the page under the pointer, to reach a screen that is out of sight.
  const rows = (await outline(page, "confirm").boundingBox()).y - (await outline(page, "login").boundingBox()).y;
  await page.mouse.wheel(0, -rows);
  await expect(target).toHaveAttribute("data-target", "login");
  await page.mouse.wheel(0, rows);
  await expect(target).toHaveAttribute("data-target", "confirm");
  await review(page, "canvas-drag");
  expect(await requests(page)).toBe(0);
  await page.mouse.up();
  const item = page.getByRole("group", { name: "Ligação 1" });
  await expect(item.getByLabel("Destino")).toHaveValue("confirm");
  expect(await requests(page)).toBe(1);
  expect(await lastPatch(page)).toEqual({ op: "update_node", nodeId: "statement-1", patch: { interactions: [
    { id: "", trigger: "ON_CLICK", action: "NAVIGATE", destinationId: "confirm", transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC", inherited: false }] } });
  await expect(edges(page).filter({ hasText: "Ajuda. Ir para Confirmação" })).toHaveCount(1);

  await page.keyboard.press("ControlOrMeta+z");
  await expect(item).toHaveCount(0);
  await expect(edges(page).filter({ hasText: "Ajuda." })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(item.getByLabel("Destino")).toHaveValue("confirm");
  await expect(edges(page).filter({ hasText: "Ajuda. Ir para Confirmação" })).toHaveCount(1);
});

test("Escape, a click and a drop outside a screen cancel the connection", async ({ page }) => {
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Entrar").click();
  await showPage(page);
  await expect(edges(page)).toHaveCount(6);
  const draft = page.locator("[data-draft]");
  await dragTo(page, connector(page), outline(page, "transfer"));
  await expect(draft).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(draft).toHaveCount(0);
  await expect(page.locator("[data-target]")).toHaveCount(0);
  await page.mouse.up();
  await expect(page.getByRole("heading", { name: "Entrar" })).toBeVisible(); // the Canvas did not take the key

  await connector(page).click();
  await dragTo(page, connector(page), outline(page, "transfer"));
  const { x, y } = await outline(page, "statement").boundingBox();
  await page.mouse.move(x - 20, y + 40); // beside every screen
  await expect(draft).toHaveCount(1);
  await expect(page.locator("[data-target]")).toHaveCount(0);
  await page.mouse.up();
  await expect(draft).toHaveCount(0);
  // The end of a link that is dropped where it already was changes nothing.
  await dragTo(page, page.getByRole("button", { name: /^Destino da ligação de Entrar/ }), outline(page, "dashboard"));
  await page.mouse.up();
  await expect(edges(page)).toHaveCount(6);
  expect(await requests(page)).toBe(0);

  // The document can change in the middle, and the layer may not be there anymore.
  await dragTo(page, connector(page), outline(page, "transfer"));
  await page.evaluate(() => {
    window.prototypeDocument.pages[0].children[0].children = [];
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await expect(draft).toHaveCount(0);
  await page.mouse.up();
  expect(await requests(page)).toBe(0);
});

test("dragging the end of a link changes only its destination, and an inherited one becomes own", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard, transfer] = window.prototypeDocument.pages[0].children;
    [dashboard.id, transfer.id] = ["1:2", "1:3"]; // a list of actions only holds the IDs of a real file
    const go = (localID, extra) => ({ connectionType: "INTERNAL_NODE", navigationType: "NAVIGATE", transitionNodeID: { sessionID: 1, localID }, future: [localID], ...extra });
    window.actions = [go(3, { navigationType: "OVERLAY" }), { connectionType: "CONDITIONAL", unknown: 1, conditionalActions: [{ actions: [go(2)] }, { actions: [{ connectionType: "BACK" }] }] }];
    login.children[0].interactions = [
      { ...login.children[0].interactions[0], id: "own", inherited: true, destinationId: "1:3" },
      { ...login.children[0].interactions[0], id: "list", inherited: true, action: "MULTIPLE", destinationId: null, source: { event: { interactionType: "ON_CLICK" }, keep: 1, actions: window.actions } },
    ];
  });
  await showPage(page);
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Entrar").click();
  const end = (name) => page.getByRole("button", { name: `Destino da ligação de Entrar: ${name}`, exact: true });
  await expect(end("Transferências")).toHaveCount(2);
  await dragTo(page, end("Dashboard"), outline(page, "1:3"));
  await page.mouse.up();
  await expect(end("Dashboard")).toHaveCount(0);
  expect(await requests(page)).toBe(1);
  const { interactions } = (await lastPatch(page)).patch;
  expect(interactions.map((link) => [link.id, link.inherited, link.destinationId])).toEqual([["own", false, "1:3"], ["list", false, null]]);
  const expected = await page.evaluate(() => window.actions);
  expected[1].conditionalActions[0].actions[0].transitionNodeID.localID = 3;
  expect(interactions[1].source).toEqual({ event: { interactionType: "ON_CLICK" }, keep: 1, actions: expected });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(end("Dashboard")).toHaveCount(1);

  await dragTo(page, end("Transferências").first(), outline(page, "1:2"));
  await page.mouse.up();
  await expect(end("Dashboard")).toHaveCount(2);
  expect((await lastPatch(page)).patch.interactions[0]).toMatchObject({ id: "own", destinationId: "1:2", inherited: false });
});

test("a link that the panel only keeps has a line, but no end to drag", async ({ page }) => {
  await page.evaluate(() => {
    const [go] = window.prototypeDocument.pages[0].children[0].children[0].interactions;
    window.prototypeDocument.pages[0].children[0].children[0].interactions = [go,
      { ...go, id: "key", trigger: "ON_KEY_DOWN", keyCodes: [75], destinationId: "transfer" }, { ...go, id: "hover", trigger: "ON_HOVER", action: "OVERLAY", destinationId: "confirm" }];
  });
  await showPage(page);
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Entrar").click();
  await expect(edges(page).filter({ hasText: "Entrar." })).toHaveCount(3);
  await expect(page.getByText(/^Criada no Figma\./)).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^Destino da ligação de Entrar/ })).toHaveCount(1);
});

test("the end of a scroll stops at an instance, and not at one of its layers", async ({ page }) => {
  await page.evaluate(() => {
    const [login] = window.prototypeDocument.pages[0].children;
    const [enter] = login.children;
    const plain = (id, name, y, fields) => ({ ...enter, id, name, y, interactions: [], children: [], ...fields });
    login.children = [{ ...enter, interactions: [{ ...enter.interactions[0], action: "SCROLL_TO", destinationId: "end" }] },
      plain("card", "Cartão", 340, { nodeType: "INSTANCE", children: [plain("20000000:1", "Parte", 0, { x: 0 })] }), plain("end", "Rodapé", 560)];
    window.emitWorkspaceUpdate({ documents: [window.prototypeDocument] });
  });
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Cartão").click();
  const [x, y] = await middle(page.getByText("310 × 56", { exact: true }));
  await layer(page, "Entrar").click();
  await expect(page.getByLabel("Destino").locator("option")).not.toContainText(["Parte"]);
  await page.mouse.move(...await middle(button(page, "Destino da ligação de Entrar: Rodapé")));
  await page.mouse.down();
  await page.mouse.move(x, y - 30, { steps: 4 });
  await expect(page.locator("[data-target]")).toHaveAttribute("data-target", "card");
  await page.mouse.up();
  expect(await requests(page)).toBe(1);
  expect((await lastPatch(page)).patch.interactions[0]).toMatchObject({ action: "SCROLL_TO", destinationId: "card" });
});

test("losing the pointer ends the connection, and another pointer does not touch it", async ({ page }) => {
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Entrar").click();
  await showPage(page);
  const draft = page.locator("[data-draft]");
  await dragTo(page, connector(page), outline(page, "transfer"));
  const line = await draft.getAttribute("d");
  const [x, y] = await middle(outline(page, "confirm"));
  await page.locator("[data-prototype-links]").evaluate((element, [clientX, clientY]) => {
    for (const type of ["pointermove", "pointerup", "pointercancel", "lostpointercapture"]) {
      element.dispatchEvent(new PointerEvent(type, { pointerId: 77, bubbles: true, clientX, clientY }));
    }
  }, [x, y]);
  await twoFrames(page);
  await expect(draft).toHaveAttribute("d", line);
  // The system can take the pointer away without a pointerup.
  await page.locator("[data-prototype-links]").evaluate((element) => element.releasePointerCapture(1));
  await page.mouse.move(x, y);
  await expect(draft).toHaveCount(0);
  await page.mouse.up();
  expect(await requests(page)).toBe(0);
});

test("a page with too many links draws the ones of the selection and says that others are missing", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    const [transfer] = dashboard.children;
    dashboard.children = Array.from({ length: 300 }, (_, i) => ({ ...transfer, id: `many-${i}`, name: `Item ${i}`, y: i * 2, height: 2 }));
    login.children[0].name = "Escolhida";
  });
  await showPage(page);
  await expect(edges(page)).toHaveCount(200);
  await expect(edges(page).filter({ hasText: "Escolhida." })).toHaveCount(1);
  await expect(page.getByText(/^Mostrando 200 de 30\d ligações/)).toBeVisible();
});

test("edits how a screen opens as an overlay, for every link that opens it", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard, , , , statement] = window.prototypeDocument.pages[0].children;
    Object.assign(login.children[0].interactions[0], { action: "OVERLAY" });
    dashboard.height = 300;
    dashboard.overlayBackgroundAppearance = { backgroundType: "NONE", keep: 1 };
    // The other link opens it inside a condition.
    statement.children[1].interactions = [{ ...login.children[0].interactions[0], id: "nested", action: "CONDITIONAL", destinationId: null, source: {
      actions: [{ connectionType: "CONDITIONAL", conditionalActions: [{ actions: [
        { connectionType: "INTERNAL_NODE", navigationType: "OVERLAY", transitionNodeID: { sessionID: 1, localID: 2 } }] }] }] } }];
    const rename = (node) => { if (node.id === "dashboard") node.id = "1:2"; };
    [dashboard].forEach(rename);
    login.children[0].interactions[0].destinationId = "1:2";
  });
  await button(page, "Remover fluxo").click();
  await expect(page.getByRole("region", { name: "Overlay" })).toHaveCount(0);
  await layer(page, "Dashboard").click();
  const section = page.getByRole("region", { name: "Overlay" });
  await expect(section).toContainText("A mudança vale para as 2 ligações que abrem esta tela");
  await expect(section.getByRole("listitem")).toHaveText(["Entrar", "Ajuda"]);
  await expect(section.getByLabel("Posição")).toHaveValue("CENTER");
  await section.getByLabel("Posição").selectOption({ label: "Embaixo, no centro" });
  expect((await lastPatch(page)).patch).toEqual({ overlayPositionType: "BOTTOM_CENTER" });
  await section.getByLabel("Fechar ao clicar fora").check();
  expect((await lastPatch(page)).patch).toEqual({ overlayBackgroundInteraction: "CLOSE_ON_CLICK_OUTSIDE" });
  await expect(section.getByLabel("Cor do fundo")).toHaveCount(0);
  await section.getByRole("combobox", { name: "Fundo", exact: true }).selectOption({ label: "Cor" });
  expect((await lastPatch(page)).patch).toEqual({ overlayBackgroundAppearance: {
    keep: 1, backgroundType: "SOLID_COLOR", backgroundColor: { r: 0, g: 0, b: 0, a: 0.25 } } });
  await section.getByLabel("Cor do fundo").fill("#ff0000");
  const opacity = section.getByLabel("Opacidade (%)");
  await opacity.fill("150");
  await opacity.press("Enter");
  await expect(opacity).toHaveValue("100");
  await opacity.fill("50");
  await opacity.press("Enter");
  expect((await lastPatch(page)).patch).toEqual({ overlayBackgroundAppearance: {
    keep: 1, backgroundType: "SOLID_COLOR", backgroundColor: { r: 1, g: 0, b: 0, a: 0.5 } } });
  await review(page, "overlay-settings");

  await section.getByRole("button", { name: "Entrar" }).click();
  await expect(section).toHaveCount(0);
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByRole("button", { name: /^Entrar\./ }).click();
  const backdrop = dialog.locator("[data-overlay-backdrop]");
  await expect(backdrop).toHaveCSS("background-color", "rgba(255, 0, 0, 0.5)");
  const bottom = (locator) => locator.evaluate((element) => element.getBoundingClientRect().bottom);
  await expect.poll(async () => await bottom(dialog.getByRole("dialog")) - await bottom(backdrop)).toBeCloseTo(0, 0);
  await backdrop.click({ position: { x: 10, y: 10 } });
  await expect(backdrop).toHaveCount(0);
});

test("a link that goes back or closes an overlay can also take the current rule", async ({ page }) => {
  await page.evaluate(() => {
    const [enter] = window.prototypeDocument.pages[0].children[0].children;
    const older = (id, action) => ({ ...enter.interactions[0], id, action, destinationId: null, source: { actions: [{ connectionType: action }] } });
    enter.interactions = [older("back", "BACK"), older("close", "CLOSE")];
  });
  await button(page, "Remover fluxo").click(); // reloads the document from the simulated backend
  await button(page, "Expandir Tela de Login").click();
  await layer(page, "Entrar").click();
  for (const index of [0, 1]) {
    const update = button(page.getByRole("group", { name: `Ligação ${index + 1}` }), "Usar a regra atual");
    await update.click();
    expect((await lastPatch(page)).patch.interactions[index].source.stateManagementVersion).toBe(1);
    await expect(update).toHaveCount(0);
  }
});

test("edits how frames scroll and the options of each link", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    const [enter] = login.children;
    login.children.push({ ...enter, id: "list", name: "Lista", y: 200, height: 200, interactions: [], children: [
      { ...enter, id: "header", name: "Cabeçalho", x: 0, y: 0, height: 40, interactions: [], children: [] },
      { ...enter, id: "end", name: "Fim", x: 0, y: 500, interactions: [], children: [] },
    ] });
    dashboard.overlayPositionType = "MANUAL";
    dashboard.height = 300;
    const source = { event: { interactionType: "ON_CLICK" }, custom: 1, actions: [{ connectionType: "INTERNAL_NODE", unknown: [1], transitionResetScrollPosition: false,
      overlayRelativePosition: { x: 12.300000190734863, y: 0 } }] };
    enter.interactions = [{ ...enter.interactions[0], source }];
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Expandir Tela de Login").click();
  const section = page.getByRole("region", { name: "Rolagem" });
  await expect(section.getByLabel("Ao rolar")).toHaveCount(0); // the screen itself
  await layer(page, "Lista").click();
  await section.getByLabel("Direção").selectOption({ label: "Vertical" });
  expect(await lastPatch(page)).toMatchObject({ nodeId: "list", patch: { scrollDirection: "VERTICAL" } });
  await button(page, "Expandir Lista").click();
  await layer(page, "Cabeçalho").click();
  await expect(section.getByLabel("Ao rolar")).toHaveValue("SCROLLS");
  await section.getByLabel("Ao rolar").selectOption({ label: "Fica fixa" });
  expect(await lastPatch(page)).toMatchObject({ nodeId: "header", patch: { scrollBehavior: "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" } });
  await button(page, "Expandir Entrar").click();
  await layer(page, "Texto").click();
  await expect(section.getByLabel("Direção")).toHaveCount(0); // a text has no content to scroll

  await layer(page, "Entrar").click();
  const item = page.getByRole("group", { name: "Ligação 1" });
  const first = async () => (await lastPatch(page)).patch.interactions[0];
  const position = item.getByLabel("Rolagem da tela que abre");
  await expect(position).toHaveValue("top");
  await position.selectOption({ label: "Manter a posição desta tela" });
  const kept = { event: { interactionType: "ON_CLICK" }, custom: 1 };
  const action = { connectionType: "INTERNAL_NODE", unknown: [1], transitionResetScrollPosition: false, overlayRelativePosition: { x: 12.300000190734863, y: 0 } };
  expect((await first()).source).toEqual({ ...kept, actions: [{ ...action, transitionPreserveScroll: true }] });
  await position.selectOption({ label: "Começar no topo" });
  expect((await first()).source).toEqual({ ...kept, actions: [{ ...action, transitionPreserveScroll: false }] });
  // A link from before May 2023 stays as it is until the person asks for the current rule.
  await review(page, "older-rule");
  await button(item, "Usar a regra atual").click();
  expect((await first()).source).toEqual({ ...kept, stateManagementVersion: 1, actions: [{ ...action, transitionPreserveScroll: false }] });
  await expect(button(item, "Usar a regra atual")).toHaveCount(0);
  await expect(position).toHaveValue("last");
  await position.selectOption({ label: "Começar no topo" });
  expect((await first()).source.actions).toEqual([{ ...action, transitionPreserveScroll: false, transitionResetScrollPosition: true }]);

  await item.getByRole("combobox", { name: "Ação", exact: true }).selectOption("OVERLAY");
  await expect(position).toHaveCount(0);
  await expect(item.getByLabel("Deslocamento X")).toHaveValue("12.3"); // the file has 32-bit numbers
  await item.getByLabel("Deslocamento X").fill("12");
  await item.getByLabel("Deslocamento X").press("Enter");
  await item.getByLabel("Deslocamento Y").fill("-34");
  await item.getByLabel("Deslocamento Y").press("Enter");
  expect((await first()).source.actions[0]).toMatchObject({ unknown: [1], overlayRelativePosition: { x: 12, y: -34 } });
  await review(page, "link-options");
  const edits = await page.evaluate(() => window.editorRequests.length);
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Escala").selectOption("actual");
  const enter = dialog.getByRole("button", { name: /^Entrar\./ });
  await enter.click();
  const box = (locator) => locator.evaluate((element) => { const { left, top } = element.getBoundingClientRect(); return { left, top }; });
  const [source, overlay] = [await box(enter), await box(dialog.getByRole("dialog", { name: "Dashboard" }))];
  expect([overlay.left - source.left, overlay.top - source.top].map(Math.round)).toEqual([12, -34]);
  await button(dialog, "Fechar").click();

  await item.getByRole("combobox", { name: "Ação", exact: true }).selectOption("SCROLL_TO");
  await item.getByLabel("Deslocamento Y").fill("-20");
  await item.getByLabel("Deslocamento Y").press("Enter");
  expect((await first()).source.actions[0]).toMatchObject({ unknown: [1], extraScrollOffset: { x: 0, y: -20 } });
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(edits + 2);
});

test("names, starts and removes flows, and the player switches between them", async ({ page }) => {
  await layer(page, "Extrato").click();
  await button(page, "Iniciar fluxo aqui").click();
  expect((await lastPatch(page)).patch.flowStart).toMatchObject({ name: "Fluxo 2" });
  await page.getByLabel("Nome do fluxo").fill("Consulta");
  await page.getByLabel("Nome do fluxo").press("Enter");
  expect((await lastPatch(page)).patch.flowStart).toMatchObject({ name: "Consulta" });
  await button(page, "Reproduzir").click();
  await expect(heading(page, "Extrato")).toBeVisible();
  await player(page).getByLabel("Fluxo", { exact: true }).selectOption({ label: "Transferência" });
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await button(player(page), "Fechar").click();
  await button(page, "Remover fluxo").click();
  expect((await lastPatch(page)).patch).toEqual({ clearFlowStart: true });
});

test("the inspector and player resolve variables from the same open libraries", async ({ page }) => {
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const login = doc.pages[0].children[0];
    login.interactions = [{ ...login.children[0].interactions[0], action: "SET_VARIABLE", destinationId: null,
      source: { actions: [{ connectionType: "SET_VARIABLE", targetVariableID: { sessionID: 1, localID: 70 },
        targetVariableValue: { floatValue: 2 } }] } }];
    window.emitWorkspaceUpdate({ documents: [doc] });
  });
  const link = page.getByRole("group", { name: "Ligação 1" });
  await expect(link.getByRole("status")).toContainText(/variável/i);
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const library = { ...doc, id: "library", role: "design_system", name: "Library.ds.fig", pages: [],
      variables: [{ id: "1:70", name: "count", valueType: "FLOAT", value: 0, modeValues: {} }] };
    window.emitWorkspaceUpdate({ documents: [doc, library] });
  });
  await expect(link.getByRole("status")).toHaveCount(0);
  await expect(link).toContainText("Definir variável");
  await button(page, "Reproduzir").click();
  await expect(heading(page, "Tela de Login")).toBeVisible();
  await expect(player(page).getByText(/avisos? de compatibilidade/)).toHaveCount(0);
});

test("shows preserved Figma actions and broken destinations without losing them", async ({ page }) => {
  const source = { actions: [{ connectionType: "INTERNAL_NODE", navigationType: "OVERLAY" }] };
  await page.evaluate((source) => {
    const link = { id: "1", trigger: "ON_CLICK", action: "OVERLAY", destinationId: "login", transition: "DISSOLVE", durationMs: 300, easing: "OUT_CUBIC", source };
    window.prototypeDocument.pages[0].children[5].interactions = [link, { ...link, id: "2", action: "NAVIGATE", destinationId: "deleted" }];
  }, source);
  await button(page, "Adicionar ligação").click();
  await layer(page, "Extrato").click();
  const first = page.getByRole("group", { name: "Ligação 1" });
  await expect(first.getByRole("combobox", { name: "Ação", exact: true })).toHaveValue("OVERLAY");
  await expect(first.getByLabel("Destino")).toHaveValue("login");
  await expect(page.getByText("A tela de destino foi excluída. Escolha outra.")).toBeVisible();
  await page.getByRole("group", { name: "Ligação 2" }).getByLabel("Destino").selectOption({ label: "Dashboard" });
  const saved = (await lastPatch(page)).patch.interactions;
  expect(saved[0]).toMatchObject({ action: "OVERLAY", source });
  expect(saved[1]).toMatchObject({ destinationId: "dashboard" });
});

test("the panel tells which imported links run in the playback and which key they answer to", async ({ page }) => {
  await page.evaluate(() => {
    const link = { trigger: "ON_KEY_DOWN", action: "NAVIGATE", destinationId: "login", transition: "INSTANT_TRANSITION", durationMs: 300, easing: "OUT_CUBIC" };
    const url = (connectionURL) => ({ trigger: "ON_CLICK", action: "URL", destinationId: null, source: { actions: [{ connectionType: "URL", connectionURL }] } });
    window.prototypeDocument.pages[0].children[5].interactions = [
      { ...link, keyCodes: [75, 16] }, { ...link, keyCodes: [13], transition: "UNKNOWN" }, { ...link, ...url("https://example.com") },
      { ...link, keyCodes: [32], action: "SET_VARIABLE", source: { actions: [{ connectionType: "SET_VARIABLE" }] } }, { ...link, keyCodes: [27] }, { ...link, ...url("file:///etc/passwd") }, { ...link, trigger: "ON_HOVER" },
    ].map((item, index) => ({ ...item, id: String(index) }));
  });
  await button(page, "Adicionar ligação").click(); // reloads the document from the simulated backend
  await layer(page, "Extrato").click();
  const runs = "Criada no Figma. Funciona na reprodução e fica preservada no arquivo.", kept = "Criada no Figma. Fica preservada no arquivo.";
  for (const [index, trigger, note] of [
    [1, "Ao pressionar Shift + K: Ir para uma tela", runs], [2, "Ao pressionar Enter: Ir para uma tela", runs], [3, "Ao clicar: Abrir link", runs],
    [4, "Ao pressionar Espaço: Definir variável", "Usa o estado local da reprodução."],
    [5, "Ao pressionar Esc: Ir para uma tela", kept], [6, "Ao clicar: Abrir link", kept], [7, "Ao passar o mouse: Ir para uma tela", kept],
  ]) {
    const group = page.getByRole("group", { name: `Ligação ${index}` });
    await expect(group).toContainText(trigger);
    await expect(group).toContainText(note);
  }
});

test("a carousel made in Figma shows its actions with the right trigger", async ({ page }) => {
  await page.evaluate(() => {
    const link = { action: "SWAP_STATE", destinationId: "variant", transition: "SMART_ANIMATE", durationMs: 300, easing: "OUT_CUBIC" };
    const [close] = window.prototypeDocument.pages[0].children[5].children;
    close.interactions = [];
    window.prototypeDocument.pages[0].children[5].interactions = [
      { ...link, id: "1", trigger: "AFTER_TIMEOUT" }, { ...link, id: "2", trigger: "DRAG" }, { ...link, id: "3", trigger: "ON_CLICK" },
    ];
    const [first] = window.prototypeDocument.pages;
    window.prototypeDocument.pages.push({ ...first, id: "page2", name: "Outra", children: [{ ...first.children[0], id: "far", name: "Tela distante", flowStart: null, children: [] }] });
  });
  await button(page, "Nova tela").click(); // reloads the document from the simulated backend
  await layer(page, "Extrato").click();
  for (const [name, trigger] of [["Ligação 1", "AFTER_TIMEOUT"], ["Ligação 2", "DRAG"], ["Ligação 3", "ON_CLICK"]]) {
    const item = page.getByRole("group", { name });
    await expect(item.getByLabel("Gatilho")).toHaveValue(trigger);
    await expect(item.getByRole("combobox", { name: "Ação", exact: true })).toHaveValue("SWAP_STATE");
    await expect(item.getByRole("alert")).toHaveText("A variante de destino não está neste componente. Escolha outra.");
  }
  const summary = page.getByRole("region", { name: "Ligações desta tela" });
  await expect(summary).toContainText("Sem destino");
  const notice = player(page).getByText("As ações desta tela foram criadas no Figma e ainda não são reproduzidas aqui.");
  await button(page, "Reproduzir").click();
  await expect(notice).toHaveCount(0); // the flow starts on a screen that can be played
  await player(page).getByLabel("Fluxo", { exact: true }).selectOption({ label: "A partir de Extrato" });
  await expect(notice).toBeVisible();
  await button(player(page), "Fechar").click();

  await button(page, "Adicionar ligação").click();
  const options = page.getByRole("group", { name: "Ligação 4" }).getByLabel("Destino").getByRole("option");
  await expect(options.filter({ hasText: "Dashboard" })).toHaveCount(1);
  await expect(options.filter({ hasText: "Tela distante" })).toHaveCount(0);
});

test("adds a blank screen beside the others and selects it", async ({ page }) => {
  await button(page, "Nova tela").click();
  expect(await lastPatch(page)).toMatchObject({
    op: "create_node", parentId: "page", spec: { nodeType: "FRAME", name: "Tela 7", x: 2820, y: 0, width: 390, height: 700 },
  });
  await expect(page.getByRole("heading", { name: "Tela 7" })).toBeVisible();
  await button(page, "Duplicar tela").click();
  expect(await lastPatch(page)).toMatchObject({ op: "duplicate_nodes", nodeIds: ["new:6"], offsetY: 0 });
  await expect(page.getByRole("heading", { name: "Tela 7 Copy" })).toBeVisible();
});

test("Escape leaves fullscreen before closing the player and closing restores the window", async ({ page }) => {
  await button(page, "Reproduzir").click();
  await button(player(page), "Tela cheia").click();
  await expect(button(player(page), "Sair da tela cheia")).toBeVisible();
  expect(await page.evaluate(() => window.windowFullscreen)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(button(player(page), "Tela cheia")).toBeVisible();
  expect(await page.evaluate(() => window.windowFullscreen)).toBe(false);
  await button(player(page), "Tela cheia").click();
  await button(player(page), "Fechar").click();
  await expect.poll(() => page.evaluate(() => window.windowFullscreen)).toBe(false);
});

test("an already fullscreen window returns to fullscreen after playback", async ({ page }) => {
  await page.evaluate(() => { window.windowFullscreen = true; });
  await button(page, "Reproduzir").click();
  await button(player(page), "Sair da tela cheia").click();
  await expect(button(player(page), "Tela cheia")).toBeVisible();
  expect(await page.evaluate(() => window.windowFullscreen)).toBe(false);
  await page.keyboard.press("Escape");
  await expect(player(page)).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.windowFullscreen)).toBe(true);
});

test("Smart Animate moves matching layers through a midpoint and skips motion when requested", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    Object.assign(login.children[0].interactions[0], { transition: "SMART_ANIMATE", durationMs: 2000, easing: "LINEAR" });
    Object.assign(dashboard.children[0], { name: login.children[0].name, y: 300 });
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Escala").selectOption("actual");
  const enter = button(dialog, "Entrar. Ir para Dashboard");
  await enter.click();
  const target = dialog.locator('[data-playing] [data-fig-layer="dashboard-0"]');
  const midpoint = await target.evaluate((layer) => {
    for (const animation of layer.getAnimations()) {
      animation.pause();
      animation.currentTime = 1000;
    }
    return layer.getBoundingClientRect().top - layer.closest("[data-playing]").getBoundingClientRect().top;
  });
  expect(midpoint).toBeCloseTo(200, 0);
  await button(dialog, "Reiniciar").click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await enter.click();
  await expect(target).toBeVisible();
  expect(await target.evaluate((layer) => layer.getAnimations().length)).toBe(0);
  await expect(dialog.locator('[data-fig-layer="login"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});

test("pinned timers restart when the destination or interval changes in the inspector", async ({ page }) => {
  await page.clock.install();
  await button(page, "Adicionar ligação").click();
  const link = page.getByRole("group", { name: "Ligação 1" });
  await link.getByLabel("Gatilho").selectOption("AFTER_TIMEOUT");
  const delay = link.getByLabel("Intervalo (ms)");
  await delay.fill("60000");
  await delay.press("Enter");
  await button(page, "Reproduzir").click();
  await button(player(page), "Fixar prévia").click();
  const title = preview(page).getByRole("heading");
  await page.clock.fastForward(30000);
  await link.getByLabel("Destino").selectOption("statement");
  // The panel shows an edit before its answer, and the preview only restarts with the document. The Canvas also follows it.
  await expect(page.getByRole("button", { name: /^Destino da ligação de .+: Extrato$/ })).toHaveCount(1);
  await page.clock.fastForward(35000);
  await expect(title).toHaveText("Tela de Login");
  // Nothing else on the screen follows the interval of the document, so the answer itself is what to wait for.
  const answer = await holdAnswer(page, "dispatch_editor_ops");
  await delay.fill("45000");
  await delay.press("Enter");
  await answer.held();
  await answer.release();
  await page.clock.fastForward(30000);
  await expect(title).toHaveText("Tela de Login");
  await page.clock.fastForward(20000);
  await expect(title).toHaveText("Extrato");
});

test("pinned timers keep their deadline and read the current document after unrelated edits", async ({ page }) => {
  await page.clock.install();
  await page.evaluate(() => {
    const doc = window.prototypeDocument;
    const login = doc.pages[0].children[0];
    const guid = { sessionID: 1, localID: 70 };
    doc.variables.push({ id: "1:70", name: "count", valueType: "FLOAT", value: 1, modeValues: {} });
    login.children[0].children[0].boundVariables = { TEXT_DATA: "count" };
    Object.assign(login.children[0].interactions[0], {
      trigger: "AFTER_TIMEOUT", timeoutMs: 60000, action: "SET_VARIABLE", destinationId: null,
      source: { actions: [{ connectionType: "SET_VARIABLE", targetVariableID: guid, targetVariableValue: { alias: { guid } } }] },
    });
  });
  await button(page, "Adicionar ligação").click();
  await button(page, "Reproduzir").click();
  await button(player(page), "Fixar prévia").click();
  await page.clock.fastForward(30000);
  await page.evaluate(() => { window.prototypeDocument.variables[0].value = 2; });
  await button(page, "Remover fluxo").click();
  await page.clock.fastForward(35000);
  await expect(preview(page).locator('[data-fig-layer="login-0-text"]')).toHaveText("2");
});

test("Push with Smart Animate moves unmatched layers by the screen width and respects fixed layers on Back", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    Object.assign(login.children[0].interactions[0], {
      transition: "PUSH_FROM_RIGHT", durationMs: 4000, easing: "LINEAR",
      source: { actions: [{ transitionShouldSmartAnimate: true }] },
    });
    const fixed = "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME";
    for (const screen of [login, dashboard]) {
      const copy = { ...screen.children[0], interactions: [], children: [], y: 300, width: 60 };
      const x = screen === login ? 10 : 90;
      screen.children.push(
        { ...copy, id: screen.id + "-marker", name: "Marker", x },
        { ...copy, id: screen.id + "-bar", name: "Bar", y: 0, x, scrollBehavior: fixed },
        { ...copy, id: screen.id + "-badge", name: screen.id + " badge", y: 400, scrollBehavior: fixed },
      );
    }
    login.children[0].fills[0].color = { r: 1, g: 0, b: 0, a: 1 };
    dashboard.children[0].fills[0].color = { r: 0, g: 1, b: 0, a: 1 };
    dashboard.children[0].rotation = -15;
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Escala").selectOption("actual");
  await button(dialog, "Entrar. Ir para Dashboard").click();
  for (const destination of ["dashboard", "login"]) {
    if (destination === "login") await button(dialog, "Voltar").click();
    const root = dialog.locator(`[data-playing] [data-fig-layer="${destination}"]`);
    const result = await root.evaluate((screen) => {
      const dialog = screen.closest("dialog");
      for (const animation of dialog.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = 2000;
      }
      const layer = (id) => dialog.querySelector(`[data-fig-layer="${id}"]`);
      const x = (id) => Math.round(layer(id).getBoundingClientRect().left - screen.getBoundingClientRect().left);
      return {
        login: x("login-0"), dashboard: x("dashboard-0"),
        rotation: getComputedStyle(layer("dashboard-0")).transform,
        marker: x(screen.dataset.figLayer + "-marker"),
        bar: x(screen.dataset.figLayer + "-bar"),
        badge: getComputedStyle(layer(screen.dataset.figLayer + "-badge")).opacity,
      };
    });
    expect(result).toMatchObject({ login: 40 - 195, dashboard: 40 + 195, marker: 50, bar: destination === "login" ? 10 : 90, badge: "0.5" });
    expect(result.rotation).not.toBe("none");
    // The opaque screen fill must not cover the outgoing card.
    const { x, y } = await root.boundingBox();
    const strip = await page.screenshot({ clip: { x, y: y + 110, width: 390, height: 4 } });
    expect(await readPixels(page, strip.toString("base64"), [[.15, .5], [.7, .5]])).toEqual(["255,0,0", "0,255,0"]);
  }
});

/** Freezes every animation of the player at a fraction of its duration. */
const freeze = (page, progress) => player(page).evaluate((dialog, progress) => {
  for (const animation of dialog.getAnimations({ subtree: true })) {
    animation.pause();
    animation.currentTime = progress * animation.effect.getTiming().duration;
  }
}, progress);

test("a directional overlay moves only its dialog while the backdrop dissolves in place", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    Object.assign(login.children[0].interactions[0], {
      action: "OVERLAY", transition: "MOVE_FROM_BOTTOM", durationMs: 4000, easing: "LINEAR",
    });
    Object.assign(dashboard, {
      height: 300, overlayBackgroundInteraction: "CLOSE_ON_CLICK_OUTSIDE",
      overlayBackgroundAppearance: { backgroundType: "SOLID_COLOR", backgroundColor: { r: 0, g: 0, b: 0, a: 0.4 } },
    });
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const base = await player(page).locator("[data-playing-base]").boundingBox();
  await player(page).getByRole("button", { name: /^Entrar\./ }).click();
  const backdrop = player(page).locator("[data-overlay-backdrop]");
  const measure = async () => {
    const outside = await backdrop.boundingBox();
    const dialog = await backdrop.getByRole("dialog").boundingBox();
    const { color, opacity } = await backdrop.evaluate((el) => ({ color: getComputedStyle(el).backgroundColor, opacity: getComputedStyle(el).opacity }));
    return { outside, dialog, alpha: Number(/([\d.]+)\)$/.exec(color)[1]), opacity };
  };
  await expect(backdrop).toBeVisible();
  await freeze(page, 0.5);
  const half = await measure();
  await freeze(page, 1);
  const open = await measure();
  expect(open.alpha).toBeCloseTo(0.4);
  expect(half.outside.y).toBeCloseTo(base.y, 0);
  expect(half.alpha).toBeCloseTo(0.2);
  expect(half.opacity).toBe("1");
  expect(half.dialog.y - open.dialog.y).toBeCloseTo(half.outside.height / 2, 0);
  // Closing by a click outside replays both tracks backwards.
  await backdrop.click({ position: { x: 5, y: 5 } });
  await expect(backdrop).toHaveCount(1);
  await freeze(page, 0.75);
  const leaving = await measure();
  expect(leaving.outside.y).toBeCloseTo(base.y, 0);
  expect(leaving.alpha).toBeCloseTo(0.1);
  expect(leaving.dialog.y - open.dialog.y).toBeCloseTo(leaving.outside.height * 0.75, 0);
  await player(page).evaluate((dialog) => dialog.getAnimations({ subtree: true }).forEach((animation) => animation.finish()));
  await expect(backdrop).toHaveCount(0);
});

for (const transition of ["PUSH_FROM_RIGHT", "MOVE_FROM_LEFT", "SMART_ANIMATE"]) {
  test(`${transition} to a smaller screen does not crop the previous one`, async ({ page }) => {
    await page.evaluate((transition) => {
      const [login, dashboard] = window.prototypeDocument.pages[0].children;
      Object.assign(dashboard, { width: 200, height: 240 });
      Object.assign(login.children[0].interactions[0], { transition, durationMs: 4000, easing: "LINEAR" });
    }, transition);
    await button(page, "Remover fluxo").click();
    await button(page, "Reproduzir").click();
    const layerBox = (id) => player(page).locator(`[data-fig-layer="${id}"]`);
    /** The part of a layer that no clipping ancestor hides. */
    const visible = (id) => layerBox(id).evaluate((el) => {
      const box = el.getBoundingClientRect();
      let [left, top, right, bottom] = [box.left, box.top, box.right, box.bottom];
      for (let parent = el.parentElement; parent && parent.tagName !== "DIALOG"; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowX === "visible") continue;
        const clip = parent.getBoundingClientRect();
        [left, top, right, bottom] = [Math.max(left, clip.left), Math.max(top, clip.top), Math.min(right, clip.right), Math.min(bottom, clip.bottom)];
      }
      return [left, top, right - left, bottom - top].map(Math.round);
    });
    const stage = player(page).locator("[data-prototype-stage]").first();
    const before = await visible("login");
    await button(player(page), "Entrar. Ir para Dashboard").click();
    await expect(layerBox("login")).toHaveCount(1);
    await freeze(page, 0);
    expect(await visible("login")).toEqual(before);
    if (transition === "SMART_ANIMATE") {
      const { x, y } = await layerBox("dashboard").boundingBox();
      expect([Math.round(x), Math.round(y)]).toEqual(before.slice(0, 2));
    }
    expect(await stage.evaluate((el) => [el.scrollWidth > el.clientWidth, el.scrollHeight > el.clientHeight])).toEqual([false, false]);
    if (transition === "PUSH_FROM_RIGHT") {
      await freeze(page, 0.5);
      const [login, dashboard] = [await layerBox("login").boundingBox(), await layerBox("dashboard").boundingBox()];
      expect(dashboard.x).toBeGreaterThanOrEqual(login.x + login.width - 1);
    }
    await freeze(page, 1);
    const arrived = await visible("dashboard");
    await player(page).evaluate((dialog) => dialog.getAnimations({ subtree: true }).forEach((animation) => animation.finish()));
    await expect(layerBox("login")).toHaveCount(0);
    expect(await visible("dashboard")).toEqual(arrived);
  });
}

test("dragging an overlay open scrubs its dialog and its backdrop together", async ({ page }) => {
  await page.evaluate(() => {
    const [login, dashboard] = window.prototypeDocument.pages[0].children;
    Object.assign(login.children[0].interactions[0], {
      trigger: "DRAG", action: "OVERLAY", transition: "MOVE_FROM_BOTTOM", durationMs: 4000, easing: "LINEAR",
    });
    dashboard.overlayBackgroundAppearance = { backgroundType: "SOLID_COLOR", backgroundColor: { r: 0, g: 0, b: 0, a: 0.4 } };
  });
  await button(page, "Remover fluxo").click();
  await button(page, "Reproduzir").click();
  const box = await player(page).locator('[data-fig-layer="login-0"]').boundingBox();
  await page.mouse.move(box.x + 5, box.y + box.height - 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 5, box.y + box.height / 2 - 2);
  const progress = () => player(page).evaluate((dialog) => dialog.getAnimations({ subtree: true })
    .map((animation) => [animation.playState, Math.round(animation.currentTime / 40)]));
  await expect.poll(progress).toEqual([["paused", 50], ["paused", 50]]);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.mouse.up();
  await expect(player(page).locator("[data-overlay-backdrop]")).toHaveCount(0);
});

test("pinned layers inside nested frames follow the scroll, and a sticky one stops at the end of its section", async ({ page }) => {
  await page.evaluate(() => {
    const [login] = window.prototypeDocument.pages[0].children;
    const frame = (id, fields) => ({ ...login, id, name: id, flowStart: undefined, clipsContent: false, children: [], ...fields });
    const fixed = "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME";
    login.children = [frame("area", { x: 10, y: 10, width: 200, height: 200, clipsContent: true, scrollDirection: "BOTH", children: [
      frame("content", { width: 800, height: 900 }),
      frame("section", { x: 20, y: 100, width: 300, height: 250, children: [
        frame("header", { x: 10, y: 20, width: 50, height: 30, scrollBehavior: "STICKY_SCROLLS" }),
        frame("group", { x: 30, y: 60, width: 60, height: 40, children: [
          // The pinned parent already carries its children.
          frame("bar", { x: 5, y: 5, width: 20, height: 10, scrollBehavior: fixed, children: [
            frame("inside", { x: 2, y: 2, width: 5, height: 5, scrollBehavior: fixed }),
          ] }),
        ] }),
      ] }),
    ] })];
  });
  await button(page, "Remover fluxo").click();
  await expect(page.locator("[data-prototype-scroll]")).toHaveCount(0);
  await button(page, "Reproduzir").click();
  await player(page).getByLabel("Escala").selectOption("actual");
  const box = (id) => player(page).locator(`[data-playing] [data-fig-layer="${id}"]`).boundingBox();
  const at = async (id) => {
    const [area, layer] = [await box("area"), await box(id)];
    return [layer.x - area.x, layer.y - area.y];
  };
  const scroll = (x, y) => player(page).locator('[data-prototype-scroll="area"]').evaluate((el, [x, y]) => el.scrollTo(x, y), [x, y]);
  await expect.poll(() => at("header")).toEqual([30, 120]);
  expect(await at("bar")).toEqual([55, 165]);
  await scroll(10, 60);
  await expect.poll(() => at("bar")).toEqual([55, 165]);
  expect(await at("inside")).toEqual([57, 167]);
  expect(await at("header")).toEqual([20, 60]);
  await scroll(100, 200);
  await expect.poll(() => at("header")).toEqual([0, 0]);
  expect(await at("bar")).toEqual([55, 165]);
  // The section ends at (320, 350), so the header leaves with it.
  await scroll(300, 340);
  await expect.poll(() => at("header")).toEqual([320 - 50 - 300, 350 - 30 - 340]);
  expect(await page.evaluate(() => window.editorRequests.length)).toBe(1);
});
