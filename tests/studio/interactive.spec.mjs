import { test, expect, origin, serveApp, openDesigner, twoFrames } from "./app.mjs";
import { join } from "node:path";
import { installTauri } from "./tauri.mjs";

const button = (container, name) => container.getByRole("button", { name, exact: true });
const player = (page) => page.getByRole("dialog", { name: "Reprodução do protótipo" });
async function review(page, view) {
  const dir = process.env.BRAID_STUDIO_SCREENSHOTS;
  if (dir) await page.screenshot({ path: join(dir, `interactive-${page.viewportSize().width}-${view}.png`), animations: "disabled" });
}

/** Layers being played, without the ones fading out. */
const played = (page, id) => player(page).locator(`[data-playing] [data-fig-layer="${id}"]`);

// Runs in the page. A carousel with three variants, a switch with hover and press, and a second screen.
function installComponents() {
  const solid = (r, g, b) => [{ paintType: "SOLID", color: { r, g, b, a: 1 }, opacity: 1, visible: true }];
  const base = {
    docId: "app", nodeType: "FRAME", x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, visible: true, cornerRadius: 0, cornerRadii: null,
    fills: [], strokes: [], strokeWeight: 0, effects: [], children: [], boundVariables: {}, variantProperties: {}, autoLayout: null, text: null, instanceRef: null, isComponentSet: false, interactions: [],
  };
  const swap = (trigger, destinationId, fields) => ({
    id: `${trigger}-${destinationId}`, trigger, action: "SWAP_STATE", destinationId, transition: "DISSOLVE", durationMs: 120, easing: "OUT_CUBIC", ...fields,
  });
  const instance = (id, name, of, fields) => {
    const rename = (child) => ({ ...child, id: `${id}-${child.id}`, children: child.children.map(rename) });
    return { ...structuredClone(of), id, name, nodeType: "INSTANCE", x: 0, y: 0, children: structuredClone(of.children).map(rename),
      instanceRef: { symbolId: of.id, componentName: of.name, overrides: {}, resolution: "local", componentKey: null, sourceDocId: "app" }, ...fields };
  };
  const set = (id, name, y, children) => ({ ...base, id, name, y, width: 1200, height: 300, isComponentSet: true, children });
  const slide = (n, slot) => ({ ...base, id: `v${slot.of}-s${n}`, name: `Slide ${n}`, x: slot.x, width: 100, height: 100, fills: solid(n === 1 ? 1 : 0, n === 2 ? 1 : 0, n === 3 ? 1 : 0),
    interactions: slot.x === 100 ? [swap("DRAG", `v${(slot.of % 3) + 1}`), swap("DRAG", `v${((slot.of + 1) % 3) + 1}`)] : [] });
  // Variant N shows slide N in the middle, the previous on the left and the next on the right.
  const variants = [1, 2, 3].map((n) => ({
    ...base, id: `v${n}`, name: `Slide=${n}`, nodeType: "SYMBOL", x: n * 320, width: 300, height: 140,
    interactions: window.interval ? [swap("AFTER_TIMEOUT", `v${(n % 3) + 1}`, { timeoutMs: window.interval })] : [],
    children: [
      slide(((n + 1) % 3) + 1, { of: n, x: 0 }), slide(n, { of: n, x: 100 }), slide((n % 3) + 1, { of: n, x: 200 }),
      { ...base, id: `v${n}-next`, name: "Avançar", x: 120, y: 110, width: 60, height: 24, fills: solid(0, 0, 0), interactions: [swap("ON_CLICK", `v${(n % 3) + 1}`)] },
    ],
  }));
  const state = (id, name, interactions) => ({ ...base, id, name, nodeType: "SYMBOL", width: 80, height: 40, fills: solid(0.5, 0.5, 0.5), interactions });
  const states = [
    state("off", "Estado=Normal", [swap("ON_HOVER", "over"), swap("ON_PRESS", "down")]),
    state("over", "Estado=Mouse", [swap("ON_PRESS", "down"), swap("ON_CLICK", "on")]),
    state("down", "Estado=Pressionado", []), state("on", "Estado=Ligado", [swap("ON_CLICK", "off")]),
  ];
  // Here the layer that reacts is inside the variant, so the swap replaces the very layer being pressed.
  const inner = (id, name, interactions) => ({ ...state(id, name, []), children: [{ ...base, id: `${id}-knob`, name: "Botão", width: 40, height: 40, fills: solid(0, 0, 0), interactions }] });
  const inners = [
    inner("idle", "Botão=Normal", [swap("ON_PRESS", "pressed"), swap("ON_CLICK", "done")]),
    inner("pressed", "Botão=Pressionado", []), inner("done", "Botão=Feito", []),
  ];
  const carousel = instance("carousel", "Carrossel", variants[0], { x: 50, y: 20 });
  carousel.children[1].fills = solid(1, 1, 0); // the person changed the color of slide 1 in this instance
  const screen = { ...base, id: "home", name: "Início", width: 400, height: 300, fills: solid(1, 1, 1), clipsContent: true, children: [
    carousel, instance("toggle", "Chave", states[0], { x: 50, y: 200 }), instance("inner", "Interno", inners[0], { x: 180, y: 200 }),
    { ...base, id: "exit", name: "Sair", x: 300, y: 200, width: 60, height: 40, fills: solid(0, 0, 0),
      interactions: [{ ...swap("ON_CLICK", "end"), action: "NAVIGATE", transition: "INSTANT_TRANSITION" }] },
  ] };
  window.prototypeDocument = {
    id: "app", name: "App.fig", role: "screen", filePath: null, images: {}, components: [], variables: [], variableCollections: [], nodeCount: 40,
    pages: [{ ...base, id: "page", nodeType: "CANVAS", name: "Telas", width: 0, height: 0, children: [
      screen, { ...base, id: "end", name: "Fim", x: 500, width: 400, height: 300, fills: solid(1, 1, 1) },
      set("slides", "Carrossel", 400, variants), set("states", "Chave", 800, states), set("inners", "Interno", 1200, inners),
    ] }],
  };
}

async function open(page, interval, setup, value) {
  await serveApp(page);
  await page.addInitScript((value) => { window.interval = value; }, interval);
  await page.addInitScript(installTauri);
  await page.addInitScript(installComponents);
  await page.goto(origin);
  if (setup) await page.evaluate(setup, value);
  await button(page, "Abrir projeto").click();
  await button(page, "Criar tela em branco").click();
  await openDesigner(page, "prototype");
}

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
  expect(await page.evaluate(() => window.unexpectedCommands)).toEqual([]);
});

/** Name and color of the slide in the middle. */
const middle = (page) => played(page, "carousel").evaluate((host) => {
  const center = host.getBoundingClientRect().x + host.getBoundingClientRect().width / 2;
  const slide = [...host.querySelectorAll(":scope > [data-fig-layer]")].find((el) => {
    const box = el.getBoundingClientRect();
    return box.height > 60 && box.x < center && box.right > center;
  });
  return getComputedStyle(slide).backgroundColor;
});
const YELLOW = "rgb(255, 255, 0)", GREEN = "rgb(0, 255, 0)", BLUE = "rgb(0, 0, 255)";

