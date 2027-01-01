import assert from "node:assert/strict";
import test from "node:test";
import * as prototype from "../src/lib/prototype.ts";
import { afterSwap, back, canPlay, dragFrom, fire, fireAt, flowsOf, follow, hotspotsOf, isEditable, newLink, nextScreenX, prototypeWarnings, screenOf, releaseHeld, screensOf, shownScreen, start, startingScreen, startsOf, stepTo, targetsOf, timersOf, transitionFrames } from "../src/lib/prototype.ts";

const node = (id, fields = {}) => ({ id, name: id, nodeType: "FRAME", visible: true, x: 0, y: 0, width: 100, height: 200, children: [], ...fields });
const link = (destinationId, fields = {}) => ({ ...newLink(destinationId), id: `link-${destinationId}`, ...fields });
const doc = (...children) => ({ pages: [node("page", { nodeType: "CANVAS", children })] });

test("screens include frames inside sections and leave loose layers out", () => {
  const file = doc(node("a"), node("s", { nodeType: "SECTION", children: [node("b", { children: [node("inner")] })] }), node("t", { nodeType: "TEXT" }));
  assert.deepEqual(screensOf(file).map((s) => s.id), ["a", "b"]);
  assert.equal(screenOf(file, "inner").id, "b");
  assert.equal(screenOf(file, "t"), null);
});

test("a link can only reach the other screens of its page, as in Figma", () => {
  const file = { pages: [
    node("p1", { nodeType: "CANVAS", children: [node("a"), node("b"), node("s", { nodeType: "SECTION", children: [node("c")] })] }),
    node("p2", { nodeType: "CANVAS", children: [node("d")] }),
  ] };
  assert.deepEqual(targetsOf(file, "a").map((s) => s.id), ["b", "c"]);
  assert.deepEqual(targetsOf(file, "c").map((s) => s.id), ["a", "b"]);
  assert.deepEqual(targetsOf(file, "d"), []);
});

test("flows follow the Figma order and playback starts at the flow of the selected screen", () => {
  const file = doc(
    node("a", { flowStart: { name: "Pix", position: "b" } }), node("b"),
    node("c", { flowStart: { name: "Login", description: "Com senha", position: "a" } }),
  );
  assert.deepEqual(flowsOf(file), [
    { screenId: "c", name: "Login", description: "Com senha" }, { screenId: "a", name: "Pix", description: undefined },
  ]);
  assert.equal(startingScreen(file, "a"), "a");
  assert.equal(startingScreen(file, "b"), "c");
  assert.equal(startingScreen(doc(node("x"), node("y")), "y"), "y");
  assert.equal(startingScreen(doc(), null), null);
});

test("an older file without flows starts where its page says, if that screen still exists", () => {
  const page = (startScreenId, ...children) => ({ ...doc(...children).pages[0], presentation: { startScreenId } });
  const file = { pages: [page("deleted", node("x")), page("b", node("a"), node("b"))] };
  assert.equal(startingScreen(file, "a"), "b");
  assert.equal(startingScreen(file, null), "b");
  assert.deepEqual(startsOf(file), [{ screenId: "b", name: "b" }]);
  assert.deepEqual(flowsOf(file), [], "it is not a flow of the file");
  file.pages[0].children[0].flowStart = { name: "Login", position: "a" };
  assert.equal(startingScreen(file, "a"), "x", "a flow comes first");
  assert.deepEqual(startsOf(file), flowsOf(file));
});

test("a file has a prototype when it has a flow or a link in any layer", () => {
  const deep = node("s", { nodeType: "SECTION", children: [node("b", { children: [node("inner", { interactions: [link("a")] })] })] });
  assert.equal(prototype.hasPrototype(doc(node("a"), deep)), true);
  assert.equal(prototype.hasPrototype(doc(node("a", { flowStart: { name: "", position: "" } }))), true);
  assert.equal(prototype.hasPrototype(doc(node("a", { interactions: [] }), node("b"))), false);
  const older = (startScreenId) => ({ pages: [{ ...doc(node("a")).pages[0], presentation: { startScreenId } }] });
  assert.equal(prototype.hasPrototype(older("a")), true, "older files keep one starting screen in the page");
  assert.equal(prototype.hasPrototype(older("deleted")), false);
});

test("only playable click links with an existing screen become hotspots", () => {
  const screen = node("a", { children: [
    node("go", { interactions: [link("b")] }),
    node("back", { interactions: [link(null, { action: "BACK" })] }),
    node("gone", { interactions: [link("deleted")] }),
    node("hover", { interactions: [link("b", { trigger: "ON_HOVER" })] }),
    node("overlay", { interactions: [link("b", { action: "OVERLAY" })] }),
    node("hidden", { visible: false, interactions: [link("b")], children: [node("child", { interactions: [link("b")] })] }),
    node("second", { interactions: [link("b", { action: "OVERLAY" }), link("b")] }),
  ] });
  const spots = hotspotsOf(screen, [screen, node("b", { name: "Extrato" })]);
  assert.deepEqual([...spots.keys()], ["go", "back", "overlay", "second"]);
  assert.equal(spots.get("go").label, "go. Ir para Extrato");
  assert.equal(spots.get("back").label, "back. Voltar");
  assert.equal(spots.get("second").label, "second. Abrir overlay Extrato");
});

