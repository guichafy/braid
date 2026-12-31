import assert from "node:assert/strict";
import test from "node:test";
import { canPlay, fireAt, fireKey, hotspotsOf, newLink, prototypeWarnings, shownFrame, shownScreen, start } from "../src/lib/prototype.ts";
import { executeActions } from "../src/lib/prototypeState.ts";

const guid = (localID) => ({ sessionID: 1, localID });
const alias = (id) => ({ value: { alias: { guid: guid(id) } } });
const number = (floatValue) => ({ value: { floatValue } });
const expr = (expressionFunction, ...expressionArguments) => ({
  value: { expressionValue: { expressionFunction, expressionArguments } },
});
const set = (id, value) => ({ connectionType: "SET_VARIABLE", targetVariable: { id: { guid: guid(id) } }, targetVariableData: value });
const increment = set(10, expr("ADDITION", alias(10), number(1)));
const mode = { connectionType: "SET_VARIABLE_MODE", targetVariableSetID: { guid: guid(20) }, targetVariableModeID: guid(22) };
const navigate = (id) => ({ connectionType: "INTERNAL_NODE", transitionNodeID: guid(id), navigationType: "NAVIGATE" });
const conditional = (...conditionalActions) => ({ connectionType: "CONDITIONAL", conditionalActions });
const link = (...actions) => ({
  ...newLink(null), action: actions.length === 1 ? actions[0].connectionType : "MULTIPLE",
  source: { event: { interactionType: "ON_CLICK" }, actions },
});
const node = (id, extra) => ({ id: "1:" + id, name: "N" + id, nodeType: "FRAME", visible: true, children: [], fills: [], strokes: [], ...extra });
const variable = (id, name, valueType, value, modeValues = {}) => ({ id: "1:" + id, name, valueType, value, modeValues, collectionId: "1:20" });
const doc = {
  pages: [node(1, { children: [
    node(2, { children: [
      node(3, { interactions: [link(increment, mode)] }),
      node(4, { nodeType: "TEXT", boundVariables: { TEXT_DATA: "count" }, text: { characters: "0" }, fills: [{ boundVariable: "accent" }] }),
      node(5, { interactions: [link(conditional(
        { condition: expr("LESS_THAN", alias(10), number(1)), actions: [navigate(6)] },
        { condition: expr("EQUALS", alias(10), number(1)), actions: [navigate(7)] },
        { actions: [navigate(8)] },
      ))] }),
    ] }),
    node(6), node(7), node(8),
  ] })],
  variables: [
    variable(10, "count", "FLOAT", 0),
    variable(11, "color", "COLOR", "#000000", { "1:21": "#000000", "1:22": "#00FF00" }),
    variable(12, "accent", "COLOR", { alias: { guid: guid(11) } }),
    variable(13, "enabled", "BOOLEAN", false),
  ],
  variableCollections: [{ id: "1:20", defaultModeId: "1:21", modes: [{ modeId: "1:21" }, { modeId: "1:22" }] }],
};

test("prototype variables, alias bindings and if / else if / else only affect the current playback", () => {
  const before = structuredClone(doc);
  const state = start("1:2");
  const screen = shownScreen(doc, state);
  assert.equal(canPlay(screen, doc), true);
  assert.equal(hotspotsOf(screen, [screen], doc).size, 2);
  const click = (old, id) => fireAt(old, doc, "1:" + id, "ON_CLICK");
  assert.equal(click(state, 5).current, "1:6");
  const once = click(state, 3);
  const counter = shownScreen(doc, once).children[1];
  assert.equal(counter.text.characters, "1");
  assert.deepEqual(counter.fills[0].color, { r: 0, g: 1, b: 0, a: 1 });
  assert.equal(click(once, 5).current, "1:7");
  assert.equal(click(click(once, 3), 5).current, "1:8");
  assert.equal(shownScreen(doc, start("1:2")).children[1].text.characters, "0");
  assert.deepEqual(doc, before);
});

