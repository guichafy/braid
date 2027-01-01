import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { after } from "node:test";
import { createServer } from "vite";
import { newLink } from "../src/lib/prototype.ts";

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true }, appType: "custom",
});
after(() => vite.close());
const { clickableAreas, drawnPaints, fileWarnings, flowScreens, leftOut, prototypeHtml } = await vite.ssrLoadModule("/src/prototype/htmlExport.ts");

const node = (id, fields = {}) => ({ id, name: id, nodeType: "FRAME", visible: true, x: 0, y: 0, width: 100, height: 200, rotation: 0, opacity: 1,
  fills: [], strokes: [], effects: [], children: [], ...fields });
const link = (destinationId, fields = {}) => ({ ...newLink(destinationId), id: `link-${destinationId}`, ...fields });
const go = (id, destinationId, fields = {}, layer = {}) => node(id, { height: 20, interactions: [link(destinationId, fields)], ...layer });
const doc = (...children) => ({ pages: [node("page", { nodeType: "CANVAS", children })] });
const ids = (screens) => screens.map((screen) => screen.id);

test("a flow has the screens that its clicks reach and names the ones that they do not", () => {
  const file = doc(
    node("a", { children: [go("1", "b"), go("2", "timer", { trigger: "AFTER_TIMEOUT" })] }),
    node("b", { children: [go("3", "modal", { action: "OVERLAY" }), go("4", "a")] }),
    node("modal", { children: [go("5", "other", { action: "SWAP" }), go("6", "branch", { action: "CONDITIONAL",
      source: { actions: [{ connectionType: "CONDITIONAL", conditionalActions: [
        { actions: [{ connectionType: "INTERNAL_NODE", transitionNodeID: { sessionID: 1, localID: 2 } }] }] }] } })] }),
    node("other"), node("timer", { children: [go("7", "deep")] }), node("deep"), node("1:2"), node("loose"),
  );
  const screens = flowScreens(file, "a");
  assert.deepEqual(ids(screens), ["a", "b", "modal", "other"]);
  assert.deepEqual(ids(leftOut(file, "a", screens)), ["timer", "deep", "1:2"]);
  assert.deepEqual(flowScreens(file, "missing"), []);
});

test("areas follow the clip, the rotation and the closest link, and one that cannot run stops the click", () => {
  const shapes = (screen, ...others) => clickableAreas(screen, [screen, ...others], doc(screen, ...others));
  const card = go("card", "b", {}, { x: 10, y: 20, rotation: 90, clipsContent: true, children: [
    go("variant", null, { action: "BACK" }, { x: 5 }), node("label", { nodeType: "TEXT" }),
  ] });
  const html = shapes(node("a", { children: [card] }), node("b"));
  assert.match(html, /left:10px;top:20px;width:100px;height:20px;overflow:clip;transform:rotate\(90deg\)"><button type="button" aria-label="card\. Ir para b" data-action="NAVIGATE" data-to="1" data-opens="last"><\/button>/);
  assert.match(html, /aria-label="variant\. Voltar" data-action="BACK" data-opens="last"><\/button>/);
  assert.equal(html.match(/<button/g).length, 2);

  // A link from before May 2023 remembers nothing, and Voltar follows the one that opened the screen unless it has its own option.
  const older = (destinationId, option, fields) => shapes(node("a", { children: [go("x", destinationId, { source: { actions: [option] }, ...fields })] }), node("b"));
  assert.match(older("b", { transitionPreserveScroll: true }), /data-opens="keep" data-returns="keep" data-forgets>/);
  assert.match(older(null, {}, { action: "BACK" }), /data-action="BACK" data-forgets>/);
  assert.match(older(null, { transitionResetScrollPosition: true }, { action: "BACK" }), /data-action="BACK" data-opens="top" data-forgets>/);

  const url = shapes(node("a", { children: [go("site", null, { action: "URL", source: { actions: [{ connectionURL: "https://example.com/secret" }] } })] }));
  assert.match(url, /<button type="button" disabled aria-label="site\. Abrir link \(não funciona neste arquivo\)">/);
  // What passes the edge of the linked layer still takes the click for it.
  const spill = shapes(node("a", { children: [go("card", "b", {}, { children: [node("inner", { height: 150, children: [node("text")] })] })] }), node("b"));
  assert.match(spill, /data-opens="last"><\/button><div style="[^"]*height:150px"><\/div><\/div>/);
  assert.doesNotMatch(url, /example\.com|data-action/);

  // The destination is on the page but not in the file.
  assert.match(clickableAreas(node("a", { children: [go("x", "b")] }), [node("a")], doc(node("a"), node("b"))), /disabled/);
  assert.equal(shapes(node("a", { children: [go("hidden", "b", {}, { visible: false }), go("mask", "b", {}, { isMask: true })] }), node("b")), "");
});

test("only a layer with a click, or inside one, has an area, so what covers a link lets the click through", () => {
  const areas = (...children) => clickableAreas(node("a", { children }), [node("a"), node("b")], doc(node("a"), node("b")));
  assert.doesNotMatch(areas(go("under", "b"), node("modal", { width: 55, children: [node("text")] })), /width:55px/);
  assert.doesNotMatch(areas(go("under", "b"), go("hover", "b", { trigger: "MOUSE_ENTER" }, { width: 55 })), /width:55px/);
  // Above a mask, an area only takes the click inside the box of the mask.
  const masked = areas(node("mask", { isMask: true, x: 5, y: 6, width: 50, height: 40 }), go("above", "b", {}, { width: 55 }));
  assert.match(masked, /<div class="mask" style="left:5px;top:6px;width:50px;height:40px;overflow:clip"><div style="left:-5px;top:-6px"><div style="[^"]*width:55px/);
});