test("overlays stack and swap above the base, and Back dismisses one before navigating", () => {
  const open = link("menu", { action: "OVERLAY" });
  const more = link("details", { action: "OVERLAY" });
  const replace = link("help", { action: "SWAP" });
  const close = link(null, { action: "CLOSE" });
  const file = doc(node("home"), node("base", { children: [node("button", { interactions: [open] })] }),
    node("menu", { interactions: [more], children: [node("dismiss", { interactions: [close] })] }),
    node("details", { interactions: [replace] }), node("help", { interactions: [link("home")] }));
  const before = structuredClone(file);
  const click = (state, id) => fireAt(state, file, id, "ON_CLICK");
  const base = follow(start("home"), link("base"));
  const menu = click(base, "button");
  assert.deepEqual(menu.overlays, [{ screenId: "menu", link: open, layerId: "button" }]);
  assert.equal(click(menu, "button"), menu);
  const help = click(click(menu, "menu"), "details");
  const [, details] = click(menu, "menu").overlays;
  // Figma keeps the place, the background and the outside click of the overlay that was there first.
  assert.deepEqual(help.overlays, [...menu.overlays, { screenId: "help", link: replace, layerId: "details", opened: details }]);
  assert.deepEqual(follow(help, link("details", { action: "SWAP" }), file).overlays[1].opened, details);
  assert.equal(shownScreen(file, help).id, "help");
  assert.equal(help.current, "base");
  assert.equal(help.step, base.step);
  assert.equal(help.history, base.history);
  assert.equal(shownScreen(file, back(help)).id, "menu");
  const dismissed = click(back(help), "dismiss");
  assert.deepEqual(dismissed.overlayExit, close);
  assert.equal(dismissed.step, base.step);
  assert.equal(shownScreen(file, dismissed).id, "base");
  assert.equal(follow(dismissed, close), dismissed);
  assert.equal(back(dismissed).current, "home");
  const home = click(help, "help");
  assert.deepEqual(home.overlays, []);
  assert.equal(back(home).current, "base");
  const arrow = stepTo(help, "home", file);
  assert.deepEqual([arrow.current, arrow.overlays], ["home", []], "the arrows leave the overlays behind too");
  assert.equal(follow(base, replace).current, "help");
  assert.deepEqual(file, before);
});

test("a reopened overlay gets its own timeout even when the base step stays the same", () => {
  const base = node("base", { interactions: [link("menu", { action: "OVERLAY" })] });
  const file = doc(base, node("menu", { interactions: [link(null, { trigger: "AFTER_TIMEOUT", action: "CLOSE" })] }));
  const open = (state) => fireAt(state, file, "base", "ON_CLICK");
  const first = open(start("base"));
  const closed = fireAt(first, file, "menu", "AFTER_TIMEOUT");
  assert.deepEqual(timersOf(closed, file), []);
  assert.notEqual(timersOf(first, file)[0].key, timersOf(open(closed), file)[0].key);
});

test("scroll requests point at a layer on the active screen and can be repeated", () => {
  const scroll = link("item", { action: "SCROLL_TO", source: { actions: [{ extraScrollOffset: { x: 0, y: 12 } }] } });
  const screen = node("list", { interactions: [scroll], children: [node("frame", { children: [node("item")] })] });
  const file = doc(screen, node("other"));
  const click = (state) => fireAt(state, file, "list", "ON_CLICK");
  const once = click(start("list"));
  assert.deepEqual(once.scrollTo, { layerId: "item", link: scroll });
  assert.equal(once.step, 0);
  assert.notEqual(click(once).scrollTo, once.scrollTo);
  assert.equal(follow(once, link("other")).scrollTo, undefined);
  assert.equal(hotspotsOf(screen, screensOf(file)).get("list").label, "list. Rolar até item");
  assert.deepEqual(prototypeWarnings(screen, file), []);
});

test("new actions are editable but invalid screen and scroll targets are diagnosed and inert", () => {
  for (const [action, target] of [["OVERLAY", "item"], ["OVERLAY", "base"], ["SWAP", "far"], ["SCROLL_TO", "outside"], ["SCROLL_TO", "base"]]) {
    const broken = link(target, { action });
    const screen = node("base", { interactions: [broken], children: [node("item")] });
    const file = doc(screen, node("other", { children: [node("outside")] }));
    file.pages.push(node("page2", { children: [node("far")] }));
    assert.equal(isEditable(broken), true);
    assert.equal(isEditable({ ...broken, trigger: "ON_PRESS" }), false);
    assert.equal(canPlay(screen, file), false);
    assert.equal(hotspotsOf(screen, screensOf(file), file).size, 0);
    assert.match(prototypeWarnings(screen, file)[0], /destino/);
  }
  assert.equal(isEditable(link(null, { action: "CLOSE" })), true);
});

const press = (keyCode, fields = {}) => ({ keyCode, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...fields });
const onKey = (keyCodes, destination, fields = {}) => link(destination, { trigger: "ON_KEY_DOWN", keyCodes, ...fields });

test("a key runs the link of the active screen with the same modifiers, wherever the layer is", () => {
  const keys = [onKey([75], "b"), onKey([16, 75], "c"), onKey([17, 18, 91, 75], "d"), onKey([39], "c", { action: "OVERLAY" })];
  const file = doc(node("a", { children: [node("group", { children: [node("hidden", { visible: false, interactions: [onKey([13], "b")] }), node("layer", { interactions: keys })] })] }),
    node("b"), node("c", { interactions: [onKey([75], "d")] }), node("d"));
  const after = (key, state = start("a")) => prototype.fireKey(state, file, key);
  assert.equal(after(press(75)).current, "b");
  assert.equal(after(press(75, { shiftKey: true })).current, "c");
  assert.equal(after(press(75, { ctrlKey: true, altKey: true, metaKey: true })).current, "d");
  // A different combination, a hidden layer and a key without a link leave the key to the player.
  for (const key of [press(75, { ctrlKey: true }), press(75, { shiftKey: true, altKey: true }), press(13), press(82), press(16, { shiftKey: true })])
    assert.equal(after(key), null);
  // Only the overlay on top listens.
  const open = after(press(39));
  assert.equal(open.overlays.length, 1);
  assert.equal(after(press(39), open), null);
  assert.equal(after(press(75), open).current, "d");
});