test("prototype scroll areas honor each axis, offsets and pinned layers only during playback", async ({ page }) => {
  await open(page, undefined, () => {
    const home = window.prototypeDocument.pages[0].children[0];
    const frame = (id, fields = {}) => ({ ...home, id, name: id, width: 100, height: 120, children: [], ...fields });
    home.children = ["VERTICAL", "HORIZONTAL", "BOTH"].map((direction, index) => frame(direction, {
      x: index * 120, scrollDirection: direction, scrollOffset: { x: 20, y: 30 },
      children: [
        frame(direction + "-content", { width: 400, height: 400 }),
        frame(direction + "-fixed", { x: 10, y: 5, width: 40, height: 15, scrollBehavior: "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" }),
        frame(direction + "-sticky", { x: 10, y: 60, width: 40, height: 15, scrollBehavior: "STICKY_SCROLLS" }),
      ],
    }));
  });
  await expect(page.locator("[data-prototype-scroll]")).toHaveCount(0);
  await button(page, "Reproduzir").click();
  const scroller = (id) => player(page).locator(`[data-prototype-scroll="${id}"]`);
  const position = (id) => scroller(id).evaluate((el) => [el.scrollLeft, el.scrollTop]);
  await expect(scroller("VERTICAL")).toBeVisible();
  expect(await position("VERTICAL")).toEqual([0, 30]);
  expect(await position("HORIZONTAL")).toEqual([20, 0]);
  expect(await position("BOTH")).toEqual([20, 30]);
  const bounds = await played(page, "BOTH").boundingBox();
  const relative = (layer) => played(page, "BOTH-" + layer).boundingBox().then(({ x, y }) => [x - bounds.x, y - bounds.y]);
  expect(await relative("fixed")).toEqual([10, 5]);
  expect(await relative("sticky")).toEqual([0, 30]);
  await scroller("BOTH").evaluate((el) => el.scrollTo(80, 100));
  await expect.poll(() => relative("sticky")).toEqual([0, 0]);
  expect(await relative("fixed")).toEqual([10, 5]);
  expect(await relative("content")).toEqual([-80, -100]);
  await button(player(page), "Reiniciar").click();
  await expect.poll(() => position("BOTH")).toEqual([20, 30]);
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

test("a long prototype keeps fixed and sticky layers in the stage as it scrolls", async ({ page }) => {
  await open(page, undefined, () => {
    const home = window.prototypeDocument.pages[0].children[0];
    home.height = 2200;
    home.children = [
      { ...home, id: "fixed", height: 30, y: 10, children: [], scrollBehavior: "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" },
      { ...home, id: "sticky", height: 30, y: 100, children: [], scrollBehavior: "STICKY_SCROLLS" },
    ];
  });
  await button(page, "Reproduzir").click();
  const stage = player(page).locator("[data-prototype-stage]").first();
  await expect(played(page, "sticky")).toBeVisible();
  const { y } = await stage.boundingBox();
  await stage.evaluate((el) => el.scrollTop = 220);
  await expect.poll(async () => (await played(page, "sticky").boundingBox()).y).toBeCloseTo(y);
  expect((await played(page, "fixed").boundingBox()).y).toBeCloseTo(y + 10);
});

test("a carousel advances by click and keyboard, keeps the changes of the instance and never edits the document", async ({ page }) => {
  await open(page);
  await button(page, "Reproduzir").click();
  await expect.poll(() => middle(page)).toBe(YELLOW);
  await button(played(page, "carousel"), "Avançar. Trocar para Slide=2").click();
  await expect.poll(() => middle(page)).toBe(GREEN);
  const next = button(played(page, "carousel"), "Avançar. Trocar para Slide=3");
  await next.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => middle(page)).toBe(BLUE);
  await expect(button(played(page, "carousel"), "Avançar. Trocar para Slide=1")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => middle(page)).toBe(YELLOW);
  await expect(button(player(page), "Voltar")).toBeDisabled();
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

test("dragging the slide runs its first link, whatever the direction, and is not a click", async ({ page }) => {
  await open(page);
  await button(page, "Reproduzir").click();
  await expect.poll(() => middle(page)).toBe(YELLOW);
  const drag = async (distance) => {
    const box = await played(page, "carousel").boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height * 0.3];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + distance * box.width, y + 2, { steps: 5 });
    await page.mouse.up();
  };
  await drag(-0.6);
  await expect.poll(() => middle(page)).toBe(GREEN);
  await drag(0.6);
  await expect.poll(() => middle(page)).toBe(BLUE);
  await drag(0.01);
  await expect.poll(() => middle(page)).toBe(BLUE);
});

test("a gesture reaches the highest link for it, under frames and under layers with other triggers", async ({ page }) => {
  await open(page, undefined, () => {
    const home = window.prototypeDocument.pages[0].children[0];
    const frame = (id, fields) => ({ ...home, id, name: id, width: 400, height: 300, fills: [], clipsContent: false, interactions: [], children: [], ...fields });
    const [click] = home.children.find((node) => node.id === "exit").interactions;
    home.children.push(frame("sheet", { children: [frame("note", { width: 10, height: 10 })] }),
      frame("hint", { interactions: [{ ...click, trigger: "MOUSE_ENTER", action: "OVERLAY", destinationId: "gone" }], children: [frame("dot", { width: 10, height: 10 })] }));
  });
  const stage = player(page).locator("[data-prototype-stage]").first();
  const center = async (id) => {
    const { x, y, width, height } = await played(page, id).boundingBox();
    return { x: x + width / 2, y: y + height * 0.3, width };
  };
  await button(page, "Reproduzir").click();
  // The drag, the press and the click belong to layers under both frames.
  await expect.poll(() => middle(page)).toBe(YELLOW);
  const slide = await center("carousel");
  await page.mouse.move(slide.x, slide.y);
  await page.mouse.down();
  await page.mouse.move(slide.x - slide.width * 0.6, slide.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => middle(page)).toBe(GREEN);
  const knob = await center("inner");
  await page.mouse.move(knob.x - 20, knob.y);
  await page.mouse.down();
  await expect(played(page, "inner/pressed-knob")).toBeVisible();
  await page.mouse.up();
  await expect(played(page, "inner/done-knob")).toBeVisible();
  const exit = await center("exit");
  await page.mouse.move(exit.x, exit.y);
  await expect.poll(() => stage.evaluate((el) => getComputedStyle(el).cursor)).toBe("pointer");
  await page.mouse.click(exit.x, exit.y);
  await expect(played(page, "end")).toBeVisible();
});

test("an open overlay still covers the links of the screen behind it", async ({ page }) => {
  await open(page, undefined, () => {
    const screens = window.prototypeDocument.pages[0].children;
    const exit = screens[0].children.find((node) => node.id === "exit");
    const end = screens.find((node) => node.id === "end");
    Object.assign(exit.interactions[0], { action: "OVERLAY" });
    screens.push({ ...end, id: "other", name: "Outra", x: 1000 });
    screens[0].children.push({ ...exit, id: "behind", name: "behind", x: 0, y: 0, interactions: [{ ...exit.interactions[0], action: "NAVIGATE", destinationId: "other" }] });
  });
  await button(page, "Reproduzir").click();
  const behind = await played(page, "behind").boundingBox();
  await played(page, "exit").click();
  await expect(played(page, "end")).toBeVisible();
  await page.mouse.click(behind.x + 20, behind.y + 20);
  await expect(played(page, "end")).toBeVisible();
  await expect(player(page).locator('[data-fig-layer="other"]')).toHaveCount(0);
});

const dragProgress = (page) => player(page).locator("[data-prototype-stage]").first().evaluate((stage) =>
  stage.getAnimations({ subtree: true }).filter((animation) => animation.playState === "paused")
    .map((animation) => Math.round(100 * animation.currentTime / animation.effect.getTiming().duration)));

/** Keeps the pointer still for long enough that releasing it is not a flick. */
const hold = (page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 150)));