test("the warnings cover what plays in Braid and not in the file, once for each layer", () => {
  const screen = node("a", { children: [
    go("ok", "b", { transition: "SMART_ANIMATE" }),
    go("hover", "b", { trigger: "MOUSE_ENTER" }),
    go("broken", "gone"),
    go("site", null, { action: "URL", source: { actions: [{ connectionURL: "https://example.com" }] } }),
    go("out", "hidden"),
    node("control", { liveControl: true }),
    node("list", { scrollDirection: "VERTICAL", height: 50, children: [node("long", { height: 90 })] }),
    node("fits", { scrollDirection: "VERTICAL", height: 50, children: [node("short", { height: 20 })] }),
    node("wheel", { fills: [{ paintType: "GRADIENT_ANGULAR", visible: true, opacity: 1, gradientStops: [0, 1].map((position) => ({ position, color: { r: 0, g: 0, b: 0, a: 1 } })) }] }),
    node("wall", { fills: [{ paintType: "IMAGE", imageHash: "brick", imageScaleMode: "TILE", visible: true, opacity: 1 }] }),
    node("bar", { scrollBehavior: "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME", effects: [{ effectType: "DROP_SHADOW", visible: true }], cornerRadii: [8, 8, 0, 0] }),
  ] });
  const file = doc(screen, node("b"), node("hidden", { visible: false }));
  assert.deepEqual(fileWarnings([screen, file.pages[0].children[1]], file, { brick: "data:," }), [
    "Sombras e desfoques não aparecem no arquivo.",
    "Camadas com raios diferentes em cada canto aparecem com um raio só.",
    "Gradientes angulares aparecem como lineares.",
    "Imagens que se repetem no fundo aparecem uma vez só.",
    "a · hover · Ligação 1. Só os cliques funcionam no arquivo.",
    "a · broken · Ligação 1. A tela de destino não foi encontrada nesta página.",
    "a · site · Ligação 1. A ação “Abrir link” não funciona no arquivo.",
    "a · out · Ligação 1. A tela de destino não entra no arquivo.",
    "a · control. O controle interativo aparece só como desenho.",
    "a · list. A camada não rola, e o que passa dela fica cortado.",
    "a · bar. A camada não fica presa ao rolar.",
  ]);
  assert.deepEqual(fileWarnings([screen], file, {}).filter((warning) => warning.includes("imagem")), ["a · wall. A imagem não está no arquivo .fig e não aparece."]);
});