test("a key in more than one layer runs the link of the one on top", () => {
  const file = doc(node("a", { interactions: [onKey([13], "b")], children: [
    node("under", { interactions: [onKey([13], "b")] }), node("over", { interactions: [onKey([13], "c"), onKey([13], "b")] }),
    node("hidden", { visible: false, interactions: [onKey([13], "b")] }),
  ] }), node("b"), node("c"));
  assert.equal(prototype.fireKey(start("a"), file, press(13)).current, "c");
});

test("a key that matches belongs to the prototype even when its link changes nothing", () => {
  const variants = node("set", { isComponentSet: true, children: [node("off", { nodeType: "SYMBOL" }), node("on", { nodeType: "SYMBOL" })] });
  const toggle = node("toggle", { nodeType: "INSTANCE", instanceRef: { symbolId: "off", overrides: {} }, interactions: [onKey([32], "on", { action: "SWAP_STATE" })] });
  const file = doc(node("a", { interactions: [onKey([8], null, { action: "BACK" }), onKey([82], "deleted")], children: [toggle] }), node("b"), variants);
  const state = start("a");
  assert.equal(prototype.fireKey(state, file, press(8)), state);
  assert.equal(prototype.fireKey(state, file, press(82)), state);
  assert.equal(prototype.fireKey(state, file, press(32)).variants.toggle, "on");
});

test("Escape, controllers and keys that cannot come together are diagnosed and inert", () => {
  for (const [keyCodes, warning] of [[[27], /Esc/], [[16, 27], /Esc/], [undefined, /tecla/], [[65, 66], /tecla/]]) {
    const screen = node("a", { interactions: [onKey(keyCodes, "b")] });
    const file = doc(screen, node("b"));
    for (const key of [press(27), press(27, { shiftKey: true }), press(65), press(66)]) assert.equal(prototype.fireKey(start("a"), file, key), null);
    assert.equal(canPlay(screen, file), false);
    assert.match(prototypeWarnings(screen, file)[0], warning);
  }
  const screen = node("a", { interactions: [onKey([13], "b")] });
  const file = doc(screen, node("b"));
  assert.equal(canPlay(screen, file), true);
  assert.deepEqual(prototypeWarnings(screen, file), []);
  assert.equal(isEditable(screen.interactions[0]), false); // the panel cannot choose a key
});

test("the name of a key puts the modifiers first and never hides an unknown code", () => {
  for (const [keyCodes, name] of [[[75], "K"], [[75, 16, 17], "Ctrl + Shift + K"], [[18, 91, 55], "Alt + ⌘ + 7"], [[32], "Espaço"], [[39], "→"],
    [[16], "Shift"], [[123], "F12"], [[17, 188], "Ctrl + código 188"], [[], ""], [undefined, ""]]) assert.equal(prototype.keyName(onKey(keyCodes, "b")), name);
});

const address = (connectionURL) => link(null, { action: "URL", source: { actions: [{ connectionType: "URL", connectionURL }] } });

test("only plain web addresses can be opened from a prototype", () => {
  for (const [text, shown] of [
    ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"], ["HTTP://Example.com", "http://example.com/"],
    [" https://example.com ", "https://example.com/"], ["https://exаmple.com", "https://xn--exmple-4nf.com/"],
  ]) assert.equal(prototype.addressOf(address(text)), shown);
  for (const text of ["javascript:alert(1)", "java\nscript:alert(1)", "file:///etc/passwd", "data:text/html,a", "mailto:a@b.com", "ftp://a.com", "tel:1",
    "https://user@example.com", "https://user:pass@example.com", "https://:pass@example.com", "https://", "//example.com", "example.com", "", null, 7, { href: "https://a.com" }]) {
    assert.equal(prototype.addressOf(address(text)), null, String(text));
  }
  assert.equal(prototype.addressOf(link(null, { action: "URL" })), null);
});

test("an address link only shows the address, and an invalid one is diagnosed", () => {
  const good = address("https://example.com"), bad = address("javascript:alert(1)");
  const screen = node("a", { children: [node("good", { interactions: [good] }), node("bad", { interactions: [bad] })] });
  const file = doc(screen, node("b"));
  const state = start("a");
  const shown = fire(state, file, ["a", "good"], "ON_CLICK");
  assert.deepEqual(shown, { ...state, url: good });
  assert.equal(fire(state, file, ["a", "bad"], "ON_CLICK").url, bad);
  assert.equal(hotspotsOf(screen, screensOf(file), file).get("good").label, "good. Abrir link");
  const warnings = prototypeWarnings(screen, file);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^bad .*endereço/);
});

test("walks the six-screen transfer flow and returns with the reversed transition", () => {
  let state = start("login");
  for (const id of ["dashboard", "transferencias", "confirmacao", "concluida", "dashboard", "extrato"]) state = follow(state, link(id));
  assert.equal(state.current, "extrato");
  state = follow(state, link(null, { action: "BACK" }));
  assert.equal(state.current, "dashboard");
  assert.deepEqual([state.motion.from, state.motion.reverse], ["extrato", true]);
  assert.deepEqual(state.history.map((h) => h.screenId), ["login", "dashboard", "transferencias", "confirmacao", "concluida"]);
  // The step changes even when a screen links to itself, so the motion restarts.
  assert.notEqual(follow(state, link("dashboard")).step, state.step);
});