test("dragging scrubs a dissolve across the visible instance and releasing finishes it", async ({ page }) => {
  await open(page);
  await button(page, "Reproduzir").click();
  await player(page).getByLabel("Escala").selectOption("width");
  const box = await played(page, "carousel").boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height * 0.3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - box.width / 4, y);
  await expect.poll(() => dragProgress(page)).toEqual([25]);
  await page.mouse.move(x - box.width / 2 - 1, y);
  await twoFrames(page);
  expect(await dragProgress(page)).toEqual([50]);
  await hold(page);
  await page.mouse.up();
  await expect(player(page).locator("[data-fig-layer='carousel']")).toHaveCount(1);
  expect(await middle(page)).toBe(GREEN);
});

test("opening and closing an overlay follow the drag and cancellation restores it immediately", async ({ page }) => {
  await open(page, undefined, () => {
    const [home, overlay] = window.prototypeDocument.pages[0].children;
    const opener = home.children.find((node) => node.id === "exit");
    opener.interactions.push({ ...opener.interactions[0] });
    Object.assign(opener.interactions[0], {
      trigger: "DRAG", action: "OVERLAY", transition: "MOVE_FROM_BOTTOM", durationMs: 400, easing: "LINEAR",
    });
    overlay.children = [{ ...opener, id: "dismiss", interactions: [{
      ...opener.interactions[0], action: "CLOSE", destinationId: null, transition: "MOVE_OUT_TO_BOTTOM",
    }] }];
  });
  await button(page, "Reproduzir").click();
  const stage = player(page).locator("[data-prototype-stage]");
  const drag = async (id) => {
    const box = await played(page, id).boundingBox();
    await stage.evaluate((el) => el.addEventListener("pointerdown", (event) => {
      window.dragPointer = event.pointerId;
    }, { once: true }));
    await page.mouse.move(box.x + 15, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 15, box.y + (id === "exit" ? 10 : 30));
    await expect.poll(() => dragProgress(page)).toEqual([25]);
    return () => page.mouse.move(box.x + 15, box.y + (id === "exit" ? -10 : 50)).then(() => page.mouse.up());
  };
  const finishOpening = await drag("exit");
  await finishOpening();
  await expect.poll(() => stage.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  await drag("dismiss");
  await stage.evaluate((el) => el.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: window.dragPointer })));
  await page.mouse.up();
  await twoFrames(page);
  await expect(played(page, "dismiss")).toBeVisible();
  expect(await stage.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  const finishClosing = await drag("dismiss");
  await finishClosing();
  await expect(stage.locator("[data-overlay-backdrop]")).toHaveCount(0);
  await expect(played(page, "exit")).toBeFocused();
});

test("reduced motion swaps immediately but defers the carousel timer until release", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await open(page, 60000);
  await button(page, "Reproduzir").click();
  const box = await played(page, "carousel").boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height * 0.3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - box.width / 2 - 1, y);
  await expect.poll(() => middle(page)).toBe(GREEN);
  await expect(player(page).locator("[data-fig-layer='carousel']")).toHaveCount(1);
  await page.clock.fastForward(61000);
  await twoFrames(page);
  expect(await middle(page)).toBe(GREEN);
  await page.mouse.up();
  await twoFrames(page);
  await page.clock.fastForward(61000);
  await expect.poll(() => middle(page)).toBe(BLUE);
});

test("cancelling a vertical drag restores the screen and focus without clicking", async ({ page }) => {
  await open(page, undefined, () => {
    const home = window.prototypeDocument.pages[0].children[0];
    home.height = 2200;
    const exit = home.children.find((node) => node.id === "exit");
    exit.y = 1200;
    exit.interactions.push({ ...exit.interactions[0], id: "drag", trigger: "DRAG", transition: "DISSOLVE" });
  });
  await button(page, "Reproduzir").click();
  const exit = played(page, "exit");
  const stage = player(page).locator("[data-prototype-stage]");
  await exit.scrollIntoViewIfNeeded();
  await stage.evaluate((el) => el.addEventListener("pointerdown", (event) => {
    window.dragPointer = event.pointerId;
  }, { once: true }));
  const box = await exit.boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height * 0.75);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height * 0.25);
  await expect(played(page, "end")).toBeVisible();
  await expect.poll(() => dragProgress(page)).toEqual([50, 50]);
  await stage.evaluate((el) => el.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: window.dragPointer })));
  await page.mouse.up();
  await expect(exit).toBeFocused();
  expect((await exit.boundingBox()).y).toBeCloseTo(box.y);
  await expect(button(player(page), "Voltar")).toBeDisabled();
  await expect(played(page, "end")).toHaveCount(0);
  await exit.click();
  await expect(played(page, "end")).toBeVisible();
});

test("hover and press last as long as the gesture and do not flicker under a still pointer", async ({ page }) => {
  await open(page);
  await button(page, "Reproduzir").click();
  const toggle = played(page, "toggle");
  await expect(toggle).toBeVisible();
  await page.evaluate(() => {
    window.changes = 0;
    new MutationObserver(() => { window.changes += 1; }).observe(document.querySelector("dialog[open]"), { subtree: true, childList: true });
  });
  // The variant is only visible in the label of its click, so the accessible name tells which one is on.
  await toggle.hover();
  await expect(button(player(page), "Chave. Trocar para Estado=Ligado")).toHaveCount(1);
  await expect(player(page).locator("[data-fig-layer='toggle']")).toHaveCount(1); // the fade has ended
  const settled = await page.evaluate(() => window.changes);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.changes)).toBe(settled);
  await page.mouse.down();
  await expect(button(player(page), "Chave. Trocar para Estado=Ligado")).toHaveCount(0);
  await page.mouse.move(5, 300);
  await page.mouse.up();
  await expect(button(player(page), /^Chave/)).toHaveCount(0);
  await toggle.click();
  await expect(button(player(page), "Chave. Trocar para Estado=Normal")).toHaveCount(1);
  await page.mouse.move(5, 300);
  await page.waitForTimeout(200);
  await expect(button(player(page), "Chave. Trocar para Estado=Normal")).toHaveCount(1);
});

test("the pointer is over every layer under it, also the ones that another layer covers", async ({ page }) => {
  await open(page, undefined, () => {
    const home = window.prototypeDocument.pages[0].children[0];
    const toggle = home.children.find((layer) => layer.id === "toggle");
    home.children.push({ ...toggle, id: "above", name: "Chave de cima", x: toggle.x + 40 });
  });
  await button(page, "Reproduzir").click();
  const over = button(player(page), /^Chave.*Trocar para Estado=Ligado$/);
  await played(page, "above").hover({ position: { x: 10, y: 10 } });
  await expect(over).toHaveCount(2);
  await played(page, "above").hover({ position: { x: 60, y: 10 } });
  await expect(over).toHaveCount(1);
});