test("a picture that no shape shows is not one of the file", () => {
  const picture = (fields) => ({ paintType: "IMAGE", imageHash: "photo", visible: true, opacity: 1, ...fields });
  const solid = { paintType: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, visible: true, opacity: 1 };
  const line = (data) => [{ data, windingRule: "NONZERO", isStroke: true }];
  const mask = (id, maskType) => node(id, { children: [node(`${id} shape`, { isMask: true, maskType, fills: [picture()] }), node(`${id} content`)] });
  const text = { characters: "Oi", fontFamily: "Inter", fontWeight: 400, fontSize: 16, textAlign: "LEFT" };
  const screen = node("a", { children: [
    node("stroke", { strokes: [picture()], strokeWeight: 2 }),
    node("text stroke", { nodeType: "TEXT", text, strokes: [picture()] }),
    node("faint", { fills: [picture({ opacity: 0 })] }),
    node("ghost", { opacity: 0, fills: [picture()], children: [node("in a ghost", { fills: [picture()] })] }),
    node("open path", { nodeType: "VECTOR", vectorPaths: line("M0 0 L9 9"), strokes: [solid], fills: [picture()] }),
    node("line", { nodeType: "LINE", strokes: [solid], fills: [picture()] }),
    mask("outline", "OUTLINE"),
    node("rectangle", { fills: [solid, picture()] }),
    node("text", { nodeType: "TEXT", text, fills: [picture()] }),
    node("saved outline", { nodeType: "VECTOR", vectorNetwork: {}, vectorPaths: line("M0 0 L9 9 Z"), strokes: [picture()] }),
    node("line without stroke", { nodeType: "LINE", fills: [picture()] }),
    mask("alpha", "ALPHA"),
  ] });
  assert.deepEqual(drawnPaints(screen).filter(({ paint }) => paint.imageHash).map(({ layer }) => layer.name),
    ["rectangle", "text", "saved outline", "line without stroke", "alpha shape"]);
});

const file = (screens, fields = {}) => prototypeHtml({ title: "Banco", page: node("page"), screens, doc: doc(...screens),
  images: {}, steps: false, ...fields });

test("the script is the same for every file and the policy allows only it", () => {
  const script = (html) => html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const html = file([node("a")]);
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)[1];
  const hash = createHash("sha256").update(script(html)).digest("base64");
  assert.equal(policy, `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`);
  assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<style"));
  assert.equal(script(file([node("z", { children: [go("1", null, { action: "BACK" })] })], { title: "Outro", images: { a: "data:image/png;base64,AA==" }, steps: true })), script(html));
});

test("names and images of the document stay text", () => {
  const hostile = `"'></script><img src=x onerror=alert(1)>`;
  const html = file([node("a", { name: hostile, children: [go("1", null, { action: "BACK" }, { name: hostile })] }), node("b", { name: hostile })],
    { title: hostile, images: { a: `data:image/png;base64,${hostile}` }, steps: true });
  assert.doesNotMatch(html, /<img/);
  assert.equal(html.match(/<\/script>/g).length, 2);
});

test("the file has only the names of its screens and of the layers with a click", () => {
  const html = file([node("a", { children: [node("secret-layer"), go("out", "secret-screen")] }), node("b")],
    { doc: doc(node("a"), node("b"), node("secret-screen", { visible: false })) });
  assert.match(html, /aria-label="out\. Ir para uma tela \(não funciona neste arquivo\)"/);
  assert.doesNotMatch(html, /secret|data-id|data-name/);
});

test("the buttons to walk through the screens need more than one", () => {
  assert.doesNotMatch(file([node("a")], { steps: true }), /<nav/);
  assert.match(file([node("a"), node("b")], { steps: true }), /<nav/);
});

test("an overlay keeps its position, background and outside click, and the page its color and device", () => {
  const overlay = node("o", { overlayPositionType: "BOTTOM_RIGHT", overlayBackgroundInteraction: "CLOSE_ON_CLICK_OUTSIDE",
    overlayBackgroundAppearance: { backgroundType: "SOLID_COLOR", backgroundColor: { r: 0, g: 0, b: 0, a: 0.5 } } });
  const manual = node("m", { overlayPositionType: "MANUAL" });
  const source = { actions: [{ overlayRelativePosition: { x: -8, y: 12 } }] };
  const html = file([node("a", { children: [go("1", "o", { action: "OVERLAY" }), go("2", "m", { action: "OVERLAY", source })] }), overlay, manual], {
    page: node("page", { presentation: { background: { r: 1, g: 0, b: 0, a: 1 }, device: { type: "PRESET", width: 375, height: 667 } } }) });
  assert.match(html, /<section[^>]*aria-label="o"[^>]*style="--w:100;--h:200;place-self:end end"[^>]*data-background="rgba\(0, 0, 0, 0\.5\)" data-dismiss/);
  assert.match(html, /<section[^>]*aria-label="m"[^>]*place-self:start start"[^>]*data-manual/);
  assert.match(html, /data-action="OVERLAY" data-to="2" data-x="-8" data-y="12"/);
  assert.match(html, /<body style="background:rgba\(255, 0, 0, 1\)">/);
  assert.match(html, /<main data-device style="--w:375;--h:667">/);
  const turned = file([node("a")], { page: node("page", { presentation: { device: { type: "PRESET", width: 375, height: 667, rotation: "CCW_90" } } }) });
  assert.match(turned, /<main data-device style="--w:667;--h:375">/);
});