test("going back on the first screen does nothing", () => {
  const state = start("login");
  assert.equal(back(state), state);
});

test("transitions describe both screens, reverse on return and fall back to dissolve", () => {
  const push = transitionFrames(link("b", { transition: "PUSH_FROM_RIGHT", durationMs: 250, easing: "LINEAR" }), false);
  assert.deepEqual(push.enter, [{ transform: "translateX(100%)" }, { transform: "none" }]);
  assert.deepEqual(push.leave, [{ transform: "none" }, { transform: "translateX(-100%)" }]);
  assert.deepEqual([push.duration, push.easing, push.enterOnTop], [250, "linear", true]);
  const returning = transitionFrames(link("b", { transition: "PUSH_FROM_RIGHT" }), true);
  assert.deepEqual(returning.enter, [{ transform: "translateX(-100%)" }, { transform: "none" }]);
  assert.deepEqual(returning.leave, [{ transform: "none" }, { transform: "translateX(100%)" }]);
  const move = transitionFrames(link("b", { transition: "MOVE_FROM_BOTTOM" }), true);
  assert.deepEqual(move.leave, [{ transform: "none" }, { transform: "translateY(100%)" }]);
  assert.equal(move.enterOnTop, false);
  const exit = transitionFrames(link("b", { transition: "SLIDE_OUT_TO_LEFT" }), false);
  assert.deepEqual(exit.leave, [{ transform: "none" }, { transform: "translateX(-100%)" }]);
  assert.equal(exit.enterOnTop, false);
  assert.deepEqual(transitionFrames(link("b", { transition: "MOVE_OUT_TO_BOTTOM" }), true).enter,
    [{ transform: "translateY(100%)" }, { transform: "none" }]);
  assert.deepEqual(transitionFrames(link("b", { transition: "SMART_ANIMATE" }), false).enter, [{ opacity: 0 }, { opacity: 1 }]);
  assert.deepEqual(transitionFrames(link("b", { transition: "PUSH_OUT_TO_LEFT" }), false).enter, [{ opacity: 0 }, { opacity: 1 }]);
  assert.equal(transitionFrames(link("b", { transition: "INSTANT_TRANSITION" }), false), null);
  assert.equal(transitionFrames(link("b", { transition: "DISSOLVE", durationMs: 0 }), false), null);
});

test("a new screen is placed after every item of its page", () => {
  const file = doc(node("a", { x: 0, width: 390 }), node("b", { x: 500, width: 390 }));
  assert.equal(nextScreenX(file, "a"), 970);
});

const swap = (trigger, destinationId, fields = {}) => link(destinationId, { trigger, action: "SWAP_STATE", transition: "DISSOLVE", id: `${trigger}-${destinationId}`, ...fields });
const variant = (id, x, interactions, inner = []) => node(id, {
  nodeType: "SYMBOL", interactions, children: [node(`${id}-knob`, { name: "Botão", x, width: 20, height: 20, interactions: inner })],
});
const placed = (id, of) => ({ ...structuredClone(of), id, name: id, nodeType: "INSTANCE", instanceRef: { symbolId: of.id }, children: of.children.map((child) => ({ ...child, id: `${id}-knob` })) });
/** One instance in a screen with a link. `variants` are [id, x of the knob, links, links of the knob]. */
const play = (...variants) => {
  const symbols = variants.map((args) => variant(...args));
  const screen = node("tela", { interactions: [link("b")], children: [placed("i", symbols[0])] });
  const file = doc(screen, node("b"), node("set", { isComponentSet: true, children: symbols }));
  return { file, state: start("tela"), active: (state) => shownScreen(file, state).children[0].instanceRef.symbolId };
};
const PATH = ["tela", "i", "i-knob"];

test("variant swaps inside overlays materialize the overlay and preserve the base", () => {
  const { file } = play(["off", 0, [swap("ON_CLICK", "on")]], ["on", 50, []]);
  const menu = follow(start("b"), link("tela", { action: "OVERLAY" }));
  assert.equal(menu.current, "b");
  const on = fire(menu, file, PATH, "ON_CLICK");
  assert.equal(shownScreen(file, on).children[0].instanceRef.symbolId, "on");
  assert.equal(shownScreen(file, back(on, file)).id, "b");
});

test("a click swaps the closest variant and a layer without a click lets its parent answer", () => {
  const { file, state, active } = play(["off", 0, [swap("ON_CLICK", "on")], [swap("ON_HOVER", "on")]], ["on", 50, [swap("ON_CLICK", "off")]]);
  const on = fire(state, file, PATH, "ON_CLICK");
  assert.equal(active(on), "on");
  assert.deepEqual([on.current, on.history, on.step], ["tela", [], state.step], "the screen and its history stay");
  assert.equal(active(fire(on, file, ["tela", "i", "i/on-knob"], "ON_CLICK")), "off");
  assert.equal(active(fire(on, file, PATH, "ON_CLICK")), "off", "the pressed layer is gone, its instance is not");
  assert.equal(fire(state, file, ["tela"], "ON_CLICK").current, "b");
  assert.equal(hotspotsOf(shownScreen(file, state), screensOf(file), file).get("i").label, "i. Trocar para on");
});

