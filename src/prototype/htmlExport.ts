import type { FigNode, Paint, PrototypeLink } from "../types";
import { rgbaToCss } from "../canvas/DomSvgRenderer";
import { exportNodeToSvg, layerBounds } from "../canvas/exporter";
import { imagesOf, type FigImages } from "../lib/figImages";
import { mirrorTransform, splitAtMask } from "../lib/figmaGeometry";
import type { Components } from "../lib/interactive";
import { BACK, CLOSE, OVERLAY, SCREEN_ACTIONS, actionName, hotspotsOf, keepsState, linkPlays, linkWarning, optionsOf, screensOf, visibleLayers, type Hotspot } from "../lib/prototype";
import { reachableActions } from "../lib/prototypeState";
import { overlayPosition } from "./overlay";
import { scrolls } from "./pinned";
import { fileDevice } from "./presentationLayout";
import { keepsPlace, transitionScroll } from "./usePlaybackScroll";

const runs = ({ action }: PrototypeLink) => [...SCREEN_ACTIONS, BACK, CLOSE].includes(action);

function reach(doc: Components, startId: string, linksOf: (screen: FigNode, all: FigNode[]) => PrototypeLink[]): FigNode[] {
  const all = screensOf(doc);
  const found = all.filter((screen) => screen.id === startId);
  // The list grows while the loop reads it.
  for (const screen of found) {
    for (const link of linksOf(screen, all)) {
      const next = SCREEN_ACTIONS.includes(link.action) && all.find((item) => item.id === link.destinationId);
      if (next && !found.includes(next)) found.push(next);
    }
  }
  return found;
}

/** The start of a flow and every screen that the clicks of the file reach from it. */
export function flowScreens(doc: Components, startId: string): FigNode[] {
  return reach(doc, startId, (screen, all) => [...hotspotsOf(screen, all, doc).values()].map(({ link }) => link));
}

/** Screens of the flow that only a timer, a condition or another link that the file does not run opens. */
export function leftOut(doc: Components, startId: string, screens: FigNode[]): FigNode[] {
  return reach(doc, startId, (screen) => visibleLayers(screen).flatMap((layer) => (layer.interactions ?? []).flatMap(reachableActions)))
    .filter((screen) => !screens.includes(screen));
}

/** The gradients and pictures that the file shows, each one with its layer. A picture that no shape shows must not leave the project. */
export function drawnPaints(screen: FigNode): { layer: FigNode; paint: Paint }[] {
  const found: { layer: FigNode; paint: Paint }[] = [];
  const addresses = Object.fromEntries([...imagesOf(screen)].map((hash) => [hash, "data:,"]));
  // The place of the text does not matter here.
  exportNodeToSvg(screen, addresses, () => 0, "s", (layer, paint) => found.push({ layer, paint }));
  return found;
}

