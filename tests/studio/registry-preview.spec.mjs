import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, expect, holdAnswer, openDeveloper, origin, serveApp } from "./app.mjs";
import { installTauri } from "./tauri.mjs";

test("registry preview boundary", async ({ page, violations }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await page.getByRole("button", { name: "Abrir projeto", exact: true }).click();
  const body = readFileSync(new URL("./registry-probe.html", import.meta.url), "utf8");
  const script = body.split("<script>")[1].split("</script>")[0];
  const hash = createHash("sha256").update(script).digest("base64");
  const policy = readFileSync(new URL("../../src-tauri/src/design_systems/registry_preview/policy.txt", import.meta.url), "utf8")
    .trim().replace("{hash}", hash);
  const unexpectedRequests = [];
  const url = "http://127.0.0.1:6081/fixture";
  await page.route("http://127.0.0.1:6081/**", route => {
    if (route.request().url() === url) return route.fulfill({
      body, contentType: "text/html", headers: { "Content-Security-Policy": policy },
    });
    unexpectedRequests.push(route.request().resourceType());
    return route.abort();
  });
  await page.evaluate(mountProbe, url);
  const button = page.frameLocator('iframe[title="Prova"]').getByRole("button");
  await expect(button).toHaveAttribute("data-isolated", "true");
  await button.click();
  await expect(button).toHaveText("Alterado");
  await expect.poll(() => page.evaluate(() => window.probeEvents.length)).toBe(2);
  const events = await page.evaluate(() => window.probeEvents);
  expect(events).toEqual(["ready", "changed"]);
  expect(unexpectedRequests).toEqual([]);
  expect(violations.some(message => message.includes("observe"))).toBe(true);
  for (const message of violations) expect(message).toContain("observe");
  violations.length = 0;
});

function mountProbe(url) {
  const frame = document.createElement("iframe");
  frame.title = "Prova";
  frame.sandbox = "allow-scripts";
  frame.referrerPolicy = "no-referrer";
  frame.credentialless = true;
  frame.style.position = "fixed";
  frame.style.inset = "150px";
  frame.style.zIndex = "99999";
  frame.src = url;
  const revision = "fixture-v1";
  window.probeEvents = [];
  frame.addEventListener("load", () => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      if (data?.revision === revision && Object.keys(data).length === 2 &&
          ["ready", "changed"].includes(data.type)) window.probeEvents.push(data.type);
    };
    frame.contentWindow.postMessage(revision, "*", [channel.port2]);
  }, { once: true });
  document.body.append(frame);
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const remote = page => page.getByRole("button", { name: /^Badge @shadcn Disponível/ });

test("library gallery enlarges the same offline example and installs only the selected origin", async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await page.evaluate(() => {
    window.projectDocuments = { detectedShadcn: { uiAlias: "@/components/ui", registries: ["@cupertinoui", "@studio"], base: "radix" } };
    window.shadcnPages = ({ source }) => ({ items: [{ id: source + "/accordion", kind: "ui", description: "" }] });
  });
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "components");
  await button(page, "No projeto").click();
  await button(page, "Atualizar registries").click();
  const gallery = page.getByRole("list", { name: "Galeria de componentes" });
  const card = button(gallery, "Accordion @cupertinoui Disponível");
  const capture = source => page.getByRole("img", { name: "Exemplo de " + source + "/accordion" });
  const image = source => capture(source).evaluate(async element => {
    const url = getComputedStyle(element.firstElementChild).backgroundImage.match(/^url\("(.+)"\)$/)?.[1];
    if (!url) return null;
    const img = new Image();
    img.src = url;
    await img.decode();
    return img.src;
  });
  await expect(gallery.getByText("Sem miniatura")).toHaveCount(1);
  const light = await image("@cupertinoui");
  expect(light).toBeTruthy();
  expect(light).not.toEqual(await image("@shadcn"));
  await button(page, "Ativar modo escuro").click();
  const dark = await image("@cupertinoui");
  expect(dark).toBeTruthy();
  expect(dark).not.toEqual(light);
  const tile = await capture("@cupertinoui").boundingBox();
  await card.press("Enter");
  await expect(button(page, "Instalar")).toBeVisible();
  await expect(button(page, "Preparar prévia")).toHaveCount(0);
  await expect(button(page, "Revisar instalação")).toHaveCount(0);
  expect(await image("@cupertinoui")).toBe(dark);
  expect((await capture("@cupertinoui").boundingBox()).height).toBeGreaterThan(tile.height);
  expect(await page.evaluate(() => window.previewCalls ?? [])).toEqual([]);
  expect(await page.evaluate(() => window.openedPages)).toEqual([]);
  await button(page, "Testar no site do CupertinoUI").click();
  expect(await page.evaluate(() => window.openedPages)).toEqual(["https://www.cupertino-ui.com/docs/components/accordion"]);
  expect(await image("@cupertinoui")).toBe(dark);
  await button(page, "Instalar").click();
  await expect(page.getByRole("region", { name: "Revisão da instalação" })).toContainText("@cupertinoui/accordion");
  await button(page, "Cancelar").click();
  expect(await image("@cupertinoui")).toBe(dark);
  await button(page, "Voltar à galeria").click();
  await expect(card).toBeFocused();
  expect(await page.evaluate(() => window.shadcnRequests.map(r => r.command))).toEqual([
    "search_shadcn_items", "search_shadcn_items", "search_shadcn_items", "plan_shadcn_add",
  ]);
});