test("legacy Kiwi variable fields, nested expressions and sequential assignments", () => {
  const change = { connectionType: "SET_VARIABLE", targetVariableID: guid(13), targetVariableValue: { boolValue: true } };
  const result = executeActions(doc, link(change, increment, set(10, expr("TERNARY", alias(13),
    expr("MULTIPLY", alias(10), number(5)), number(0)))));
  assert.deepEqual(result.state.values, { "1:10": 5, "1:13": true });
});

test("multiple actions and nested conditions swap a complete variant from the internal library", () => {
  const swap = { ...navigate(32), navigationType: "SWAP_STATE" };
  const variant = (id, child) => node(id, { nodeType: "SYMBOL", children: [node(child)] });
  const variants = node(30, { isComponentSet: true, children: [variant(31, 41), variant(32, 42)] });
  for (const interaction of [
    link(increment, swap),
    link(conditional(
      { condition: alias(13), actions: [navigate(6)] },
      { actions: [increment, conditional({ condition: expr("EQUALS", alias(10), number(1)), actions: [swap] })] },
    )),
  ]) {
    const host = node(33, {
      nodeType: "INSTANCE", instanceRef: { symbolId: "1:31" }, interactions: [interaction], children: [node(41)],
    });
    const project = { ...doc, internalSets: [variants], pages: [node(1, { children: [node(2, { children: [host] })] })] };
    const played = fireAt(start("1:2"), project, host.id, "ON_CLICK");
    const after = shownScreen(project, played).children[0];
    assert.equal(played.local.values["1:10"], 1);
    assert.equal(after.instanceRef.symbolId, "1:32");
    assert.deepEqual(after.children.map((child) => child.name), ["N42"]);
    assert.equal(host.children[0].name, "N41");
  }
});

test("diagnostics identify each affected link and branch without blocking valid actions", () => {
  const file = structuredClone(doc);
  const screen = file.pages[0].children[0];
  const [button] = screen.children;
  button.interactions = [
    link(conditional(
      { condition: alias(13), actions: [navigate(999)] },
      { actions: [increment, navigate(6)] },
    )),
    link(increment, { connectionType: "URL", url: "do-not-show" }),
    { ...newLink("1:6"), transition: "SMART_ANIMATE" },
    { ...newLink("1:6"), action: "OVERLAY" },
    newLink("1:7"),
  ];
  const warnings = prototypeWarnings(screen, file);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /N3.*1.*[Rr]amo 1.*destino/);
  assert.match(warnings[1], /N3.*2.*[Ll]ink/);
  assert.doesNotMatch(warnings.join(" "), /do-not-show/);
  const played = fireAt(start("1:2"), file, button.id, "ON_CLICK");
  assert.equal(played.current, "1:6");
  assert.equal(played.local.values["1:10"], 1);
});

test("conditional overlays and scrolling use the selected action's own Kiwi data", () => {
  const file = structuredClone(doc);
  const [screen, menu, help] = file.pages[0].children;
  const [button] = screen.children;
  const open = { ...navigate(6), navigationType: "OVERLAY", overlayRelativePosition: { x: 12, y: 34 } };
  const swap = { ...navigate(7), navigationType: "SWAP", easingType: "LINEAR", transitionDuration: 0.25 };
  const close = { connectionType: "CLOSE" };
  const scroll = { ...navigate(4), navigationType: "SCROLL_TO", extraScrollOffset: { x: 5, y: 6 } };
  button.interactions = [link(increment, conditional(
    { condition: expr("EQUALS", alias(10), number(1)), actions: [open] },
    { actions: [scroll] },
  ))];
  menu.interactions = [link(conditional({ actions: [swap] }))];
  help.interactions = [link(conditional({ actions: [close] }))];
  const before = structuredClone(file);
  const click = (state, layer) => fireAt(state, file, layer.id, "ON_CLICK");
  const opened = click(start(screen.id), button);
  assert.equal(shownScreen(file, opened).id, menu.id);
  assert.equal(shownFrame(file, opened, screen.id).children[1].text.characters, "1");
  assert.deepEqual(opened.overlays[0].link.source.actions, [open]);
  assert.equal(opened.overlays[0].layerId, button.id);
  const swapped = click(opened, menu);
  assert.equal(shownScreen(file, swapped).id, help.id);
  assert.equal(swapped.overlays[0].link.durationMs, 250);
  assert.equal(swapped.overlays[0].link.easing, "LINEAR");
  const closed = click(swapped, help);
  assert.deepEqual(closed.overlays, []);
  const scrolled = click(closed, button);
  assert.equal(scrolled.scrollTo.layerId, "1:4");
  assert.deepEqual(scrolled.scrollTo.link.source.actions, [scroll]);
  assert.deepEqual(file, before);
  for (const frame of [screen, menu, help]) assert.deepEqual(prototypeWarnings(frame, file), []);
  button.interactions = [link(open, swap)];
  const base = start(screen.id);
  const replaced = click(base, button);
  assert.equal(replaced.overlays[0].screenId, help.id);
  assert.equal(replaced.local, undefined);
  button.interactions = [link(conditional({ actions: [close] }))];
  assert.equal(click(base, button), base);
});