/** What the player does and the file does not, and the pictures that are not in `images`. */
export function fileWarnings(screens: FigNode[], doc: Components, images: FigImages): string[] {
  const all = screensOf(doc);
  const layers = screens.flatMap((screen) => {
    const spots = hotspotsOf(screen, all, doc);
    return visibleLayers(screen).flatMap((layer) => {
      const name = `${screen.name} · ${layer.name}`;
      const clicked = spots.get(layer.id)?.link;
      const warnings = (layer.interactions ?? []).flatMap((link, index) => {
        const works = link === clicked && runs(link);
        if (works && (!SCREEN_ACTIONS.includes(link.action) || screens.some((item) => item.id === link.destinationId))) return [];
        // The player also runs only the first click of a layer.
        if (link !== clicked && link.trigger === clicked?.trigger) return [];
        const warning = !linkPlays(screen, layer, link, doc) ? linkWarning(screen, layer, link, doc)
          : works ? "A tela de destino não entra no arquivo."
            : link !== clicked ? "Só os cliques funcionam no arquivo."
              : `A ação “${actionName(link.action)}” não funciona no arquivo.`;
        return warning ? [`${name} · Ligação ${index + 1}. ${warning}`] : [];
      });
      if (layer.liveControl) warnings.push(`${name}. O controle interativo aparece só como desenho.`);
      if (scrolls(layer) && layer.children.some((child) => child.visible && (child.y + child.height > layer.height || child.x + child.width > layer.width)))
        warnings.push(`${name}. A camada não rola, e o que passa dela fica cortado.`);
      if (layer.scrollBehavior && layer.scrollBehavior !== "SCROLLS") warnings.push(`${name}. A camada não fica presa ao rolar.`);
      return warnings;
    });
  });
  // The SVG exporter draws them in another way, or not at all.
  const has = (test: (layer: FigNode) => unknown) => screens.some((screen) => visibleLayers(screen).some(test));
  const paints = screens.flatMap((screen) => drawnPaints(screen).map((item) => ({ ...item, screen })));
  return [
    ...(has((layer) => layer.effects.some((effect) => effect.visible)) ? ["Sombras e desfoques não aparecem no arquivo."] : []),
    ...(has((layer) => layer.cornerRadii) ? ["Camadas com raios diferentes em cada canto aparecem com um raio só."] : []),
    ...(paints.some(({ paint }) => paint.paintType === "GRADIENT_ANGULAR") ? ["Gradientes angulares aparecem como lineares."] : []),
    ...(paints.some(({ paint }) => paint.paintType === "IMAGE" && paint.imageScaleMode === "TILE") ? ["Imagens que se repetem no fundo aparecem uma vez só."] : []),
    ...layers,
    ...paints.filter(({ paint }) => paint.paintType === "IMAGE" && !images[paint.imageHash!])
      .map(({ screen, layer }) => `${screen.name} · ${layer.name}. A imagem não está no arquivo .fig e não aparece.`),
  ];
}

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function areaButton(layer: FigNode, { label, link }: Hotspot, screens: FigNode[]): string {
  const to = screens.findIndex((screen) => screen.id === link.destinationId);
  // The label of the link can name a screen or a layer that stays out of the file.
  if (!runs(link) || (SCREEN_ACTIONS.includes(link.action) && to < 0))
    return `<button type="button" disabled aria-label="${escape(`${layer.name}. ${actionName(link.action)} (não funciona neste arquivo)`)}"></button>`;
  let target = to < 0 ? "" : ` data-to="${to}"`;
  const opens = to >= 0 && link.action !== OVERLAY;
  // A Voltar of the older rule without an option of its own follows the link that opened the screen.
  if (opens || (link.action === BACK && (keepsState(link) || optionsOf(link).transitionResetScrollPosition)))
    target += ` data-opens="${transitionScroll({ from: "", link, reverse: false })}"`;
  if (opens && keepsPlace(link)) target += ' data-returns="keep"';
  if ((opens || link.action === BACK) && !keepsState(link)) target += " data-forgets";
  if (screens[to]?.overlayPositionType === "MANUAL") {
    const { x, y } = overlayPosition(screens[to], screens[to], null, link);
    target += ` data-x="${x}" data-y="${y}"`;
  }
  return `<button type="button" aria-label="${escape(label)}" data-action="${link.action}"${target}></button>`;
}

/**
 * The boxes of the layers with a click, nested as in the document, so the browser clips and turns them as it does in the player.
 * A layer without a click only has a box inside one that has it, because it takes the click for it even past its edge.
 */
