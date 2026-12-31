// Serves the built app the way the desktop shell does: with the content security policy from
// tauri.conf.json, so that anything the policy would block fails here first.
import { test as base, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const origin = "http://localhost:1420";
const dist = fileURLToPath(new URL("../../dist/", import.meta.url));

function policy() {
  const config = new URL("../../src-tauri/tauri.conf.json", import.meta.url);
  const { csp } = JSON.parse(readFileSync(config, "utf8")).app.security;
  if (!csp) return null;
  // Tauri allows the inline scripts of index.html by their hash when it embeds the page.
  const inline = readFileSync(join(dist, "index.html"), "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g);
  const hashes = [...inline].map(([, code]) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`);
  return csp.replace("script-src", `script-src ${hashes.join(" ")}`);
}

export function serveApp(page) {
  const csp = policy();
  return page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    return route.fulfill({
      path: join(dist, url.pathname === "/" ? "index.html" : url.pathname),
      headers: csp ? { "Content-Security-Policy": csp } : {},
    });
  });
}

// The WebKit of macOS 26 collapses, in a dialog with automatic height, the content that starts from a zero
// basis (`flex-1`): the button that confirms stays in sight without the text that it confirms. No engine that
// runs these tests does the same, so they look for the cause in every dialog that they open.
const COLLAPSES = "Collapses in WebKit:";
function reportCollapsing(prefix) {
  const { showModal } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function (...args) {
    showModal.apply(this, args);
    const { display, flexDirection } = getComputedStyle(this);
    const height = String(this.computedStyleMap().get("height"));
    if (display !== "flex" || flexDirection !== "column" || !["auto", "fit-content"].includes(height)) return;
    for (const child of this.children) {
      if (parseFloat(getComputedStyle(child).flexBasis) === 0) console.error(prefix, child.className);
    }
  };
}

export const test = base.extend({
  collapsing: [async ({ page }, use) => {
    const collapsing = [];
    page.on("console", (message) => {
      if (message.text().startsWith(COLLAPSES)) collapsing.push(message.text());
    });
    await page.addInitScript(reportCollapsing, COLLAPSES);
    await use(collapsing);
    expect(collapsing).toEqual([]);
  }, { auto: true }],
  violations: [async ({ page }, use) => {
    const violations = [];
    page.on("console", (message) => {
      if (message.text().includes("Content Security Policy")) violations.push(message.text());
    });
    await use(violations);
    expect(violations).toEqual([]);
  }, { auto: true }],
});

export { expect };

// The specs reach every area and page through these, so renaming or moving one changes this file only.
const views = { designer: "canvas", developer: "code" };
const places = {
  canvas: { view: "designer", bar: "Ferramentas de Designer", name: "Canvas" },
  prototype: { view: "designer", bar: "Ferramentas de Designer", name: "Protótipo" },
  tokens: { view: "designer", bar: "Ferramentas de Designer", name: "Tokens" },
  links: { view: "designer", bar: "Ferramentas de Designer", name: "Vínculos" },
  app: { view: "developer", bar: "Páginas do app", name: "App" },
  components: { view: "developer", bar: "Páginas do app", name: "Componentes" },
  files: { view: "developer", bar: "Páginas do app", name: "Arquivos" },
};

export const viewSelect = (page) => page.getByRole("combobox", { name: "Área do projeto" });

async function openView(page, view, place) {
  // Looked up first, so that a misspelled place fails before any click.
  const target = place && places[place];
  if (place && target?.view !== view) throw new Error(`Unknown ${view} place: ${place}`);
  await viewSelect(page).selectOption(views[view]);
  // Tarefas starts on its list. The specs of the chat are about the conversation in the project folder.
  // The passage does not move the focus, which some of them check.
  const free = page.getByRole("list", { name: "Tarefas" }).getByRole("button", { name: /^Conversa livre/ });
  if (view === "developer" && await free.isVisible()) await free.evaluate((element) => element.click());
  if (target) await page.getByRole("navigation", { name: target.bar }).getByRole("button", { name: target.name, exact: true }).click();
}

export const openDesigner = (page, place) => openView(page, "designer", place);
export const openDeveloper = (page, place) => openView(page, "developer", place);

/**
 * Enters Tarefas with approved commands and a stopped server. The app starts on its own only in a
 * project already approved when Tarefas appears, so here the approval comes right after it.
 */
export async function openDeveloperStopped(page, place) {
  const trusted = await page.evaluate(() => {
    const { targets } = window.devServerPlan;
    const before = targets.map((target) => target.trusted);
    for (const target of targets) target.trusted = false;
    window.emitDevServerUpdate({});
    return before;
  });
  await openDeveloper(page, "app");
  const app = page.getByRole("region", { name: "App local" });
  const reason = "Os comandos deste projeto ainda não foram aprovados.";
  await expect(app).toContainText(reason);
  await page.evaluate((before) => {
    window.devServerPlan.targets.forEach((target, index) => { target.trusted = before[index]; });
    window.emitDevServerUpdate({});
  }, trusted);
  if (trusted.some(Boolean)) await expect(app).not.toContainText(reason);
  await twoFrames(page);
  if (place) await openDeveloper(page, place);
}

/** Opens the form of one of the three starting points by design, from **Projetos**. */
export async function chooseDesign(page, option) {
  await page.getByRole("button", { name: /^Começar pelo design/ }).click();
  await page.getByRole("button", { name: new RegExp(`^${option}`) }).click();
}

// Computes the next answer of `command` right away, but only delivers it when the returned
// `release` is called. `held` waits until the interface has asked for it.
export async function holdAnswer(page, command) {
  const gate = await page.evaluateHandle((held) => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    const gate = { asked: false };
    const released = new Promise((resolve) => { gate.release = resolve; });
    tauri.invoke = async (name, ...args) => {
      const answer = invoke(name, ...args);
      if (name !== held || gate.asked) return answer;
      gate.asked = true;
      await answer.catch(() => {});
      await released;
      return answer;
    };
    return gate;
  }, command);
  return {
    held: () => expect.poll(() => gate.evaluate(({ asked }) => asked)).toBe(true),
    // Two frames let every follow-up of the answer reach the screen.
    release: async () => {
      await gate.evaluate(({ release }) => release());
      await twoFrames(page);
    },
  };
}

// The command waits in the backend for its turn, before it does anything.
export async function delay(page, command) {
  await page.evaluate((delayed) => {
    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.waiting = window.answered = false;
    tauri.invoke = async (name, ...args) => {
      const isLate = name === delayed && !window.waiting;
      if (isLate) {
        window.waiting = true;
        await new Promise((resolve) => { window.proceed = resolve; });
      }
      try {
        return await invoke(name, ...args);
      } finally {
        if (isLate) window.answered = true;
      }
    };
  }, command);
  return {
    held: () => expect.poll(() => page.evaluate(() => window.waiting)).toBe(true),
    release: async () => {
      await page.evaluate(() => window.proceed());
      await twoFrames(page);
    },
    // For a test of what the answer does not do, which would also pass before it arrives.
    answered: async () => {
      await expect.poll(() => page.evaluate(() => window.answered)).toBe(true);
      await twoFrames(page);
    },
  };
}

export const twoFrames = (page) => page.evaluate(async () => {
  for (let i = 0; i < 2; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
});

/** Colors of a picture in base64 at `points`, given as fractions of its size. */
export const readPixels = (page, base64, points, type = "image/png") => page.evaluate(async ({ base64, points, type }) => {
  const image = new Image();
  image.src = `data:${type};base64,${base64}`;
  await image.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  return points.map(([x, y]) => [...ctx.getImageData(Math.round(x * image.width), Math.round(y * image.height), 1, 1).data].slice(0, 3)
    .map((value) => (Math.abs(value - 128) <= 2 ? 128 : value)).join(","));
}, { base64, points, type });