test("when the pointer enters two layers that open an overlay, the highest one opens its own", async ({ page }) => {
  await open(page, undefined, () => {
    const screens = window.prototypeDocument.pages[0].children;
    const home = screens[0];
    const [click] = home.children.find((node) => node.id === "exit").interactions;
    const overlay = (id) => ({ ...home, id, name: id, width: 100, height: 100, interactions: [], children: [] });
    const opener = (id, x, to) => ({ ...home, id, name: id, x, y: 320, width: 80, height: 40, interactions: [{ ...click, id, trigger: "MOUSE_ENTER", action: "OVERLAY", destinationId: to }], children: [] });
    const shut = opener("shut", 0);
    Object.assign(shut.interactions[0], { action: "CLOSE", destinationId: null });
    screens.push(overlay("Debaixo"), { ...overlay("De cima"), width: 200, height: 400, children: [shut, opener("next", 40, "Outro")] }, overlay("Outro"));
    home.children.push(opener("low", 20, "Debaixo"), opener("high", 60, "De cima"));
  });
  await button(page, "Reproduzir").click();
  await played(page, "high").hover({ position: { x: 10, y: 10 } });
  await expect(played(page, "De cima")).toBeVisible();
  await expect(played(page, "Debaixo")).toHaveCount(0);
  await played(page, "next").hover({ position: { x: 10, y: 10 } });
  await expect(played(page, "Outro")).toBeVisible();
});

test("stepping to another screen puts back the variant that the hover was showing", async ({ page }) => {
  await open(page, undefined, () => {
    const [home] = window.prototypeDocument.pages[0].children;
    home.children = home.children.filter((layer) => layer.id !== "exit"); // without it, the page is not guided
  });
  await button(page, "Reproduzir").click();
  const hovering = button(player(page), "Chave. Trocar para Estado=Ligado");
  await played(page, "toggle").hover();
  await expect(hovering).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(played(page, "end")).toBeVisible();
  await page.mouse.move(5, 300);
  await page.keyboard.press("ArrowLeft");
  await expect(played(page, "toggle")).toBeVisible();
  await expect(hovering).toHaveCount(0);
  await played(page, "toggle").hover({ position: { x: 10, y: 10 } });
  await expect(hovering).toHaveCount(1);
});

test("a hover works again after the keyboard leaves and comes back under a still pointer", async ({ page }) => {
  await open(page, undefined, () => {
    const [home] = window.prototypeDocument.pages[0].children;
    home.children = home.children.filter((layer) => layer.id !== "exit"); // without it, the page is not guided
  });
  await button(page, "Reproduzir").click();
  const hovering = button(player(page), "Chave. Trocar para Estado=Ligado");
  for (const [x, keys] of [[10, ["ArrowRight", "ArrowLeft"]], [20, ["r"]], [30, []]]) {
    await played(page, "toggle").hover({ position: { x, y: 10 } });
    await expect(hovering).toHaveCount(1);
    for (const key of keys) {
      await page.keyboard.press(key);
      await expect(hovering).toHaveCount(0);
    }
  }
});

test("a press on a layer inside the instance goes back on release and still counts as a click", async ({ page }) => {
  await open(page);
  await button(page, "Reproduzir").click();
  const box = await played(page, "inner").boundingBox();
  const knob = (variant) => played(page, "inner").locator(`[data-fig-layer="inner/${variant}-knob"]`);
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await expect(knob("pressed")).toHaveCount(1);
  await page.mouse.up();
  await expect(knob("done")).toHaveCount(1);
  await button(page, "Reiniciar").click();
  await page.mouse.move(box.x + 11, box.y + 10);
  await page.mouse.down();
  await expect(knob("pressed")).toHaveCount(1);
  // Released outside: the press ends without a click.
  await page.mouse.move(box.x + 11, box.y - 60);
  await page.mouse.up();
  await expect(played(page, "inner").locator('[data-fig-layer="inner-idle-knob"]')).toHaveCount(1);
});

test("the carousel advances by itself, and leaving, restarting or closing stops the old interval", async ({ page }) => {
  await open(page, 700);
  await button(page, "Reproduzir").click();
  await expect.poll(() => middle(page)).toBe(YELLOW);
  for (const color of [GREEN, BLUE, YELLOW]) await expect.poll(() => middle(page), { intervals: [50] }).toBe(color);
  await button(player(page), "Reiniciar").click();
  await page.waitForTimeout(400);
  await button(player(page), "Reiniciar").click();
  await page.waitForTimeout(400); // the first interval would have ended by now
  expect(await middle(page)).toBe(YELLOW);
  await button(player(page), "Sair. Ir para Fim").click();
  await page.waitForTimeout(900);
  await button(player(page), "Voltar").click();
  await expect(played(page, "carousel")).toBeVisible();
  await button(player(page), "Fechar").click();
  await page.waitForTimeout(900);
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

test("the panel creates a swap, offers only variants of the component and the triggers it accepts", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: /^Layers/ }).click();
  const layers = page.getByRole("complementary").first();
  const patch = () => page.evaluate(() => window.editorRequests.at(-1).ops[0]);
  await button(layers, "Expandir Início").click();
  await layers.getByRole("button", { name: "Expandir Carrossel", exact: true }).first().click();
  await layers.getByText("Avançar", { exact: true }).first().click();
  const item = page.getByRole("group", { name: "Ligação 1" });
  const variant = item.getByRole("combobox", { name: "Variante", exact: true });
  await expect(variant.getByRole("option")).toHaveText(["Slide=2", "Slide=3"]);
  await variant.selectOption({ label: "Slide=3" });
  await item.getByLabel("Transição").selectOption("SMART_ANIMATE");
  await item.getByLabel("Ritmo").selectOption("GENTLE_SPRING");
  expect((await patch()).patch.interactions[0]).toMatchObject({ transition: "SMART_ANIMATE", easing: "GENTLE_SPRING" });
  expect((await patch()).patch.interactions[0]).toMatchObject({ action: "SWAP_STATE", destinationId: "v3" });
  await item.getByLabel("Gatilho").selectOption({ label: "Ao passar o mouse" });
  expect((await patch()).patch.interactions[0]).toMatchObject({ trigger: "ON_HOVER", destinationId: "v3" });
  // Figma only changes the screen with triggers that do not go back by themselves.
  await item.getByRole("combobox", { name: "Ação", exact: true }).selectOption({ label: "Voltar" });
  expect((await patch()).patch.interactions[0]).toMatchObject({ trigger: "ON_CLICK", action: "BACK", destinationId: null });
  await expect(item.getByLabel("Gatilho").getByRole("option", { name: "Ao passar o mouse" })).toHaveCount(0);
  await expect(item.getByLabel("Gatilho").getByRole("option", { name: "Após um intervalo" })).toHaveCount(0);

  await layers.getByText("Início", { exact: true }).first().click();
  await button(page, "Adicionar ligação").click();
  await expect(item.getByRole("combobox", { name: "Ação", exact: true }).getByRole("option", { name: "Trocar variante" })).toHaveCount(0);
  await item.getByLabel("Gatilho").selectOption({ label: "Após um intervalo" });
  expect((await patch()).patch.interactions[0]).toMatchObject({ trigger: "AFTER_TIMEOUT", timeoutMs: 800 });
  await item.getByLabel("Intervalo (ms)").fill("2500");
  await item.getByLabel("Intervalo (ms)").press("Enter");
  await expect(item.getByLabel("Intervalo (ms)")).toHaveValue("2500");
  expect((await patch()).patch.interactions[0]).toMatchObject({ trigger: "AFTER_TIMEOUT", timeoutMs: 2500, destinationId: "end" });
  await review(page, "panel");
});