export function clickableAreas(screen: FigNode, screens: FigNode[], doc: Components): string {
  const spots = hotspotsOf(screen, screensOf(doc), doc);
  const box = (x: number, y: number, width: number, height: number, clip = false) =>
    `left:${x}px;top:${y}px;width:${width}px;height:${height}px${clip ? ";overflow:clip" : ""}`;
  const place = (node: FigNode, inside: boolean, masked: boolean): string => {
    if (!node.visible) return "";
    const spot = spots.get(node.id);
    // As in DomSvgRenderer and index.css, a decorative shape lets the pointer through, but not above a mask.
    const clicks = inside && (masked || node.children.length > 0 || !!node.instanceRef || !!node.interactions?.length);
    const content = (spot ? areaButton(node, spot, screens) : "") + layers(node.children, inside || !!spot, masked);
    if (!content && !clicks) return "";
    const root = node === screen;
    const [width, height] = [Math.max(node.width, 1), Math.max(node.height, 1)];
    const mirror = mirrorTransform(node, width, height);
    const transform = [
      node.rotation && `rotate(${node.rotation}deg)`,
      mirror && !root && `translate(${mirror[2]}px,${mirror[3]}px)`,
      mirror && `scale(${mirror[0]},${mirror[1]})`,
    ].filter(Boolean).join(" ");
    return `<div style="${box(root ? 0 : node.x, root ? 0 : node.y, width, height, node.clipsContent)}`
      + `${transform && `;transform:${transform}${root ? ";transform-origin:center" : ""}`}">${content}</div>`;
  };
  const layers = (children: FigNode[], inside: boolean, masked: boolean): string => {
    const split = splitAtMask(children);
    const html = (split?.below ?? children).map((child) => place(child, inside, masked)).join("");
    const above = split && layers(split.above, inside, true);
    if (!above) return html;
    const [x, y, width, height] = layerBounds(split.mask);
    return `${html}<div class="mask" style="${box(x, y, width, height, true)}"><div style="left:${-x}px;top:${-y}px">${above}</div></div>`;
  };
  return place(screen, false, false);
}

function section(screen: FigNode, index: number, content: string): string {
  const position = screen.overlayPositionType ?? "CENTER";
  const manual = position === "MANUAL";
  const block = manual || position.startsWith("TOP") ? "start" : position.startsWith("BOTTOM") ? "end" : "center";
  const inline = manual || position.endsWith("LEFT") ? "start" : position.endsWith("RIGHT") ? "end" : "center";
  const { backgroundType, backgroundColor } = screen.overlayBackgroundAppearance ?? {};
  // As in PrototypePlayer, the offset of a screen that scrolls its own content is not of the page.
  const scroll = scrolls(screen) ? undefined : screen.scrollOffset;
  return `<section tabindex="-1" aria-label="${escape(screen.name)}"${index ? " hidden" : ""} style="--w:${screen.width};--h:${screen.height};place-self:${block} ${inline}"`
    + (backgroundType === "SOLID_COLOR" && backgroundColor ? ` data-background="${rgbaToCss(backgroundColor)}"` : "")
    + (screen.overlayBackgroundInteraction === "CLOSE_ON_CLICK_OUTSIDE" ? " data-dismiss" : "") + (manual ? " data-manual" : "")
    + (scroll ? ` data-left="${scroll.x}" data-top="${scroll.y}"` : "")
    + `><div class="content">${content}</div></section>`;
}

const STYLE = `
html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;overflow:hidden;font:14px system-ui,sans-serif}
main{position:relative;flex:1;min-height:0}
.base,.layer{position:absolute;inset:0;display:grid}
.base{overflow:auto;scrollbar-gutter:stable}
.base[inert]{overflow:hidden}
.layer,[data-device]>.base{width:var(--width);height:var(--height);margin:auto}
.layer{overflow:clip;right:var(--gutter)}
[data-device]>.base{scrollbar-width:none}
section{position:relative;overflow:clip;outline:none;width:calc(var(--w)*var(--scale)*1px);height:calc(var(--h)*var(--scale)*1px)}
.base>section{margin:auto}
[hidden]{display:none}
.content{width:calc(var(--w)*1px);height:calc(var(--h)*1px);transform:scale(var(--scale));transform-origin:0 0;user-select:none;-webkit-user-select:none}
.content>svg{position:absolute;inset:0}
.content div{position:absolute;transform-origin:0 0}
.mask,.mask>div{pointer-events:none}
.mask>div>:not(.mask){pointer-events:auto}
.content div:has(>button){cursor:pointer}
.content div:has(>button:disabled){cursor:default}
.content button{position:absolute;inset:0;width:100%;height:100%;padding:0;border:0;background:none;cursor:inherit}
.content button:focus-visible{outline:3px solid #2563eb;outline-offset:-3px}
nav{display:flex;align-items:center;justify-content:center;gap:12px;padding:8px;background:#fff;color:#1c1917;border-top:1px solid #d6d3d1}
nav button{font:inherit;padding:6px 12px}
`;

