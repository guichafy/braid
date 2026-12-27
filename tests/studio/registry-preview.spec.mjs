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
  await expect(button(page, "Preparar prévia")).toBeVisible();
}

test("registry preview switches profiles during preparation", async ({ page }) => {
  await openAvailable(page);
  const gate = await holdAnswer(page, "prepare_registry_preview");
  const oldFrame = page.getByLabel("Prévia externa");
  await button(page, "Preparar prévia").click();
  await gate.held();
  await page.evaluate(() => window.emitWorkspaceUpdate({ activeDesignSystemId: "shadcn-base-ui" }));
  await expect.poll(() => page.evaluate(() => window.previewCalls.some(c => c.command === "stop_registry_preview"))).toBe(true);
  await gate.release();
  await expect(oldFrame).toHaveCount(0);
  await expect(button(page, "Autorizar prévia")).toHaveCount(0);
});

test("registry preview requires a new consent after reopening", async ({ page }) => {
  await openAvailable(page, "base");
  await button(page, "Preparar prévia").click();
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
  await expect(button(page, "Preparar prévia")).toBeVisible();
  const startCalls = await page.evaluate(() => window.previewCalls.filter(c => c.command === "start_registry_preview"));
  expect(startCalls).toHaveLength(1);
});

test("registry preview hides the native surface behind a dialog and stops after cancelling", async ({ page }) => {
  await openAvailable(page);
  await button(page, "Preparar prévia").click();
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
  await expect(button(page, "Preparar prévia")).toBeVisible();
});

test("registry preview discards a delayed start and explains unsupported dependencies", async ({ page }) => {
  await openAvailable(page);
  await page.evaluate(() => { window.previewError = "O item exige uma dependência fora do conjunto verificado."; });
  await button(page, "Preparar prévia").click();
  await expect(page.getByRole("alert")).toContainText("dependência");
  await page.evaluate(() => { window.previewError = ""; });
  await button(page, "Preparar prévia").click();
  const gate = await holdAnswer(page, "start_registry_preview");
  await button(page, "Autorizar prévia").click();
  await gate.held();
  await button(page, "Cancelar").click();
  await button(page, "Preparar prévia").click();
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
  await button(page, "Preparar prévia").click();
  await expect(button(page, "Autorizar prévia")).toBeVisible();
  await button(page, "Voltar à galeria").click();
  await page.getByRole("region", { name: "Componentes React" }).getByRole("searchbox").fill("BadgeIcon");
  await expect(remote(page)).toBeVisible();
  expect(await page.evaluate(() => window.shadcnRequests.length)).toBe(before);
});