async function openAvailable(page, base = "radix") {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await page.evaluate(base => {
    window.projectDocuments = { detectedShadcn: { uiAlias: "@/components/ui", registries: [], base } };
    window.shadcnPages = () => ({ items: [{ id: "@shadcn/badge", kind: "ui", description: "" }] });
  }, base);
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "components");
  await button(page, "No projeto").click();
  await button(page, "Atualizar registries").click();
  await remote(page).click();
  await expect(button(page, "Testar componente")).toBeVisible();
}

test("registry preview switches profiles during preparation", async ({ page }) => {
  await openAvailable(page);
  const gate = await holdAnswer(page, "prepare_registry_preview");
  const oldFrame = page.getByLabel("Prévia externa");
  await button(page, "Testar componente").click();
  await gate.held();
  await page.evaluate(() => window.emitWorkspaceUpdate({ activeDesignSystemId: "shadcn-base-ui" }));
  await expect.poll(() => page.evaluate(() => window.previewCalls.some(c => c.command === "stop_registry_preview"))).toBe(true);
  await gate.release();
  await expect(oldFrame).toHaveCount(0);
  await expect(button(page, "Autorizar prévia")).toHaveCount(0);
});

test("registry preview requires a new consent after reopening", async ({ page }) => {
  await openAvailable(page, "base");
  await button(page, "Testar componente").click();
  await expect(page.getByText(/Base UI · Tema padrão/)).toBeVisible();
  await button(page, "Autorizar prévia").click();
  await expect(page.getByText("Ambiente temporário")).toBeVisible();
  await page.getByLabel("Conteúdo").fill("Teste");
  await expect.poll(() => page.evaluate(() => window.previewCalls.findLast(c => c.tree)?.tree.children)).toEqual(["Teste"]);
  await expect(button(page, "Usar no código")).toHaveCount(0);
  await button(page, "Ver JSX").click();
  await expect(page.getByRole("tabpanel")).toContainText("Teste");
  await button(page, "Voltar à galeria").click();
  await remote(page).click();
  await expect(button(page, "Testar componente")).toBeVisible();
  const startCalls = await page.evaluate(() => window.previewCalls.filter(c => c.command === "start_registry_preview"));
  expect(startCalls).toHaveLength(1);
});

test("registry preview hides the native surface behind a dialog and stops after cancelling", async ({ page }) => {
  await openAvailable(page);
  await button(page, "Testar componente").click();
  await expect(page.getByText(/Radix UI · Tema padrão/)).toBeVisible();
  await button(page, "Autorizar prévia").click();
  const width = () => page.evaluate(() => window.previewCalls.findLast(c => c.command === "update_registry_preview")?.bounds.width);
  await expect.poll(width).toBeGreaterThan(0);
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "overlay";
    document.body.append(dialog);
    dialog.showModal();
  });
  await expect.poll(width).toBe(0);
  await page.evaluate(() => document.querySelector("#overlay").close());
  await expect.poll(width).toBeGreaterThan(0);
  await button(page, "Encerrar prévia").click();
  await expect(page.getByLabel("Prévia externa")).toHaveCount(0);
  await expect(button(page, "Testar componente")).toBeVisible();
});