/** Changing it also changes `SCRIPT_HASH`, which tests/htmlExport.test.mjs checks. The moves repeat `follow` and `back` in prototype.ts, and the scroll of usePlaybackScroll.ts. */
const SCRIPT = `
"use strict";
{
  const main = document.querySelector("main");
  const base = document.querySelector(".base");
  const nav = document.querySelector("nav");
  const screens = [...base.children];
  const visited = [];
  const places = new Map();
  const overlays = [];
  let current = screens[0];
  let scale = 1;
  let opened;

  const images = JSON.parse(document.getElementById("images").textContent);
  for (const image of base.querySelectorAll("image")) image.setAttribute("href", images[image.getAttribute("href").slice(6)]);

  // In the pixels of the design, because each screen can have its own scale.
  const scrolled = () => [base.scrollLeft / scale, base.scrollTop / scale];
  const scroll = ([left, top]) => base.scrollTo(left * scale, top * scale);
  const fit = () => {
    const { style } = "device" in main.dataset ? main : current;
    const [width, height] = ["--w", "--h"].map((name) => Number(style.getPropertyValue(name)));
    const place = scrolled();
    const gutter = base.offsetWidth - base.clientWidth;
    const room = main.clientWidth - gutter;
    scale = Math.min(1, room / width);
    main.style.setProperty("--gutter", gutter + "px");
    main.style.setProperty("--scale", scale);
    main.style.setProperty("--width", Math.min(width * scale, room) + "px");
    main.style.setProperty("--height", Math.min(height * scale, main.clientHeight) + "px");
    scroll(place);
    for (const { screen, options, layer, opener, offset } of overlays) {
      if (!("manual" in options.dataset)) continue;
      const [from, to] = [opener, layer].map((element) => element.getBoundingClientRect());
      screen.style.left = from.left - to.left + offset.x * scale + "px";
      screen.style.top = from.top - to.top + offset.y * scale + "px";
    }
  };
  const settle = (focused) => {
    base.inert = overlays.length > 0;
    overlays.forEach(({ layer }, index) => { layer.inert = index < overlays.length - 1; });
    if (nav) {
      const index = screens.indexOf(current);
      nav.querySelector("output").textContent = index + 1 + " / " + screens.length;
      nav.firstElementChild.disabled = index === 0;
      nav.lastElementChild.disabled = index === screens.length - 1;
    }
    fit();
    focused?.focus({ preventScroll: true });
  };
  const close = () => {
    const { screen, layer, opener, place } = overlays.pop();
    screen.hidden = true;
    screen.removeAttribute("role");
    screen.style.left = screen.style.top = "";
    screen.style.placeSelf = place;
    base.append(screen);
    layer.remove();
    return opener;
  };
  const open = (screen, { options, opener, offset }) => {
    const place = screen.style.placeSelf;
    screen.style.placeSelf = options.style.placeSelf;
    const layer = document.createElement("div");
    layer.className = "layer";
    layer.style.background = options.dataset.background ?? "";
    layer.append(screen);
    screen.hidden = false;
    screen.setAttribute("role", "dialog");
    main.append(layer);
    overlays.push({ screen, options, layer, opener, offset, place });
    settle(screen);
  };
  const start = ({ dataset }) => [Number(dataset.left ?? 0), Number(dataset.top ?? 0)];
  const groupOf = (screen) => screen.getAttribute("aria-label").split("/")[0].trim();
  const go = (screen, { opens: place, forgets } = {}, focused) => {
    while (overlays.length) close();
    const left = scrolled();
    const group = groupOf(current);
    if (forgets === undefined && (places.has(group) || opened?.some((value, axis) => Math.abs(left[axis] - value) * scale >= 1))) places.set(group, left);
    current.hidden = true;
    current = screen;
    current.hidden = false;
    settle(focused);
    scroll((place === "keep" ? left : place === "last" && places.get(groupOf(screen))) || start(screen));
    opened = scrolled();
  };
  const act = (button) => {
    const { action, to } = button.dataset;
    const screen = screens[to];
    if (action === "CLOSE") {
      if (overlays.length) settle(close());
    } else if (action === "BACK") {
      if (!visited.length) return;
      const [previous, returns] = visited.pop();
      go(previous, { opens: returns, ...button.dataset }, previous);
    } else if (action === "OVERLAY" || (action === "SWAP" && overlays.length)) {
      const under = action === "SWAP" ? overlays.slice(0, -1) : overlays;
      if (screen === current || under.some((item) => item.screen === screen)) return;
      const first = action === "SWAP" && overlays.at(-1);
      if (first) close();
      open(screen, first || { options: screen, opener: button, offset: { x: Number(button.dataset.x), y: Number(button.dataset.y) } });
    } else {
      visited.push([current, button.dataset.returns]);
      go(screen, button.dataset, screen);
    }
  };

  // Of the boxes under the pointer, with the ones around each one, the highest that has a button. The same as layersAt in usePrototypeInput.ts.
  const buttonAt = (screen, x, y) => {
    const boxes = new Set();
    for (const hit of document.elementsFromPoint(x, y).reverse()) {
      const around = [];
      for (let box = hit; screen.contains(box); box = box.parentElement) around.unshift(box);
      around.forEach((box) => boxes.add(box));
    }
    return [...boxes].reverse().map((box) => box.querySelector(":scope > button")).find(Boolean);
  };
  main.addEventListener("click", ({ target, clientX, clientY }) => {
    if (target.className === "layer") {
      if ("dismiss" in overlays.at(-1).options.dataset) settle(close());
      return;
    }
    const screen = target.closest("section");
    const button = target.tagName === "BUTTON" ? target : screen && buttonAt(screen, clientX, clientY);
    if (button && !button.disabled) act(button);
  });
  nav?.addEventListener("click", ({ target }) => {
    if (target.dataset.step) go(screens[screens.indexOf(current) + Number(target.dataset.step)]);
    if (target.disabled) nav.querySelector("button:enabled").focus();
  });
  addEventListener("keydown", ({ key }) => {
    if (key === "Escape" && overlays.length) settle(close());
  });
  addEventListener("resize", fit);
  go(current);
}
`;
const SCRIPT_HASH = "sha256-CzjjKF/hc2sxsBicQzV+UNSLJu3K4yf/zxxGkFUXF2g=";