test("the keyboard focus can follow a layer to the new variant", () => {
  const { file, state } = play(["one", 0, [], [swap("ON_CLICK", "two")]], ["two", 50, [], [swap("ON_CLICK", "one")]]);
  const two = fire(state, file, PATH, "ON_CLICK");
  assert.equal(afterSwap(two, file, "i-knob"), "i/two-knob");
  assert.equal(afterSwap(two, file, "i"), "i");
  assert.equal(afterSwap(two, file, "tela"), null, "it was not replaced");
  assert.equal(afterSwap(fire(two, file, ["tela", "i", "i/two-knob"], "ON_CLICK"), file, "i/two-knob"), "i-knob");
});

test("hover and press go back when they end, unless something else changed the variant", () => {
  const { file, state, active } = play(
    ["off", 0, [swap("ON_HOVER", "over"), swap("ON_PRESS", "down")]],
    ["over", 0, [swap("ON_PRESS", "down"), swap("ON_CLICK", "on")]], ["down", 0, []], ["on", 0, []],
  );
  const over = fireAt(state, file, "i", "ON_HOVER");
  assert.equal(active(over), "over");
  assert.equal(active(releaseHeld(over, file, "ON_HOVER", ["tela", "i"])), "over", "the pointer is still inside");
  assert.equal(active(releaseHeld(over, file, "ON_HOVER", ["tela"])), "off");
  const down = fire(over, file, PATH, "ON_PRESS");
  assert.equal(active(down), "down");
  assert.equal(active(releaseHeld(down, file, "ON_PRESS")), "over");
  const left = releaseHeld(down, file, "ON_HOVER", ["tela"]);
  assert.equal(active(left), "down");
  assert.equal(active(releaseHeld(left, file, "ON_PRESS")), "off", "left while pressed");
  const on = fire(over, file, PATH, "ON_CLICK");
  assert.equal(active(releaseHeld(on, file, "ON_HOVER", ["tela"])), "on");
  assert.equal(active(back(follow(over, link("b"), file), file)), "off", "leaving the screen ends the hover");
});

test("leaving two nested layers that swap the same instance brings the first variant back", () => {
  const { file, state, active } = play(["off", 0, [swap("ON_HOVER", "over")]], ["over", 0, [], [swap("ON_HOVER", "deep")]], ["deep", 0, []]);
  const deep = fireAt(fireAt(state, file, "i", "ON_HOVER"), file, "i/over-knob", "ON_HOVER");
  assert.equal(active(deep), "deep");
  const left = releaseHeld(deep, file, "ON_HOVER", ["tela"]);
  assert.deepEqual([active(left), left.held], ["off", []]);
  assert.equal(active(releaseHeld(deep, file, "ON_HOVER", ["tela", "i"])), "over", "only the inner layer was left");
});

test("a click that chooses the variant of a press that is still held stays when the press ends", () => {
  const { file, state, active } = play(
    ["off", 0, [swap("ON_PRESS", "over")]], ["over", 0, [], [swap("ON_PRESS", "deep")]], ["deep", 0, [swap("ON_CLICK", "over")]],
  );
  const both = fireAt(fireAt(state, file, "i", "ON_PRESS"), file, "i/over-knob", "ON_PRESS");
  assert.equal(active(both), "deep");
  const clicked = fireAt(both, file, "i", "ON_CLICK");
  assert.deepEqual([active(clicked), active(releaseHeld(clicked, file, "ON_PRESS")), active(back(follow(clicked, link("b"), file), file))], ["over", "over", "over"]);
});

test("a gesture ends without an error when the editor deleted or detached its instance", () => {
  for (const [trigger, layer] of [["ON_HOVER", "i"], ["ON_PRESS", "i-knob"]]) {
    const { file, state } = play(["off", 0, [swap(trigger, "over")], [swap(trigger, "over")]], ["over", 0, []]);
    const held = fireAt(state, file, layer, trigger);
    assert.equal(held.held.length, 1);
    for (const edit of [() => [], ([host]) => [{ ...host, nodeType: "FRAME", instanceRef: null }]]) {
      const edited = structuredClone(file);
      const screen = screensOf(edited).find((item) => item.id === "tela");
      screen.children = edit(screen.children);
      const after = releaseHeld(held, edited, trigger, ["tela"]);
      assert.deepEqual([after.held, after.variants], [[], {}]);
      assert.deepEqual(shownScreen(edited, after), screen);
    }
  }
});

test("a hover or a press on a layer inside the instance also goes back", () => {
  for (const [trigger, begin] of [["ON_HOVER", (s, f) => fireAt(s, f, "i-knob", "ON_HOVER")], ["ON_PRESS", (s, f) => fire(s, f, PATH, "ON_PRESS")]]) {
    const { file, state, active } = play(["off", 0, [], [swap(trigger, "over")]], ["over", 0, []]);
    const over = begin(state, file);
    assert.equal(active(over), "over");
    assert.equal(over.held.length, 1);
    assert.equal(active(releaseHeld(over, file, trigger, ["tela", "i", "i/over-knob"])), "over", "still inside the layer that took its place");
    assert.equal(active(releaseHeld(over, file, trigger, ["tela", "i"])), "off");
    assert.equal(active(back(follow(over, link("b"), file), file)), "off");
  }
});

test("entering and leaving with the mouse keep the variant", () => {
  const { file, state, active } = play(["off", 0, [swap("MOUSE_ENTER", "on")]], ["on", 0, [swap("MOUSE_LEAVE", "off")]]);
  const on = fireAt(state, file, "i", "MOUSE_ENTER");
  assert.equal(active(releaseHeld(on, file, "ON_HOVER", ["tela"])), "on");
  assert.equal(active(fireAt(on, file, "i", "MOUSE_LEAVE")), "off");
});