test("each branch resolves scroll destinations in the frame that it opens", () => {
  const file = structuredClone(doc);
  const [screen, menu] = file.pages[0].children;
  const [button] = screen.children;
  menu.children = [node(9)];
  const open = { ...navigate(6), navigationType: "OVERLAY" };
  const scroll = (id) => ({ ...navigate(id), navigationType: "SCROLL_TO" });
  button.interactions = [link(conditional(
    { condition: expr("NOT", alias(13)), actions: [open, scroll(9)] },
    { actions: [scroll(4)] },
  ))];
  const state = fireAt(start(screen.id), file, button.id, "ON_CLICK");
  assert.equal(state.scrollTo.layerId, "1:9");
  assert.equal(shownScreen(file, state).id, menu.id);
  assert.deepEqual(prototypeWarnings(screen, file), []);
  button.interactions = [link(increment, open, scroll(4))];
  const before = start(screen.id);
  assert.equal(fireAt(before, file, button.id, "ON_CLICK"), before);
  assert.match(prototypeWarnings(screen, file)[0], /camada de destino/);
});

test("diagnostics check variable and mode references in every branch without applying changes", () => {
  const file = structuredClone(doc);
  const [screen] = file.pages[0].children;
  const [button] = screen.children;
  const before = start(screen.id);
  for (const [bad, problem] of [
    [set(99, number(1)), /variável/i],
    [{ ...mode, targetVariableSetID: { guid: guid(99) } }, /coleção/i],
    [{ ...mode, targetVariableModeID: guid(99) }, /modo/i],
    [set(10, expr("ADDITION", alias(99), number(1))), /variável/i],
  ]) {
    button.interactions = [link(conditional(
      { condition: alias(13), actions: [mode, increment] },
      { actions: [increment, bad, navigate(6)] },
    ))];
    const [warning] = prototypeWarnings(screen, file);
    assert.match(warning, /N3.*Ligação 1.*Ramo 2/);
    assert.match(warning, problem);
    assert.equal(fireAt(before, file, button.id, "ON_CLICK"), before);
  }
  button.interactions = [link(mode, increment, navigate(6))];
  assert.deepEqual(prototypeWarnings(screen, file), []);
  assert.equal(fireAt(before, file, button.id, "ON_CLICK").current, "1:6");
});

test("diagnostics follow the screens reached before a shared scroll action", () => {
  const file = structuredClone(doc);
  const [screen, next] = file.pages[0].children;
  const [button] = screen.children;
  next.children = [node(9)];
  const scroll = { ...navigate(9), navigationType: "SCROLL_TO" };
  const branch = { condition: alias(13), actions: [navigate(6)] };
  button.interactions = [link(conditional(branch, { actions: [navigate(6)] }), scroll)];
  const played = fireAt(start(screen.id), file, button.id, "ON_CLICK");
  assert.equal(played.current, next.id);
  assert.equal(played.scrollTo.layerId, "1:9");
  assert.deepEqual(prototypeWarnings(screen, file), []);
  button.interactions = [link(conditional(branch, { actions: [navigate(7)] }), scroll)];
  assert.match(prototypeWarnings(screen, file)[0], /camada de destino/);
  button.interactions = [link(conditional(branch), scroll)];
  assert.match(prototypeWarnings(screen, file)[0], /camada de destino/);
});

