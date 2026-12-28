// Release-time captures only. The Studio never loads the docs or runs their scripts.
import { chromium } from "@playwright/test";
import { writeFile } from "node:fs/promises";

const ids = process.argv.slice(2);
if (!ids.length || ids.some(id => !/^@(cupertinoui|shadcn|aceternity|diceui)\/[a-z0-9-]+$/.test(id))) {
  throw new Error("Informe os itens públicos, por exemplo @cupertinoui/accordion @shadcn/accordion.");
}

function examplePage(id) {
  const [source, slug] = id.split("/");
  if (source === "@cupertinoui") return {
    url: "https://www.cupertino-ui.com/docs/components/" + slug,
    selector: "[data-slot=component-preview] > .overflow-hidden > div", width: slug === "dock" ? 610 : 480,
  };
  // The current docs redirect Form and Toast to their replacements.
  if (["form", "toast"].includes(slug)) return {
    url: "https://v3.shadcn.com/docs/components/" + slug, selector: ".theme-zinc > .preview", width: 620,
  };
  if (slug === "sidebar") return {
    url: "https://ui.shadcn.com/view/radix-nova/sidebar-demo", selector: "[data-slot=sidebar-wrapper]", width: 620,
  };
  if (slug === "example") return {
    url: "https://ui.shadcn.com/preview/base/button-example", selector: "[data-slot=example]", width: 480,
  };
  return {
    url: "https://ui.shadcn.com/docs/components/radix/" + slug,
    selector: "[data-slot=component-preview] [data-slot=preview] > .preview", width: 480,
  };
}

async function capture(page, id) {
  const { url, selector, width } = examplePage(id);
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  if (!response?.ok()) throw new Error("Não foi possível carregar " + id);
  const demo = page.locator(selector).first();
  await demo.waitFor({ state: "visible" });
  await page.addStyleTag({ content: `
    * { transition: none !important; animation: none !important; }
    ${selector} { width: ${width}px !important; min-height: 130px !important; padding: 20px !important;
      height: auto !important; align-items: center !important; background-image: none !important;
      background-color: var(--background) !important; }
    header.sticky, [data-slot="header"] { visibility: hidden !important; }
  ` });
  await demo.evaluate(async element => {
    element.scrollIntoView({ block: "center" });
    await document.fonts.ready;
    await Promise.allSettled([...element.querySelectorAll("img")].map(image => image.decode()));
    for (let node = element.parentElement; node; node = node.parentElement) node.style.borderRadius = "0";
    const child = element.firstElementChild;
    if (child === element.lastElementChild && child?.offsetWidth && child.offsetWidth < 290) {
      element.style.setProperty("width", Math.max(270, child.offsetWidth + 60) + "px", "important");
    }
  });
  // Allow client-only examples and charts to settle before capturing both appearances.
  await page.waitForTimeout(id === "@shadcn/chart" ? 1500 : 400);
  const session = await page.context().newCDPSession(page);
  for (const mode of ["light", "dark"]) {
    const clip = await demo.evaluate(async (element, mode) => {
      document.documentElement.classList.toggle("dark", mode === "dark");
      document.documentElement.classList.toggle("light", mode === "light");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = element.getBoundingClientRect();
      return { x: Math.round(box.left + scrollX), y: Math.round(box.top + scrollY),
        width: Math.round(box.width), height: Math.round(box.height), scale: 2 };
    }, mode);
    if (id === "@shadcn/sidebar") Object.assign(clip, { width: 598, height: 425 });
    const { data } = await session.send("Page.captureScreenshot", {
      format: "webp", quality: 87, clip, captureBeyondViewport: true,
    });
    const file = new URL(`../src/design-system/registry-examples/${id.slice(1)}-${mode}.webp`, import.meta.url);
    await writeFile(file, Buffer.from(data, "base64"));
  }
}