test("registry preview discards a delayed start and explains unsupported dependencies", async ({ page }) => {
  await openAvailable(page);
  await page.evaluate(() => { window.previewError = "O item exige uma dependência fora do conjunto verificado."; });
  await button(page, "Testar componente").click();
  await expect(page.getByRole("alert")).toContainText("dependência");
  await page.evaluate(() => { window.previewError = ""; });
  await button(page, "Testar componente").click();
  const gate = await holdAnswer(page, "start_registry_preview");
  await button(page, "Autorizar prévia").click();
  await gate.held();
  await button(page, "Cancelar").click();
  await button(page, "Testar componente").click();
  await button(page, "Autorizar prévia").click();
  await expect(page.getByLabel("Prévia externa")).toHaveCount(1);
  await gate.release();
  const { active, updated, stopped } = await page.evaluate(() => ({
    active: window.previewCalls.findLast(c => c.command === "start_registry_preview").id,
    updated: window.previewCalls.findLast(c => c.command === "update_registry_preview").id,
    stopped: window.previewCalls.filter(c => c.command === "stop_registry_preview").map(c => c.id),
  }));
  expect(updated).toBe(active);
  expect(stopped).not.toContain(active);
});

test("registry preview refreshes local part names without another search when returning", async ({ page }) => {
  await openAvailable(page);
  const before = await page.evaluate(() => window.shadcnRequests.length);
  await button(page, "Testar componente").click();
  await expect(button(page, "Autorizar prévia")).toBeVisible();
  await button(page, "Voltar à galeria").click();
  await page.getByRole("region", { name: "Componentes React" }).getByRole("searchbox").fill("BadgeIcon");
  await expect(remote(page)).toBeVisible();
  expect(await page.evaluate(() => window.shadcnRequests.length)).toBe(before);
});

test("library generates previews automatically for a newly added registry and reuses them offline", async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await page.evaluate(() => {
    window.projectDocuments = { detectedShadcn: { uiAlias: "@/components/ui", registries: [], base: "radix" } };
    window.shadcnPages = ({ source }) => ({ items: [{ id: source + "/badge", kind: "ui", description: "" }] });
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    function capture(color) {
      context.fillStyle = color;
      context.fillRect(0, 0, 40, 20);
      return canvas.toDataURL("image/webp").split(",")[1];
    }
    window.exampleFixtures = { "@equipe/badge": { light: capture("blue"), dark: capture("orange") } };
  });
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "components");
  await button(page, "Registries").click();
  await button(page, "Adicionar registry").click();
  await page.getByText("Cadastrar outro endereço").click();
  await page.getByLabel("Nome do registry").fill("@equipe");
  await page.getByLabel("Modelo de URL").fill("https://example.org/r/{name}.json");
  await button(page, "Salvar em components.json").click();
  await expect(page.getByRole("heading", { name: "@equipe" })).toBeVisible();
  await button(page, "No projeto").click();
  const image = page.getByRole("img", { name: "Exemplo de @equipe/badge" });
  await expect(image).toBeVisible();
  const url = () => image.evaluate(node => getComputedStyle(node.firstElementChild).backgroundImage);
  const light = await url();
  expect(light).toContain("data:image/webp;base64,");
  await button(page, "Badge @equipe Disponível").click();
  await expect(button(page, "Instalar")).toBeVisible();
  expect(await url()).toEqual(light);
  await button(page, "Ativar modo escuro").click();
  const dark = await url();
  expect(dark).not.toEqual(light);
  await button(page, "Voltar à galeria").click();
  await page.evaluate(() => { window.shadcnPages = ({ source }) => ({ failed: [source] }); });
  await button(page, "Atualizar registries").click();
  await expect(page.getByText(/Falha ao atualizar/)).toBeVisible();
  await button(page, "Registries").click();
  await button(page, "No projeto").click();
  await expect(image).toBeVisible();
  expect(await url()).toEqual(dark);
  expect(await page.evaluate(() => window.exampleRequests)).toEqual([{ source: "@equipe", items: ["@equipe/badge"] }]);
  expect(await page.evaluate(() => window.previewCalls ?? [])).toEqual([]);
  expect(await page.evaluate(() => window.shadcnRequests.some(r => r.command === "plan_shadcn_add"))).toBe(false);
});