test("diagnostics agree with playback after closing or swapping overlays", () => {
  const file = structuredClone(doc);
  const [screen] = file.pages[0].children;
  const [button] = screen.children;
  const go = (navigationType, id) => ({ ...navigate(id), navigationType });
  const close = { connectionType: "CLOSE" };
  const before = start(screen.id);
  for (const [actions, problem] of [
    [[navigate(7), close, go("OVERLAY", 2)]],
    [[go("OVERLAY", 6), close, go("SCROLL_TO", 4)]],
    [[navigate(6), navigate(7), { connectionType: "BACK" }, go("OVERLAY", 2)]],
    [[navigate(7), close, go("OVERLAY", 7)], /tela de destino/],
    [[go("SWAP", 7), close, go("OVERLAY", 7)], /tela de destino/],
    [[go("OVERLAY", 6), go("SWAP", 2), go("SCROLL_TO", 4)], /camada de destino/],
  ]) {
    // The increment changes the state, so only a cancelled sequence returns the same playback.
    button.interactions = [link(increment, ...actions)];
    const warnings = prototypeWarnings(screen, file);
    assert.equal(fireAt(before, file, button.id, "ON_CLICK") === before, !!problem);
    if (problem) assert.match(warnings[0], problem);
    else assert.deepEqual(warnings, []);
  }
  // Many conditions in a row still fit in the budget when they lead to the same screens.
  const either = conditional({ condition: alias(13), actions: [navigate(6)] }, { actions: [navigate(7)] });
  button.interactions = [link(...Array(20).fill(either))];
  assert.deepEqual(prototypeWarnings(screen, file), []);
});

test("diagnostics start from the screens and overlays that are already open", () => {
  const file = structuredClone(doc);
  const [screen, sheet] = file.pages[0].children;
  const [button] = screen.children;
  const go = (navigationType, id) => ({ ...navigate(id), navigationType });
  const close = { connectionType: "CLOSE" };
  const back = { connectionType: "BACK" };
  sheet.children = [node(9)];
  const click = (state, layer) => fireAt(state, file, layer.id, "ON_CLICK");
  button.interactions = [{ ...newLink(sheet.id), action: "OVERLAY" }];
  const opened = click(start(screen.id), button);
  button.interactions = [newLink(sheet.id)];
  const visited = click(start(screen.id), button);
  for (const [state, actions, problem] of [
    [opened, [close, go("SCROLL_TO", 4)]],
    [opened, [close, go("SCROLL_TO", 9)], /camada de destino.*“N2”/],
    [opened, [go("SWAP", 7), close, go("SCROLL_TO", 4)]],
    [opened, [go("OVERLAY", 7), close, go("SCROLL_TO", 9)]],
    [opened, [go("OVERLAY", 7), close, close, go("SCROLL_TO", 9)], /camada de destino.*“N2”/],
    [visited, [back, go("SCROLL_TO", 4)]],
    [visited, [back, go("SCROLL_TO", 9)], /camada de destino.*“N2”/],
    [visited, [close, go("SCROLL_TO", 9)]],
  ]) {
    sheet.interactions = [link(increment, ...actions)];
    const before = structuredClone([state, file]);
    const warnings = prototypeWarnings(shownScreen(file, state), file, state);
    assert.deepEqual([state, file], before);
    assert.equal(click(state, sheet) === state, !!problem);
    if (problem) assert.match(warnings[0], problem);
    else assert.deepEqual(warnings, []);
  }
  // The inspector has no playback, so the overlay is its own base there.
  sheet.interactions = [link(close, go("SCROLL_TO", 9))];
  assert.deepEqual(prototypeWarnings(sheet, file), []);
});