test("drawing over an instance adds the layer to the screen, not to the instance", async ({ page }) => {
  await open(page);
  await page.getByRole("complementary").first().getByText("Início", { exact: true }).first().click();
  const canvas = page.getByRole("region", { name: /Canvas editor/ });
  await canvas.getByTitle(/Alternar engine|alternar para DOM/).click(); // only this engine has an element per layer
  const slide = canvas.locator('[data-fig-layer="carousel-v1-s1"]').first();
  const box = await slide.boundingBox();
  await page.keyboard.press("r");
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.editorRequests.length)).toBe(1);
  const op = await page.evaluate(() => window.editorRequests[0].ops[0]);
  expect([op.op, op.parentId, op.spec.nodeType]).toEqual(["create_node", "home", "RECTANGLE"]);
  // Slide 1 is 100 to the right of the carousel, which is at 50, 20.
  expect(Math.abs(op.spec.x - 154)).toBeLessThan(5);
  expect(Math.abs(op.spec.y - 24)).toBeLessThan(5);
});

test("Smart Animate matches a slide across variant IDs and keeps the active instance interactive", async ({ page }) => {
  await open(page, undefined, () => {
    const [home, , slides] = window.prototypeDocument.pages[0].children;
    for (const node of [home.children[0], slides.children[0]]) {
      Object.assign(node.children[3].interactions[0], { transition: "SMART_ANIMATE", durationMs: 2000, easing: "LINEAR" });
    }
  });
  await button(page, "Reproduzir").click();
  await player(page).getByLabel("Escala").selectOption("actual");
  await button(played(page, "carousel"), "Avançar. Trocar para Slide=2").click();
  const x = await played(page, "carousel").evaluate((host) => {
    const slide = host.querySelector('[data-fig-layer$="v2-s2"]');
    for (const animation of slide.getAnimations()) {
      animation.pause();
      animation.currentTime = 1000;
    }
    return slide.getBoundingClientRect().x - host.getBoundingClientRect().x;
  });
  expect(x).toBeCloseTo(150, 0);
  await button(played(page, "carousel"), "Avançar. Trocar para Slide=3").click();
  await expect.poll(() => middle(page)).toBe(BLUE);
  expect(await page.evaluate(() => window.editorRequests)).toEqual([]);
});

for (const current of [true, false]) {
  test(`a screen opens ${current ? "where it was left" : "at the top or at the place of the one before"}, as the rule of its links says`, async ({ page }) => {
    await open(page, undefined, (version) => {
      const { children } = window.prototypeDocument.pages[0];
      const [home] = children;
      const exit = home.children.find((node) => node.id === "exit");
      const list = (id) => ({ ...home, id, name: "Lista", x: 20, y: 300, width: 200, height: 100, scrollDirection: "VERTICAL", interactions: [],
        children: [{ ...home, id: id + "-content", name: "Conteúdo", x: 0, y: 0, width: 200, height: 900, children: [], interactions: [] }] });
      const go = (from, to, y, action) => ({ ...exit, id: `${from}-${to}${y}`, name: to, x: 20, y, interactions: [{ ...exit.interactions[0], trigger: "ON_CLICK",
        transition: "INSTANT_TRANSITION", destinationId: to, source: { ...version, actions: [action] } }] });
      const screen = (id, name, ...inside) => ({ ...home, id, name, height: 2600, flowStart: null, interactions: [], children: inside });
      // The links stay at the top, and the test presses them without scrolling to them.
      children.splice(0, children.length,
        { ...screen("one", "Compra / 1", list("list-1"), go("one", "two", 40, {}), go("one", "three", 80, { transitionPreserveScroll: true }),
          go("one", "two", 120, { transitionResetScrollPosition: true })), flowStart: home.flowStart },
        screen("two", "Compra / 2", go("two", "one", 40, {})),
        screen("three", "Conta", list("list-3"), go("three", "one", 40, {}), {
          ...go("three", "back", 120, {}), interactions: [{ ...exit.interactions[0], trigger: "ON_CLICK", action: "BACK", destinationId: null,
            transition: "INSTANT_TRANSITION", source: { stateManagementVersion: 1, actions: [{ transitionResetScrollPosition: !!version.stateManagementVersion }] } }] }));
    }, current ? { stateManagementVersion: 1 } : {});
    await button(page, "Reproduzir").click();
    const stage = player(page).locator("[data-prototype-stage]");
    const press = async (id, to) => {
      await played(page, id).evaluate((el) => {
        for (const type of ["pointerdown", "pointerup"]) el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
      });
      await expect(played(page, to)).toBeVisible();
    };
    const scale = () => stage.evaluate((el) => el.querySelector("[data-playing-base]").offsetHeight / 2600);
    const scrollTo = async (top) => stage.evaluate((el, top) => { el.scrollTop = top; }, top * await scale());
    const at = async (top) => expect.poll(async () => await stage.evaluate((el) => el.scrollTop) / await scale()).toBeCloseTo(top, -1);
    const list = (id) => player(page).locator(`[data-prototype-scroll="${id}"]`);
    const listAt = (id) => list(id).evaluate((el) => el.scrollTop);
    await expect(played(page, "one")).toBeVisible();
    await scrollTo(400);
    await list("list-1").evaluate((el) => { el.scrollTop = 250; });

    // "Compra / 2" shares the page of "Compra / 1", and "Conta" has only the list in common.
    await press("one-two40", "two");
    await at(current ? 400 : 0);
    await scrollTo(700);
    await button(player(page), "Voltar").click();
    await expect(played(page, "one")).toBeVisible();
    await at(current ? 700 : 0);
    expect(await listAt("list-1")).toBe(current ? 250 : 0);
    await scrollTo(500);
    await list("list-1").evaluate((el) => { el.scrollTop = 150; });
    await press("one-three80", "three");
    await at(current ? 0 : 500);
    expect(await listAt("list-3")).toBe(150);
    await scrollTo(900);
    await button(player(page), "Voltar").click();
    await expect(played(page, "one")).toBeVisible();
    await at(current ? 500 : 900);
    // A link that comes back has its own rule: what an older link leaves is forgotten, and the option of the top is its own.
    await press("one-three80", "three");
    await scrollTo(300);
    await press("three-back120", "one");
    await at(0);
    await press("one-two120", "two");
    await at(0);

    // Starting again forgets everything.
    await button(player(page), "Reiniciar").click();
    await expect(played(page, "one")).toBeVisible();
    await at(0);
    await press("one-three80", "three");
    await at(0);
    expect(await listAt("list-3")).toBe(0);
  });
}