test("library cancels automatic capture without dropping the newly indexed directory registry", async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await page.evaluate(() => {
    window.projectDocuments = { detectedShadcn: { uiAlias: "@/components/ui", registries: [], base: "radix" } };
    window.shadcnPages = ({ source }) => ({ items: [{ id: source + "/menu", kind: "ui", description: "" }] });
  });
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "components");
  await button(page, "Registries").click();
  await button(page, "Adicionar registry").click();
  await button(page.getByRole("listitem", { name: "@community" }), "Ver itens").click();
  await button(page, "Usar no projeto").click();
  await expect(page.getByText(/@community agora faz parte/)).toBeVisible();
  const capture = await holdAnswer(page, "capture_library_examples");
  await button(page, "No projeto").click();
  await capture.held();
  await expect(page.getByText("Gerando prévias de @community")).toBeVisible();
  await button(page, "Cancelar").click();
  await expect.poll(() => page.evaluate(() => window.stoppedExamples)).toBe(true);
  await capture.release();
  await expect(button(page, "Menu @community Disponível")).toBeVisible();
  await expect(button(page, "Atualizar registries")).toBeVisible();
  await expect(page.getByText("Sem miniatura")).toBeVisible();
  expect(await page.evaluate(() => window.previewCalls ?? [])).toEqual([]);
});

test("library asks once per registry for JavaScript captures and keeps refusals separate", async ({ page }) => {
  await serveApp(page);
  await page.addInitScript(installTauri);
  await page.goto(origin);
  await page.evaluate(() => {
    window.projectDocuments = { detectedShadcn: { uiAlias: "@/components/ui", registries: ["@alpha", "@beta"], base: "radix" } };
    window.shadcnPages = ({ source }) => ({ items: (source === "@shadcn" ? [] : ["button", "tabs", "badge"])
      .map(slug => ({ id: source + "/" + slug, kind: "ui", description: "" })) });
    const pixel = document.createElement("canvas").toDataURL("image/webp").split(",")[1];
    const pair = { light: pixel, dark: pixel };
    window.exampleFixtures = { "@alpha/badge": pair, "@beta/badge": pair };
    window.componentExamples = ["@alpha/tabs"];
    window.scriptExamples = { "@alpha/button": pair, "@alpha/tabs": pair, "@beta/button": pair, "@beta/tabs": pair };
  });
  await button(page, "Abrir projeto").click();
  await openDeveloper(page, "components");
  await button(page, "No projeto").click();
  await button(page, "Atualizar registries").click();
  const dialog = page.getByRole("dialog", { name: /Gerar prévias com JavaScript/ });
  await expect(dialog).toContainText("@alpha");
  await expect(dialog).toContainText("2 componentes");
  await expect(dialog).not.toContainText("badge");
  await expect(dialog).toContainText("código do componente");
  await expect(dialog).toContainText("npm");
  await dialog.locator("summary").click();
  await expect(dialog.getByText("@alpha/tabs").first()).toBeVisible();
  expect(await page.evaluate(() => window.scriptDecisions ?? [])).toEqual([]);
  await button(dialog, "Autorizar e gerar prévias").click();
  await expect(dialog).toContainText("@beta");
  await expect(dialog).not.toContainText("npm");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button(page, "Atualizar registries")).toBeVisible();
  expect(await page.evaluate(() => window.scriptDecisions)).toEqual([["@alpha", true], ["@beta", false]]);
  expect(await page.evaluate(() => Object.keys(window.exampleCache).sort())).toEqual([
    "@alpha/badge", "@alpha/button", "@alpha/tabs", "@beta/badge",
  ]);
  await button(page, "Button @alpha Disponível").click();
  await expect(page.getByRole("img", { name: "Exemplo de @alpha/button" })).toBeVisible();
  await expect(button(page, "Instalar")).toBeVisible();
  expect(await page.evaluate(() => window.previewCalls ?? [])).toEqual([]);
  await button(page, "Voltar à galeria").click();
  await button(page, "Atualizar registries").click();
  await expect(dialog).toContainText("@beta");
  await button(dialog, "Agora não").click();
  await expect(dialog).toHaveCount(0);
});