test("a drag runs the first link whose transition has its direction, or none", () => {
  const { file, state, active } = play(["mid", 50, [], [swap("DRAG", "left"), swap("DRAG", "right")]], ["left", 0, []], ["right", 100, []]);
  for (const x of [10, -10]) assert.equal(active(dragFrom(state, file, PATH, { x, y: 1 })), "left");
  assert.equal(dragFrom(state, file, ["tela"], { x: 10, y: 0 }), state);
  const smart = play(["mid", 50, [], [swap("DRAG", "left", { transition: "SMART_ANIMATE" }), swap("DRAG", "right")]], ["left", 0, []], ["right", 100, []]);
  assert.equal(smart.active(dragFrom(smart.state, smart.file, PATH, { x: -10, y: 1 })), "left");
  assert.equal(dragFrom(smart.state, smart.file, PATH, { x: 10, y: 1 }), smart.state, "the layer would move away from the pointer");
  const moving = (id, x, to) => node(id, { children: [node(`${id}-card`, { name: "card", x, interactions: [link(to, { trigger: "DRAG", transition: "SMART_ANIMATE" })] })] });
  const pair = doc(moving("middle", 120, "side"), moving("side", 0, "middle"));
  assert.deepEqual([-10, 10].map((x) => dragFrom(start("middle"), pair, ["middle", "middle-card"], { x, y: 1 }).current), ["side", "middle"]);
  const go = (to, transition) => link(to, { trigger: "DRAG", transition });
  const screens = doc(node("a", { interactions: [go("b", "PUSH_FROM_RIGHT"), go("c", "MOVE_FROM_LEFT"), go("d", "SLIDE_OUT_TO_TOP")] }), node("b"), node("c"), node("d"));
  const after = (x, y) => dragFrom(start("a"), screens, ["a"], { x, y }).current;
  assert.deepEqual([after(-10, 2), after(10, 2), after(2, -10), after(2, 10)], ["b", "c", "d", "a"]);
  // The panel hides the transition of an action that does not use it, so an old one must not refuse the gesture.
  const hidden = doc(node("a"), node("b", { interactions: [link(null, { trigger: "DRAG", transition: "PUSH_FROM_RIGHT", action: "BACK" })] }));
  for (const x of [10, -10]) assert.equal(dragFrom(follow(start("a"), link("b")), hidden, ["b"], { x, y: 1 }).current, "a");
});

test("each interval belongs to a variant and to a visit to the screen", () => {
  const { file, state } = play(["one", 0, [swap("AFTER_TIMEOUT", "two", { timeoutMs: 4000 })]], ["two", 0, [swap("AFTER_TIMEOUT", "one", { timeoutMs: 0 })]]);
  const [first] = timersOf(state, file);
  assert.equal(first.delay, 4000);
  const next = fireAt(state, file, first.layerId, "AFTER_TIMEOUT");
  const [second] = timersOf(next, file);
  assert.ok(second.delay > 0, "two variants without a wait must not freeze the app");
  const third = timersOf(fireAt(next, file, second.layerId, "AFTER_TIMEOUT"), file);
  assert.equal(third.length, 1);
  assert.notEqual(first.key, second.key);
  assert.notEqual(timersOf(back(follow(state, link("b"))), file)[0].key, first.key);
  assert.deepEqual(timersOf(follow(state, link("b")), file), []);
  // A longer wait would overflow the timer of the browser, which would then end at once.
  const long = play(["one", 0, [swap("AFTER_TIMEOUT", "two", { timeoutMs: 1e12 })]], ["two", 0, []]);
  assert.equal(timersOf(long.state, long.file)[0].delay, 2 ** 31 - 1);
});

test("variants stay when the person returns to a screen, and starting again resets them", () => {
  const { file, state, active } = play(["off", 0, [swap("ON_CLICK", "on")]], ["on", 0, []]);
  const on = fire(state, file, PATH, "ON_CLICK");
  assert.equal(active(back(follow(on, link("b"), file), file)), "on");
  assert.equal(active(start("tela")), "off");
});

test("screens share the variants of the instances that match by name, except in a link from before May 2023", () => {
  const [off, on, other] = ["off", "on", "other"].map((id) => variant(id, 0, []));
  const menu = (id, fields) => ({ ...placed(id, off), name: "Menu", ...fields });
  const header = (id, ...children) => node(id, { name: "Topo", children });
  const file = doc(
    node("home", { children: [header("h1", menu("m1"), menu("m2")), menu("m3")] }),
    node("next", { children: [menu("n0", { name: "Outro" }), header("h2", menu("n1"), menu("n2"))] }),
    node("plain", { children: [header("h4", { ...placed("p1", other), name: "Menu" })] }),
    node("set", { isComponentSet: true, children: [off, on] }), node("set2", { isComponentSet: true, children: [other] }),
  );
  const before = structuredClone(file);
  const left = { ...start("home"), variants: { m2: "on", m3: "on" }, chosen: ["m2"] };
  const older = { source: { actions: [{}] } };
  // The second "Menu" of "Topo" finds the second one, and the one outside it finds nothing.
  const there = follow(left, link("next"), file);
  assert.deepEqual([there.variants, there.chosen], [{ m2: "on", m3: "on", n2: "on" }, ["m2", "n2"]]);
  assert.deepEqual(follow(left, link("next", older), file).variants, left.variants);
  assert.equal(shownScreen(file, there).children[1].children[1].instanceRef.symbolId, "on");
  // What changed there comes back, and the screen that another component has stays as it is.
  const changed = { ...there, variants: { ...there.variants, n1: "on", n2: "off" }, chosen: ["m2", "n1"] };
  assert.deepEqual([back(changed, file).variants, back(changed, file).chosen], [{ m1: "on", m2: "off", m3: "on", n1: "on", n2: "off" }, ["n1", "m1"]]);
  const arrived = { ...changed, history: [{ screenId: "home", link: link("next", older) }] };
  assert.deepEqual(back(arrived, file).variants, changed.variants);
  // A link that comes back has its own rule.
  const goBack = (fields) => link(null, { action: "BACK", ...fields });
  assert.deepEqual(follow(changed, goBack(older), file).variants, changed.variants);
  assert.deepEqual(follow(arrived, goBack(), file).variants, back(changed, file).variants);
  assert.deepEqual(follow({ ...left, variants: { m1: "on" } }, link("plain"), file).variants, { m1: "on" });
  assert.deepEqual(file, before);
});