test("cancelling a Back drag restores the scrolled visit and keeps the previous one", async ({ page }) => {
  await open(page, undefined, () => {
    const [home, end] = window.prototypeDocument.pages[0].children;
    home.height = end.height = 2200;
    const exit = home.children.find((node) => node.id === "exit");
    end.children = [{ ...exit, id: "back", name: "Voltar", y: 800, interactions: [
      { ...exit.interactions[0], trigger: "DRAG", action: "BACK", destinationId: null },
    ] }];
  });
  await button(page, "Reproduzir").click();
  const stage = player(page).locator("[data-prototype-stage]");
  const position = () => stage.evaluate((el) => el.scrollTop);
  await expect(played(page, "exit")).toBeVisible();
  await stage.evaluate((el) => { el.scrollTop = 100; });
  await played(page, "exit").click();
  await expect(played(page, "back")).toBeVisible();
  await stage.evaluate((el) => {
    el.scrollTop = 730;
    el.addEventListener("pointerdown", (event) => { window.dragPointer = event.pointerId; }, { once: true });
  });
  const box = await played(page, "back").boundingBox();
  await page.mouse.move(box.x + 10, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 20);
  await expect(played(page, "exit")).toBeVisible();
  expect(await position()).toBe(100);
  await stage.evaluate((el) => el.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: window.dragPointer })));
  await page.mouse.up();
  await expect(played(page, "back")).toBeVisible();
  expect(await position()).toBe(730);
  await button(player(page), "Voltar").click();
  await expect(played(page, "exit")).toBeVisible();
  expect(await position()).toBe(100);
  await button(player(page), "Reiniciar").click();
  await expect.poll(position).toBe(0);
});

test("a destination timer starts after its incoming animation finishes", async ({ page }) => {
  await page.clock.install();
  await open(page, undefined, () => {
    const [home, end] = window.prototypeDocument.pages[0].children;
    const exit = home.children.find(node => node.id === "exit").interactions[0];
    Object.assign(exit, { transition: "SMART_ANIMATE", durationMs: 10000 });
    end.interactions = [{ ...exit, trigger: "AFTER_TIMEOUT", timeoutMs: 2000, destinationId: home.id, transition: "INSTANT_TRANSITION" }];
  });
  await button(page, "Reproduzir").click();
  await played(page, "exit").click();
  const stage = player(page).locator("[data-prototype-stage]").first();
  await stage.evaluate(el => el.getAnimations({ subtree: true }).forEach(animation => animation.pause()));
  await page.clock.fastForward(3000);
  await twoFrames(page);
  expect(await played(page, "end").count()).toBe(1);
  await stage.evaluate(el => el.getAnimations({ subtree: true }).forEach(animation => animation.finish()));
  await expect(player(page).locator('[data-fig-layer="home"]')).toHaveCount(0);
  await page.clock.fastForward(2500);
  await expect(played(page, "home")).toBeVisible();
});

for (const action of ["OVERLAY", "SWAP"]) {
  test(`an overlay timer waits for its entrance and the backdrop does not shorten it (${action})`, async ({ page }) => {
    await page.clock.install();
    await open(page, undefined, (action) => {
      const [home, end] = window.prototypeDocument.pages[0].children;
      const exit = home.children.find((node) => node.id === "exit");
      const link = exit.interactions[0];
      const enter = { ...link, action, transition: "DISSOLVE", durationMs: 10000 };
      // A swap needs an overlay already open, with the button that replaces it.
      const first = { ...end, id: "first", name: "Primeiro", x: 1000, children: [{ ...exit, id: "swap", interactions: [enter] }] };
      window.prototypeDocument.pages[0].children.push(first);
      exit.interactions = [action === "SWAP" ? { ...link, action: "OVERLAY", destinationId: "first" } : enter];
      end.interactions = [{ ...link, trigger: "AFTER_TIMEOUT", timeoutMs: 2000, action: "CLOSE", destinationId: null }];
      first.overlayBackgroundAppearance = end.overlayBackgroundAppearance = { backgroundType: "SOLID_COLOR", backgroundColor: { r: 0, g: 0, b: 0, a: 0.4 } };
    }, action);
    await button(page, "Reproduzir").click();
    const backdrop = player(page).locator("[data-overlay-backdrop]").last();
    const finish = () => backdrop.evaluate((el) => el.getAnimations({ subtree: true }).forEach((animation) => animation.finish()));
    const enter = async () => {
      await played(page, "exit").click();
      if (action === "SWAP") await played(page, "swap").click();
      await expect(played(page, "end")).toBeVisible();
      expect(await backdrop.evaluate((el) => {
        const animations = el.getAnimations({ subtree: true });
        animations.forEach((animation) => animation.pause());
        return animations.length;
        // The background of the overlay that was there first stays.
      })).toBe(action === "SWAP" ? 1 : 2);
    };
    await enter();
    await page.clock.fastForward(3000);
    await twoFrames(page);
    await expect(played(page, "end")).toBeVisible();
    // Leaving during the entrance drops its wait, and opening again starts a new one.
    await button(player(page), "Voltar").click();
    await finish();
    await expect(player(page).locator('[data-fig-layer="end"]')).toHaveCount(0);
    await enter();
    // The backdrop ends first. Only the dialog tells that the overlay arrived.
    await backdrop.evaluate((el) => el.getAnimations()[0]?.finish());
    await twoFrames(page);
    await page.clock.fastForward(3000);
    await twoFrames(page);
    await expect(played(page, "end")).toBeVisible();
    await finish();
    await twoFrames(page);
    await page.clock.fastForward(1000);
    await twoFrames(page);
    await expect(played(page, "end")).toBeVisible();
    await page.clock.fastForward(1000);
    await expect(player(page).locator('[data-fig-layer="end"]')).toHaveCount(0);
  });
}

test("an overlay timer starts at once with reduced motion and again when the overlay above it closes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await open(page, undefined, () => {
    const [home, end] = window.prototypeDocument.pages[0].children;
    const exit = home.children.find((node) => node.id === "exit");
    const link = exit.interactions[0];
    Object.assign(link, { action: "OVERLAY", transition: "DISSOLVE", durationMs: 10000 });
    end.interactions = [{ ...link, trigger: "AFTER_TIMEOUT", timeoutMs: 2000, action: "CLOSE", destinationId: null }];
    end.children = [{ ...exit, id: "more", interactions: [{ ...link, destinationId: "above" }] }];
    window.prototypeDocument.pages[0].children.push({ ...end, id: "above", name: "Acima", x: 1000, interactions: [],
      children: [{ ...exit, id: "less", interactions: [{ ...link, action: "CLOSE", destinationId: null }] }] });
  });
  await button(page, "Reproduzir").click();
  await played(page, "exit").click();
  await played(page, "more").click();
  await page.clock.fastForward(3000);
  await played(page, "less").click();
  await expect(played(page, "end")).toBeVisible();
  await page.clock.fastForward(2000);
  await expect(player(page).locator('[data-fig-layer="end"]')).toHaveCount(0);
});