// These live demos need remote images or modules unavailable to the offline renderer.
async function liveExample(page, source, slug, mode) {
  const ace = source === "@aceternity";
  const zoom = slug === "presentation-zoom-select";
  const shortcut = ["kbd-shortcut", "shortcut-recorder"].includes(slug);
  const path = zoom ? "components/base/presentation" : shortcut ? "components/base/shortcuts-dialog" : "utilities/base/" + slug;
  const url = ace ? "https://ui.aceternity.com/live-preview/" + slug + (slug === "parallax-scroll-2" ? "-demo" : "")
    : "https://diceui.com/docs/" + path;
  await page.emulateMedia({ colorScheme: mode });
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  if (!response?.ok()) throw new Error("Exemplo indisponível para " + slug);
  if (ace) {
    await page.locator("main .theme-zinc").waitFor();
    await page.addStyleTag({ content: `
      .fixed.bottom-4 { display: none !important }
      main .theme-zinc > .h-screen { display: grid; place-items: center }
      ${slug === "moving-line" ? "main .theme-zinc { background: #171717; padding: 20px }" : ""}
    ` });
    await page.waitForTimeout(2100);
    await page.locator("main .theme-zinc").waitFor();
    if (slug === "matrix-trail") {
      // The glyphs fade immediately after pointer motion stops.
      for (let x = 20; x < 300; x += 8) await page.mouse.move(x, 90 + 45 * Math.sin(x / 40));
    } else if (["gravity-trail", "hover-image-links"].includes(slug)) {
      await page.mouse.move(140, 180);
      await page.mouse.move(550, 290, { steps: 25 });
      await page.waitForTimeout(130);
    }
    return { x: 0, y: 0, ...page.viewportSize() };
  }
  if (!zoom && !shortcut) {
    // Nonvisual primitives have usage examples but no demo panel.
    const usage = await page.locator("#usage").locator("xpath=following::pre[1]").innerText();
    await page.goto("about:blank");
    await page.setContent("<!doctype html><body></body>");
    await page.evaluate(usage => {
      const snippet = usage.match(/return \(\s*([\s\S]+?)\n  \)/)?.[1];
      if (!snippet) throw new Error("Exemplo de uso ausente");
      const label = document.createElement("strong");
      label.textContent = "Exemplo de uso";
      const code = document.createElement("pre");
      code.textContent = snippet.replace(/^    /gm, "").replace(/ *\{\/\*.*?\*\/\}\n/g, "");
      document.body.replaceChildren(label, code);
    }, usage);
    await page.addStyleTag({ content: `
      body { width: max-content; margin: 0; padding: 24px;
        color: ${mode === "dark" ? "#fafafa" : "#171717"}; background: ${mode === "dark" ? "#0a0a0a" : "white"}; }
      strong { font: 600 16px system-ui; opacity: .7; }
      pre { font: 17px/1.45 monospace; margin: 12px 0 0; }` });
    const box = await page.locator("pre").boundingBox();
    return { x: 0, y: 0, width: box.width + 48, height: box.y + box.height + 24 };
  }
  const section = zoom ? "editing" : slug === "kbd-shortcut" ? "shortcut-keys" : slug;
  const panel = page.locator("#" + section).locator('xpath=following::*[@role="tabpanel"][1]');
  await panel.scrollIntoViewIfNeeded();
  const control = panel.locator(zoom ? '[aria-label="Zoom"]' : '[data-slot="' + slug + '"]').first();
  await control.waitFor();
  await page.waitForTimeout(500);
  const box = await (zoom ? control : control.locator("..")).boundingBox();
  if (zoom) await page.addStyleTag({ content: `
    body * { visibility: hidden !important }
    [aria-label="Zoom"], [aria-label="Zoom"] * { visibility: visible !important }
  ` });
  const padding = zoom ? 36 : 20;
  return { x: box.x + await page.evaluate(() => scrollX) - padding,
    y: box.y + await page.evaluate(() => scrollY) - padding,
    width: box.width + padding * 2, height: box.height + padding * 2 };
}

async function captureLive(browser, id) {
  const [source, slug] = id.split("/");
  const compact = ["gooey-waitlist", "speed-counter", "imagine-dock", "pixel-prompt-button", "fluid-notch",
    "preview-slider", "voice-orb", "paper-plane-send", "direction-aware-selection", "image-particles"];
  const viewport = source === "@diceui" ? { width: 1350, height: 850 }
    : slug === "matrix-trail" ? { width: 320, height: 180 }
    : compact.includes(slug) ? { width: 480, height: 250 } : { width: 800, height: 540 };
  for (const mode of ["light", "dark"]) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
    const clip = await liveExample(page, source, slug, mode);
    const session = await page.context().newCDPSession(page);
    const { data } = await session.send("Page.captureScreenshot", {
      format: "webp", quality: 87, clip: { ...clip, scale: clip.x || clip.y ? 1 : Math.min(3, 1040 / clip.width) }, captureBeyondViewport: true,
    });
    const file = new URL(`../src/design-system/registry-examples/${id.slice(1)}-${mode}.webp`, import.meta.url);
    await writeFile(file, Buffer.from(data, "base64"));
    await page.close();
  }
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const id of ids) {
    if (id.startsWith("@aceternity/") || id.startsWith("@diceui/")) {
      await captureLive(browser, id);
      continue;
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 1050 }, deviceScaleFactor: 2 });
    await capture(page, id);
    await page.close();
  }
} finally {
  await browser.close();
}