test("invalid destinations cancel all changes in the selected branch", () => {
  for (const bad of [navigate(999), { ...navigate(6), navigationType: "SWAP_STATE" },
    { ...navigate(4), navigationType: "OVERLAY" }, { ...navigate(999), navigationType: "SWAP" },
    { ...navigate(6), navigationType: "SCROLL_TO" }]) {
    const file = structuredClone(doc);
    const button = file.pages[0].children[0].children[0];
    const before = fireAt(start("1:2"), file, button.id, "ON_CLICK");
    for (const actions of [[bad], [bad, navigate(7)]]) {
      button.interactions = [link(increment, conditional({ actions }))];
      assert.match(prototypeWarnings(file.pages[0].children[0], file)[0], /Ramo 1.*destino/);
      assert.equal(fireAt(before, file, button.id, "ON_CLICK"), before);
      assert.equal(shownScreen(file, before).children[1].text.characters, "1");
    }
  }
});

test("a key changes variables and takes the branch of a condition", () => {
  const trigger = { trigger: "ON_KEY_DOWN", keyCodes: [13] };
  const count = { ...link(increment, conditional({ condition: expr("EQUALS", alias(10), number(2)), actions: [navigate(6)] })), ...trigger };
  const file = { ...doc, pages: [node(1, { children: [node(2, { interactions: [count] }), node(6)] })] };
  const enter = (state) => fireKey(state, file, { keyCode: 13, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
  // The first press finds no branch to take and still counts.
  const once = enter(start("1:2"));
  assert.deepEqual([once.current, once.local.values["1:10"]], ["1:2", 1]);
  assert.equal(enter(once).current, "1:6");
});

test("an address inside a sequence runs with the other actions and is diagnosed like the rest", () => {
  const url = (connectionURL) => ({ connectionType: "URL", connectionURL });
  const screen = (...actions) => node(2, { interactions: [link(...actions)] });
  for (const [connectionURL, warnings] of [["https://example.com", 0], ["file:///etc/passwd", 1]]) {
    const file = { ...doc, pages: [node(1, { children: [screen(url(connectionURL), increment, conditional({ actions: [navigate(6)] })), node(6)] })] };
    const next = fireAt(start("1:2"), file, "1:2", "ON_CLICK");
    assert.equal(next.current, "1:6");
    assert.equal(next.local.values["1:10"], 1);
    assert.equal(next.url.source.actions[0].connectionURL, connectionURL);
    assert.equal(prototypeWarnings(file.pages[0].children[0], file).length, warnings);
  }
  // An unknown action still cancels everything, including the address.
  const broken = { ...doc, pages: [node(1, { children: [screen(url("https://example.com"), { connectionType: "UPDATE_MEDIA_RUNTIME" })] })] };
  const state = start("1:2");
  assert.equal(fireAt(state, broken, "1:2", "ON_CLICK"), state);
  assert.equal(prototypeWarnings(broken.pages[0].children[0], broken).length, 1);
});

test("unknown expressions, cycles, invalid targets and over-budget actions fail atomically", () => {
  const cycle = structuredClone(doc);
  cycle.variables[0].value = alias(10).value;
  assert.equal(executeActions(cycle, link(increment)), undefined);
  let deep = number(1);
  for (let i = 0; i < 64; i++) deep = expr("NEGATE", deep);
  for (const bad of [set(10, deep), set(10, expr("DIVIDE", number(1), number(0))),
    set(10, { value: { textValue: "wrong type" } }), set(99, number(1)),
    { ...mode, targetVariableModeID: guid(999) }, { connectionType: "UPDATE_MEDIA_RUNTIME" },
    conditional({ condition: expr("UNKNOWN", number(1)), actions: [navigate(6)] }, { actions: [navigate(7)] }),
  ]) assert.equal(executeActions(doc, link(increment, bad)), undefined);
  assert.equal(executeActions(doc, link(...Array(129).fill(increment))), undefined);
});