for (const throughIcon of [false, true]) {
  test(`Smart Animate drag follows the handle's travel${throughIcon ? " through a decorative icon" : ""}`, async ({ page }) => {
    await open(page, undefined, () => {
      const [home, end] = window.prototypeDocument.pages[0].children;
      const handle = home.children.find(node => node.id === "exit");
      Object.assign(handle, { x: 20, width: 55, height: 55 });
      Object.assign(handle.interactions[0], { trigger: "DRAG", transition: "SMART_ANIMATE" });
      home.children = [handle, { ...handle, id: "icon", name: "Arrow", x: 30, y: 220, width: 35, height: 15, interactions: [] }];
      end.children = [{ ...handle, id: "moved", x: 245, interactions: [] }];
    });
    await button(page, "Reproduzir").click();
    const box = await played(page, "exit").boundingBox();
    const x = box.x + 27, y = box.y + (throughIcon ? 27 : 10);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 56, y);
    await twoFrames(page);
    const moved = await played(page, "moved").boundingBox();
    expect(moved?.x).toBeCloseTo(box.x + 56, 0);
    await page.mouse.move(x + 120, y);
    await page.mouse.up();
    await expect.poll(async () => (await played(page, "moved").boundingBox()).x).toBeCloseTo(box.x + 225, 0);
  });
}

test("Smart Animate moves the knob while the instance's stacked solid fills change", async ({ page }) => {
  await open(page, undefined, () => {
    const [home, , , , variants] = window.prototypeDocument.pages[0].children;
    const [idle, , done] = variants.children;
    const instance = home.children.find(child => child.id === "inner");
    const white = { ...idle.children[0].fills[0], color: { r: 1, g: 1, b: 1, a: 1 } };
    const fills = r => [white, { ...white, opacity: 0.8, color: { r, g: 0, b: 0, a: 1 } }];
    idle.fills = instance.fills = fills(0);
    done.fills = fills(1);
    done.children[0].x = 40;
    instance.children[0].interactions = idle.children[0].interactions = [
      { ...idle.children[0].interactions[1], transition: "SMART_ANIMATE", easing: "LINEAR", durationMs: 5000 },
    ];
  });
  await button(page, "Reproduzir").click();
  await played(page, "inner-idle-knob").click();
  const knob = played(page, "inner/done-knob");
  const middle = await knob.evaluate(el => {
    const host = el.closest('[data-fig-layer="inner"]');
    for (const animation of host.getAnimations({ subtree: true })) {
      animation.pause();
      animation.currentTime = 2500;
    }
    return [el.getBoundingClientRect().left - host.getBoundingClientRect().left, getComputedStyle(host).backgroundColor];
  });
  expect(middle).toEqual([20, "rgb(153, 51, 51)"]);
});

/** Holds every animation of the player halfway. */
const halfway = (page, duration) => player(page).evaluate((dialog, time) => {
  for (const animation of dialog.getAnimations({ subtree: true })) {
    animation.pause();
    animation.currentTime = time;
  }
}, duration / 2);

test("Smart Animate interpolates borders, vector strokes, shadows and blurs, also when one side has none", async ({ page }) => {
  await open(page, undefined, () => {
    const [home, end] = window.prototypeDocument.pages[0].children;
    const exit = home.children.find((node) => node.id === "exit");
    Object.assign(exit.interactions[0], { transition: "SMART_ANIMATE", easing: "LINEAR", durationMs: 5000 });
    const [white, black, red] = [end.fills, exit.fills, [{ ...exit.fills[0], color: { r: 1, g: 0, b: 0, a: 1 } }]];
    const layer = (id, name, fields) => ({ ...exit, id, name, x: 20, y: 20, interactions: [], fills: white, ...fields });
    const effect = (effectType, radius, offsetY = 0) => ({ effectType, visible: true, radius, offsetX: 0, offsetY, spread: 0, color: { r: 0, g: 0, b: 0, a: 1 } });
    const icon = { nodeType: "VECTOR", vectorPaths: [{ data: "M0 0L40 40", windingRule: "nonzero", isStroke: true }] };
    const label = { nodeType: "TEXT", text: { characters: "Olá", fontFamily: "Inter", fontSize: 14, fontWeight: 400, fontStyle: "Regular", textAlign: "LEFT" } };
    home.children = [exit,
      layer("card-a", "Card", { strokes: black, strokeWeight: 2, effects: [effect("DROP_SHADOW", 4, 2), effect("BACKGROUND_BLUR", 4)] }),
      layer("gone-a", "Gone", { strokes: black, strokeWeight: 4, effects: [effect("LAYER_BLUR", 8)] }),
      layer("icon-a", "Icon", { ...icon, strokes: black, strokeWeight: 2 }),
      layer("label-a", "Label", { ...label, fills: black }),
    ];
    end.children = [
      layer("card-b", "Card", { strokes: red, strokeWeight: 6, effects: [effect("DROP_SHADOW", 20, 10), effect("BACKGROUND_BLUR", 12)] }),
      layer("gone-b", "Gone"),
      layer("icon-b", "Icon", { ...icon, strokes: red, strokeWeight: 6 }),
      layer("label-b", "Label", { ...label, fills: red, strokes: red, strokeWeight: 4 }),
    ];
  });
  await button(page, "Reproduzir").click();
  await played(page, "exit").click();
  await expect(played(page, "card-b")).toBeAttached();
  await halfway(page, 5000);
  const styles = (id, selector, ...properties) => played(page, id).evaluate((el, [selector, properties]) => {
    const style = getComputedStyle(selector ? el.querySelector(selector) : el);
    return properties.map((property) => style.getPropertyValue(property));
  }, [selector, properties]);
  expect(await styles("card-b", "[data-fig-stroke]", "border-top-color", "border-top-width")).toEqual(["rgb(128, 0, 0)", "4px"]);
  expect(await styles("card-b", null, "box-shadow", "backdrop-filter")).toEqual(["rgb(0, 0, 0) 0px 6px 12px 0px", "blur(8px)"]);
  // As in Figma, a border that only one side has keeps its width and fades.
  expect(await styles("gone-b", "[data-fig-stroke]", "border-top-color", "border-top-width")).toEqual(["rgba(0, 0, 0, 0.5)", "4px"]);
  expect(await styles("gone-b", null, "filter")).toEqual(["blur(4px)"]);
  expect(await styles("label-b", "[data-fig-stroke]", "border-top-color", "border-top-width")).toEqual(["rgba(255, 0, 0, 0.5)", "4px"]);
  expect(await styles("label-b", ":scope > .w-full", "color")).toEqual(["rgb(128, 0, 0)"]);
  expect(await styles("icon-b", "path", "stroke", "stroke-width")).toEqual(["rgb(128, 0, 0)", "4px"]);
});