/** One file that opens from the disk. `images` already have their bytes, and each one is in the file only once. */
export function prototypeHtml({ title, page, screens, doc, images, steps }: {
  title: string;
  page: FigNode;
  screens: FigNode[];
  doc: Components;
  images: FigImages;
  /** Buttons to walk through the screens in order. */
  steps: boolean;
}): string {
  const background = page.presentation?.background;
  const device = fileDevice(page);
  // An address that loads nothing. The script puts the picture in its place.
  const addresses = Object.fromEntries(Object.keys(images).map((hash, index) => [hash, `data:,${index}`]));
  const content = screens.map((screen, index) => {
    const svg = exportNodeToSvg(screen, addresses, undefined, `s${index}`);
    return section(screen, index, svg.slice(svg.indexOf("<svg")) + clickableAreas(screen, screens, doc));
  });
  const policy = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src '${SCRIPT_HASH}'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width">
<title>${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body style="background:${background ? rgbaToCss(background) : "#f5f5f4"}">
<main${device ? ` data-device style="--w:${device.width};--h:${device.height}"` : ""}><div class="base">${content.join("\n")}</div></main>
${steps && screens.length > 1 ? `<nav aria-label="Telas"><button type="button" data-step="-1">Tela anterior</button><output></output><button type="button" data-step="1">Próxima tela</button></nav>\n` : ""}<script type="application/json" id="images">${JSON.stringify(Object.values(images)).replace(/</g, "\\u003c")}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