test("an overlay takes the variants of what is open and gives its own to what comes after it", () => {
  const [off, on] = ["off", "on"].map((id) => variant(id, 0, []));
  const ids = ["home", "menu", "sheet", "next"];
  const file = doc(...ids.map((id) => node(id, { children: [{ ...placed(`${id}-key`, off), name: "Chave" }] })),
    node("set", { isComponentSet: true, children: [off, on] }));
  const shown = (playback) => Object.fromEntries(ids.map((id) => [id, prototype.shownFrame(file, playback, id).children[0].instanceRef.symbolId]));
  const older = { source: { actions: [{}] } };
  const choose = (playback, id, symbol) => ({ ...playback, variants: { ...playback.variants, [`${id}-key`]: symbol } });
  const menu = follow(choose(start("home"), "home", "on"), link("menu", { action: "OVERLAY" }), file);
  assert.deepEqual(shown(menu), { home: "on", menu: "on", sheet: "off", next: "off" });
  const changed = choose(menu, "menu", "off");
  assert.equal(shown(changed).home, "on", "the screen below waits until the overlay closes");
  for (const close of [back(changed, file), follow(changed, link(null, { action: "CLOSE" }), file)]) assert.deepEqual([close.overlays.length, shown(close).home], [0, "off"]);
  assert.equal(shown(follow(changed, link(null, { action: "CLOSE", ...older }), file)).home, "on");
  // The highest frame has the last word in the next screen, which then shares it on the way back.
  const next = follow(changed, link("next"), file);
  assert.deepEqual([shown(next).next, shown(back(next, file)).home], ["off", "off"]);
  const sheet = follow(choose(follow(start("home"), link("menu", { action: "OVERLAY" }), file), "menu", "on"), link("sheet", { action: "SWAP" }), file);
  assert.deepEqual([shown(sheet).sheet, shown(back(sheet, file)).home], ["on", "on"]);
  assert.equal(shown(follow(choose(start("home"), "home", "on"), link("menu", { action: "OVERLAY", ...older }), file)).menu, "off");
});

test("the variants of an instance go through the screens that do not have it", () => {
  const [off, on] = ["off", "on"].map((id) => variant(id, 0, []));
  const key = (id) => ({ ...placed(`${id}-key`, off), name: "Chave" });
  const file = doc(...["home", "next", "menu"].map((id) => node(id, { children: [key(id)] })), node("empty"), node("bare"),
    node("set", { isComponentSet: true, children: [off, on] }));
  const shown = (playback, id) => prototype.shownFrame(file, playback, id).children[0].instanceRef.symbolId;
  const choose = (playback, id, symbol) => ({ ...playback, variants: { ...playback.variants, [`${id}-key`]: symbol } });
  const go = (playback, to, fields) => follow(playback, link(to, fields), file);
  const older = { source: { actions: [{}] } };
  const home = choose(start("home"), "home", "on");
  assert.equal(shown(go(go(home, "empty"), "next"), "next"), "on");
  assert.equal(shown(go(go(home, "empty", older), "next"), "next"), "off", "a link from before May 2023 keeps nothing");
  assert.equal(shown(go(go(home, "empty"), "next", older), "next"), "off");
  // A reset only counts in the screen that the link opens.
  file.pages[0].children[0].interactions = [link("empty", { source: { stateManagementVersion: 1, actions: [{ transitionResetInteractiveComponents: true }] } })];
  assert.equal(shown(go(fireAt(home, file, "home", "ON_CLICK"), "next"), "next"), "on");
  // The last change wins, and a screen only hears about what came after it.
  const changed = choose(go(home, "next"), "next", "off");
  assert.equal(shown(go(go(changed, "empty"), "home"), "home"), "off");
  const again = choose(back(changed, file), "home", "on");
  assert.equal(shown(back(go(again, "empty", { action: "OVERLAY" }), file), "home"), "on");
  // The first overlay had the instance, and the one that took its place does not.
  const menu = choose(go(start("home"), "menu", { action: "OVERLAY" }), "menu", "on");
  assert.equal(shown(back(go(menu, "bare", { action: "SWAP" }), file), "home"), "on");
  assert.equal(shown(back(go(menu, "empty"), file), "home"), "on");
});