test("Smart Animate moves fixed and sticky layers without losing the scroll that they follow", async ({ page }) => {
  await open(page, undefined, () => {
    const [home, end] = window.prototypeDocument.pages[0].children;
    home.height = end.height = 2200;
    const exit = home.children.find((node) => node.id === "exit");
    exit.y = 400;
    Object.assign(exit.interactions[0], { transition: "SMART_ANIMATE", easing: "LINEAR", durationMs: 200 });
    const pinned = (id, name, x, y, scrollBehavior) => ({ ...exit, id, name, x, y, height: 30, interactions: [], scrollBehavior });
    home.children = [exit, pinned("bar-a", "Bar", 10, 5, "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"), pinned("tab-a", "Tab", 10, 100, "STICKY_SCROLLS")];
    end.children = [pinned("bar-b", "Bar", 210, 5, "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"), pinned("tab-b", "Tab", 210, 100, "STICKY_SCROLLS")];
  });
  await button(page, "Reproduzir").click();
  const dialog = player(page);
  await dialog.getByLabel("Escala").selectOption("actual");
  const stage = dialog.locator("[data-prototype-stage]").first();
  await expect(played(page, "bar-a")).toBeVisible();
  await stage.evaluate((el) => { el.scrollTop = 250; });
  await played(page, "exit").click();
  await expect(dialog.locator('[data-fig-layer="home"]')).toHaveCount(0);
  await button(dialog, "Voltar").click();
  await expect(played(page, "bar-a")).toBeAttached();
  await halfway(page, 200);
  await twoFrames(page);
  expect(await stage.evaluate((el) => el.scrollTop)).toBe(250);
  const top = (await stage.boundingBox()).y;
  const left = (await played(page, "home").boundingBox()).x;
  const place = async (id) => { const { x, y } = await played(page, id).boundingBox(); return [Math.round(x - left), Math.round(y - top)]; };
  expect(await place("bar-a")).toEqual([110, 5]);
  expect(await place("tab-a")).toEqual([110, 0]);
});

test("a click survives the hover variant replacing the pressed layer before pointerup", async ({ page }) => {
  await open(page, undefined, () => {
    const [home, , , , variants] = window.prototypeDocument.pages[0].children;
    const [idle, over] = variants.children;
    const instance = home.children.find(child => child.id === "inner");
    const [press, click] = idle.children[0].interactions;
    instance.children[0].interactions = idle.children[0].interactions = [{ ...press, trigger: "ON_HOVER" }, click];
    // The hover variant moves the click from the knob to its inner face.
    over.children[0].children = [{ ...over.children[0], id: "face", name: "Face", interactions: [click] }];
  });
  await button(page, "Reproduzir").click();
  await played(page, "inner-idle-knob").evaluate(el => {
    for (const name of ["pointermove", "pointerdown"]) {
      el.dispatchEvent(new PointerEvent(name, { bubbles: true, pointerId: 3, pointerType: "mouse", clientX: 12 }));
    }
  });
  await played(page, "inner/face").dispatchEvent("pointerup", { pointerId: 3, pointerType: "mouse" });
  await expect(played(page, "inner/done-knob")).toBeVisible();
});

const settled = (page) => player(page).evaluate((dialog) => dialog.getAnimations({ subtree: true }).length);

test("releasing a slow drag before halfway returns to the scrolled screen without clicking", async ({ page }) => {
  await open(page, undefined, () => {
    const home = window.prototypeDocument.pages[0].children[0];
    home.height = 2200;
    const exit = home.children.find((node) => node.id === "exit");
    exit.y = 1200;
    exit.interactions.push({ ...exit.interactions[0], id: "drag", trigger: "DRAG", transition: "DISSOLVE", durationMs: 600, easing: "LINEAR" });
  });
  await button(page, "Reproduzir").click();
  const exit = played(page, "exit");
  await exit.scrollIntoViewIfNeeded();
  const box = await exit.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height * 0.75;
  const drag = async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - box.height * 0.4);
    await expect.poll(() => dragProgress(page)).toEqual([40, 40]);
    await hold(page);
    await page.mouse.up();
  };
  await drag();
  // It animates back instead of jumping, and the destination cannot be used meanwhile.
  expect(await player(page).evaluate((dialog) => dialog.getAnimations({ subtree: true }).map((animation) => animation.playbackRate))).toEqual([-1, -1]);
  await expect(played(page, "end")).toHaveCount(0);
  await expect(exit).toBeFocused();
  expect((await exit.boundingBox()).y).toBeCloseTo(box.y);
  await expect(button(player(page), "Voltar")).toBeDisabled();
  await expect(player(page).locator("[data-reveal]")).toHaveCount(0);
  expect(await settled(page)).toBe(0);
  // Pressing again during the return only ends it.
  await drag();
  await page.mouse.down();
  await expect(played(page, "end")).toHaveCount(0);
  await page.mouse.up();
  await expect(exit).toBeVisible();
  // The restored screen answers the next click.
  await exit.click();
  await expect(played(page, "end")).toBeVisible();
});

test("a variant and an overlay return when the drag stops before halfway, and a flick completes it", async ({ page }) => {
  await open(page, undefined, () => {
    const exit = window.prototypeDocument.pages[0].children[0].children.find((node) => node.id === "exit");
    Object.assign(exit.interactions[0], { trigger: "DRAG", action: "OVERLAY", transition: "MOVE_FROM_RIGHT", durationMs: 200 });
  });
  await button(page, "Reproduzir").click();
  await expect.poll(() => middle(page)).toBe(YELLOW);
  const drag = async (id, distance) => {
    const box = await played(page, id).boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height * 0.3;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - box.width * distance, y, { steps: 3 });
    await hold(page);
    return () => page.mouse.up();
  };
  await (await drag("carousel", 0.3))();
  await expect.poll(() => middle(page)).toBe(YELLOW);
  await expect(player(page).locator("[data-fig-layer='carousel']")).toHaveCount(1);
  await (await drag("exit", 0.4))();
  await expect(player(page).locator("[data-overlay-backdrop]")).toHaveCount(0);
  await expect(played(page, "exit")).toBeVisible();
  // The last stretch runs inside the page, so its speed does not depend on the test machine.
  const stage = player(page).locator("[data-prototype-stage]").first();
  await stage.evaluate((el) => el.addEventListener("pointermove", (event) => {
    window.lastMove = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY };
  }));
  const release = await drag("carousel", 0.1);
  await stage.evaluate((el) => {
    const { clientX, ...rest } = window.lastMove;
    const send = (type, by) => el.dispatchEvent(new PointerEvent(type, { ...rest, clientX: clientX - by, bubbles: true }));
    send("pointermove", 1);
    send("pointermove", 40);
    send("pointerup", 40);
  });
  await release();
  await expect.poll(() => middle(page)).toBe(GREEN);
  await expect(player(page).locator("[data-fig-layer='carousel']")).toHaveCount(1);
  expect(await middle(page)).toBe(GREEN);
});

test("leaving during the return keeps the new screen, and reduced motion returns at once", async ({ page }) => {
  await open(page, undefined, () => {
    const exit = window.prototypeDocument.pages[0].children[0].children.find((node) => node.id === "exit");
    Object.assign(exit.interactions[0], { trigger: "DRAG", transition: "DISSOLVE", durationMs: 8000 });
  });
  await button(page, "Reproduzir").click();
  const drag = async () => {
    const box = await played(page, "exit").boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + box.width * 0.4, y);
    await expect(played(page, "end")).toBeVisible();
    await hold(page);
    await page.mouse.up();
  };
  await drag();
  await button(player(page), "Reiniciar").click();
  await expect(played(page, "exit")).toBeVisible();
  await expect(button(player(page), "Voltar")).toBeDisabled();
  await expect.poll(() => settled(page)).toBe(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await drag();
  await expect(played(page, "exit")).toBeVisible();
  await expect(played(page, "end")).toHaveCount(0);
});