test("a link that goes back leaves the overlay and its screen, as in Figma", () => {
  const [off, on] = ["off", "on"].map((id) => variant(id, 0, []));
  const key = (id) => ({ ...placed(`${id}-key`, off), name: "Chave" });
  const returns = (fields) => link(null, { action: "BACK", ...fields });
  const reset = { source: { stateManagementVersion: 1, actions: [{ transitionResetInteractiveComponents: true }] } };
  const file = doc(...["first", "home"].map((id) => node(id, { children: [key(id)] })),
    node("menu", { interactions: [returns()], children: [key("menu")] }), node("set", { isComponentSet: true, children: [off, on] }));
  const click = (playback, links) => {
    file.pages[0].children[2].interactions = links;
    return fireAt(playback, file, "menu", "ON_CLICK");
  };
  const shown = (playback, id) => prototype.shownFrame(file, playback, id).children[0].instanceRef.symbolId;
  const opened = (from) => {
    const menu = follow(from, link("menu", { action: "OVERLAY" }), file);
    return { ...menu, variants: { ...menu.variants, "menu-key": "on" } };
  };
  const menu = opened(follow(start("first"), link("home"), file));
  const returned = click(menu, [returns()]);
  assert.deepEqual([returned.current, returned.overlays, returned.history, shown(returned, "first")], ["first", [], [], "on"]);
  const clean = click(menu, [returns(reset)]);
  assert.deepEqual([clean.current, clean.overlays, shown(clean, "first")], ["first", [], "off"]);
  assert.equal(shown(follow(clean, link("home"), file), "home"), "off", "the overlay does not count after a reset");
  const alone = opened(start("home"));
  assert.equal(click(alone, [returns()]), alone, "there is no screen to go back to");
  // The button of the player only closes what is on top.
  assert.deepEqual([back(menu, file).current, back(menu, file).overlays], ["home", []]);
});

test("sharing many variants draws the next screen only once for each level of instances", () => {
  const [off, on] = ["off", "on"].map((id) => variant(id, 0, []));
  const screen = (id) => node(id, { children: Array.from({ length: 300 }, (_, i) => ({ ...placed(`${id}${i}`, off), name: `Chave ${i}` })) });
  const file = doc(screen("a"), screen("b"), node("set", { isComponentSet: true, children: [off, on] }));
  let reads = 0;
  const { children } = file.pages[0].children[1];
  const { instanceRef } = children[0];
  Object.defineProperty(children[0], "instanceRef", { enumerable: true, get: () => { reads += 1; return instanceRef; } });
  const from = { ...start("a"), variants: Object.fromEntries(children.map((_, i) => [`a${i}`, "on"])) };
  const { variants } = follow(from, link("b"), file);
  assert.equal(Object.values(variants).filter((id) => id === "on").length, 600);
  assert.ok(reads < 30, `an instance was read ${reads} times`);
});

const resetting = (destinationId, fields = {}) => link(destinationId, {
  source: { actions: [{ transitionResetInteractiveComponents: true }] }, ...fields,
});

test("a link that resets components restores only the screen it opens", () => {
  const { file, state, active } = play(["off", 0, [swap("ON_CLICK", "on")]], ["on", 0, []]);
  const before = structuredClone(file);
  const [home, other] = file.pages[0].children;
  other.children.push({ ...structuredClone(home.children[0]), id: "j" });
  const click = (from, links) => {
    const { id } = shownScreen(file, from);
    screensOf(file).find((screen) => screen.id === id).interactions = links;
    return fireAt(from, file, id, "ON_CLICK");
  };
  const on = fire(state, file, PATH, "ON_CLICK");
  const away = click(on, [resetting("b")]);
  assert.equal(away.variants.i, "on", "the screen that was left keeps its variants");
  assert.equal(active(back(away)), "on", "Back does not repeat the reset of the link that left");
  const changed = fireAt(away, file, "j", "ON_CLICK");
  assert.equal(changed.variants.j, "on");
  assert.deepEqual(click(changed, [resetting("tela")]).variants, { i: "off", j: "on" });
  assert.deepEqual(click(changed, [link("tela")]).variants, { i: "on", j: "on" });
  assert.deepEqual(click(changed, [resetting(null, { action: "BACK" })]).variants, { j: "on" });
  assert.deepEqual(click(changed, [resetting("b")]).variants, { i: "on", j: "off" }, "a link to the same screen");
  assert.deepEqual(click(changed, [resetting("tela", { action: "OVERLAY" })]).variants, { i: "off", j: "on" });
  // In the rule of today, the original also comes along on the way back.
  const source = { stateManagementVersion: 1, actions: [{ transitionResetInteractiveComponents: true }] };
  const reset = click(on, [link("b", { source })]);
  assert.deepEqual([reset.variants, back(reset, file).variants], [{ i: "on", j: "off" }, { i: "off", j: "off" }]);
  assert.deepEqual(click(state, [link("b", { source })]).variants, {}, "nobody changed anything");
  const returned = click(click(on, [link("b")]), [link(null, { action: "BACK", source })]);
  assert.deepEqual([returned.current, returned.variants], ["tela", { j: "on" }]);
  assert.deepEqual(file.pages[0].children[2], before.pages[0].children[2]);
});

test("closing an overlay resets nothing, and nested instances go back with their screen", () => {
  const { file, state } = play(["off", 0, [swap("ON_CLICK", "on")]], ["on", 0, []]);
  const [home, other] = file.pages[0].children;
  const nested = { ...state, variants: { i: "on", "i/on-knob": "x", elsewhere: "y" } };
  home.interactions = [resetting("b", { action: "OVERLAY" })];
  other.interactions = [resetting(null, { action: "CLOSE" })];
  const menu = fireAt(nested, file, "tela", "ON_CLICK");
  assert.deepEqual(fireAt(menu, file, "b", "ON_CLICK").variants, nested.variants);
  other.interactions = [resetting("tela")];
  assert.deepEqual(fireAt(menu, file, "b", "ON_CLICK").variants, { elsewhere: "y", i: "off" });
});
