import assert from "node:assert/strict";
import test from "node:test";
import { canPlay, fireAt, fireKey, follow, hotspotsOf, inspectVariants, newLink, prototypeWarnings, releaseHeld, restoreValues, setMode, setVariable, shownFrame, shownScreen, start, stepTo, timersOf } from "../src/lib/prototype.ts";
import { displacement, variantWith } from "../src/lib/interactive.ts";
import { enlarged } from "../src/lib/scale.ts";
import { controlVariables, executeActions, inspectState } from "../src/lib/prototypeState.ts";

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
/** A playback that changed every variable, so that each layer reads its own again. */
const changed = ({ variables, variableCollections = [] }) => ({ modes: {}, values: Object.fromEntries(variables.flatMap(({ id, value, modeValues, collectionId }) => {
  const modes = variableCollections.find((item) => item.id === collectionId)?.modes;
  return modes ? modes.map(({ modeId }) => [`${id} ${modeId}`, modeValues[modeId] ?? value]) : [[id, value]];
})) });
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
    { ...variable(10, "count", "FLOAT", 0), collectionId: "1:9" },
    variable(11, "color", "COLOR", "#000000", { "1:21": "#000000", "1:22": "#00FF00" }),
    variable(12, "accent", "COLOR", { alias: { guid: guid(11) } }),
    { ...variable(13, "enabled", "BOOLEAN", false), collectionId: "1:9" },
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

test("an action only changes what reads its variable, and a variant takes the modes of the screen", () => {
  // Older libraries were saved with the colors of Dark and have Light as the default mode.
  const white = { r: 1, g: 1, b: 1, a: 1 }, black = { r: 0, g: 0, b: 0, a: 1 };
  const ink = (id, color) => node(id, { fills: [{ boundVariable: "ink", color }] });
  const button = (id, modes) => node(id, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:60" }, activeModes: modes, children: [ink(id + 1, white)] });
  const symbol = (id, name) => node(id, { nodeType: "SYMBOL", variantProperties: { on: name }, children: [ink(id + 1, white)] });
  const file = {
    pages: [node(1, { children: [
      node(2, { children: [node(3, { interactions: [link(increment)] }), ink(4, white), button(40), button(50, { "1:20": "1:22" })] }),
      node(59, { isComponentSet: true, activeModes: {}, children: [symbol(60, "no"), symbol(70, "yes")] }),
    ] })],
    variables: [variable(10, "count", "FLOAT", 0), variable(12, "ink", "COLOR", "#000000", { "1:21": "#000000", "1:22": "#FFFFFF" })],
    variableCollections: doc.variableCollections,
  };
  const colors = (state) => shownScreen(file, state).children.slice(1).map((layer) => (layer.children[0] ?? layer).fills[0].color);
  const once = fireAt(start("1:2"), file, "1:3", "ON_CLICK");
  assert.equal(once.local.values["1:10 1:21"], 1);
  assert.deepEqual(colors(once), [white, white, white]);
  assert.deepEqual(colors({ ...once, variants: { "1:40": "1:70" } }), [white, white, white]);
  // The person can still choose the mode that the file names as the default.
  assert.deepEqual(colors(setMode(once, file, "1:20", "1:21")), [black, black, black]);
  for (const layer of file.pages[0].children[1].children) layer.children[0].fills[0].color = black;
  assert.deepEqual(colors({ ...once, variants: { "1:40": "1:70", "1:50": "1:70" } }), [white, black, white]);
});

test("a decimal of the file, which has 32 bits, is the number that the person typed", () => {
  const file = structuredClone(doc);
  const count = (value) => { file.variables[0].value = value; return file; };
  const equals = (a, b) => link(conditional({ condition: expr("EQUALS", a, b), actions: [navigate(7)] }, { actions: [navigate(8)] }));
  const goesTo = (test) => executeActions(file, test).navigations[0].destinationId;
  count(Math.fround(19.9));
  assert.equal(goesTo(equals(alias(10), number(19.9))), "1:7");
  assert.equal(shownScreen(file, setVariable(start("1:2"), file, "1:10", Math.fround(4.7))).children[1].text.characters, "4.7");
  assert.equal(inspectState(file)[0].variables[0].value, 19.9);
  assert.equal(goesTo(equals(alias(10), number(19.91))), "1:8");
  // The person types the value in the player, and the condition comes from the file.
  const typed = setVariable(start("1:2"), file, "1:10", 0.1).local;
  assert.equal(executeActions(file, equals(alias(10), number(Math.fround(0.1))), typed).navigations[0].destinationId, "1:7");
  assert.equal(goesTo(equals(expr("ADDITION", number(0.1), number(0.2)), number(0.3))), "1:7");
  // A whole number stays as it is, also when it has more digits than the file can hold.
  assert.equal(inspectState(count(123456789))[0].variables[0].value, 123456789);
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

test("an ID never resolves to a variable that is only named like it", () => {
  const count = variable(10, "count", "FLOAT", 0);
  const impostor = { ...variable(11, "1:10", "FLOAT", 0), collectionId: "1:30" };
  const legacy = { connectionType: "SET_VARIABLE", targetVariableID: guid(10), targetVariableValue: { floatValue: 9 } };
  for (const variables of [[count, impostor], [impostor, count]]) {
    assert.deepEqual(executeActions({ ...doc, variables }, link(legacy)).state.values, { "1:10 1:21": 9 });
  }
  const file = { ...structuredClone(doc), variables: [impostor] };
  const [screen] = file.pages[0].children;
  for (const action of [legacy, set(11, alias(10)), conditional({ condition: expr("EQUALS", alias(10), number(0)), actions: [navigate(6)] })]) {
    screen.children[0].interactions = [link(action)];
    assert.equal(executeActions(file, link(action)), undefined);
    assert.match(prototypeWarnings(screen, file)[0], /variável não foi encontrada/);
  }
});

test("bindings follow the variable ID, and a name only when a single variable has it", () => {
  const text = (id, extra) => node(id, { nodeType: "TEXT", text: { characters: "old" }, boundVariables: { TEXT_DATA: "size" }, ...extra });
  const file = (variables, ...children) => ({ id: "app", variables, variableCollections: [], pages: [node(1, { children: [node(2, { children })] })] });
  const shown = (project) => {
    const before = structuredClone(project);
    const state = { ...start("1:2"), local: changed(project) };
    const labels = shownScreen(project, state).children.map((layer) => layer.text.characters);
    assert.deepEqual(project, before);
    return labels;
  };
  const desktop = { ...variable(10, "size", "STRING", "desktop"), docId: "app" };
  const mobile = { ...variable(11, "size", "STRING", "mobile"), docId: "app", collectionId: "1:30" };
  const layers = [
    text(3, { variableBindings: { TEXT_DATA: "1:10" } }), text(4, { variableBindings: { TEXT_DATA: "1:11" } }), text(5),
    text(6, { variableBindings: { TEXT_DATA: "1:99" } }),
    // Someone changed the binding in the editor, which only knows the name.
    text(7, { boundVariables: { TEXT_DATA: "title" }, variableBindings: { TEXT_DATA: "1:10" } }),
    text(8, { boundVariables: {}, variableBindings: { TEXT_DATA: "1:10" } }),
  ];
  const title = { ...variable(12, "title", "STRING", "title"), docId: "app" };
  for (const variables of [[desktop, mobile, title], [title, mobile, desktop]]) {
    assert.deepEqual(shown(file(variables, ...layers)), ["desktop", "mobile", "old", "old", "title", "old"]);
  }
  const library = { ...mobile, docId: "library" };
  for (const variables of [[library, desktop], [desktop, library]]) assert.deepEqual(shown(file(variables, text(5))), ["desktop"]);
  const other = { ...library, id: "1:12", docId: "other" };
  for (const variables of [[library, other], [other, library]]) assert.deepEqual(shown(file(variables, text(5))), ["old"]);

  // Two fills of a layer may use colors with the same name.
  const color = (id, value) => ({ ...variable(id, "primary", "COLOR", value), docId: "app" });
  const painted = file([color(10, "#FF0000"), color(11, "#0000FF")], node(3, {
    fills: [{ boundVariable: "primary" }, { boundVariable: "primary" }], strokes: [{ boundVariable: "primary" }],
    variableBindings: { "fills/0": "1:11", "fills/1": "1:10" },
  }));
  const [layer] = shownScreen(painted, { ...start("1:2"), local: { values: { "1:10": "#FF0000", "1:11": "#00FF00" }, modes: {} } }).children;
  assert.deepEqual(layer.fills.map((paint) => paint.color), [{ r: 0, g: 1, b: 0, a: 1 }, { r: 1, g: 0, b: 0, a: 1 }]);
  assert.equal(layer.strokes[0].color, undefined);
});

test("an alias follows the ID of each mode even when the target has the same name", () => {
  const target = { ...variable(10, "label", "STRING", "one"), collectionId: "1:30" };
  const twin = { ...variable(12, "label", "STRING", "wrong"), collectionId: "1:40" };
  const source = { ...variable(11, "label", "STRING", "one", { "1:21": "one", "1:22": "own" }), aliasTarget: "label", aliasIds: { "1:21": "1:10" } };
  const file = { ...doc, variables: [target, source, twin] };
  const result = executeActions(file, link(set(10, { value: { textValue: "two" } }), set(12, alias(11)), mode, set(10, alias(11))));
  assert.deepEqual(result.state.values, { "1:10": "own", "1:12": "two" });
});

test("a bound text keeps its style and the segments that still fit", () => {
  const segment = (start, end, fontWeight) => ({ start, end, fontWeight, fontSize: null, fontFamily: null, color: null });
  const styled = { characters: "Total: R$ 10 hoje", fontSize: 16, fontWeight: 400, styledSegments: [segment(0, 5, 700), segment(7, 12, 600), segment(13, 17, 500)] };
  const show = (value, text = styled) => {
    const screen = node(2, { children: [node(3, { nodeType: "TEXT", text, boundVariables: { TEXT_DATA: "label" } })] });
    const file = { pages: [node(1, { children: [screen] })], variables: [variable(10, "label", "STRING", value)] };
    return shownScreen(file, { ...start("1:2"), local: changed(file) }).children[0].text;
  };
  const ranges = (text) => text.styledSegments.map((part) => [part.start, part.end, part.fontWeight]);
  assert.deepEqual(show("Total: R$ 10 hoje"), styled);
  assert.equal(show("Total: R$ 20 hoje").fontWeight, 400);
  // The last segment reached the end of the text, so it still does.
  assert.deepEqual(ranges(show("Total: R$ 20 amanhã")), [[0, 5, 700], [7, 12, 600], [13, 19, 500]]);
  assert.deepEqual(ranges(show("Total: R$ 9")), [[0, 5, 700]]);
  assert.deepEqual(ranges(show("Oi")), []);
  // Figma counts Unicode characters.
  assert.deepEqual(ranges(show("🙂🙂", { ...styled, characters: "ab", styledSegments: [segment(1, 2, 700)] })), [[1, 2, 700]]);
});

test("bindings change corners, spacing, strokes and typography in a copy", () => {
  const autoLayout = { mode: "VERTICAL", spacing: 1, paddingTop: 1, paddingRight: 1, paddingBottom: 1, paddingLeft: 1 };
  const text = { characters: "a", fontSize: 10, fontWeight: 400, lineHeight: 15, lineHeightRatio: 1.5, letterSpacing: 1, letterSpacingRatio: 0.1 };
  const card = (names) => node(3, { cornerRadius: 2, cornerRadii: null, strokeWeight: 1, autoLayout, boundVariables: names });
  const label = (names, extra) => node(4, { nodeType: "TEXT", text, boundVariables: names, ...extra });
  const show = (...children) => {
    const file = { pages: [node(1, { children: [node(2, { children })] })], variables: [variable(10, "n", "FLOAT", 0), variable(11, "s", "STRING", "x"), variable(12, "m", "FLOAT", 5)] };
    const before = structuredClone(file);
    const layers = shownScreen(file, { ...start("1:2"), local: { values: { "1:10": 20, "1:12": 5 }, modes: {} } }).children;
    assert.deepEqual(file, before);
    return layers;
  };
  const spacing = { mode: "VERTICAL", spacing: 20, paddingTop: 20, paddingRight: 20, paddingBottom: 20, paddingLeft: 20 };
  const [layer] = show(card({ RECTANGLE_TOP_LEFT_CORNER_RADIUS: "n", RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS: "n", itemSpacing: "n",
    paddingTop: "n", paddingRight: "n", paddingBottom: "n", paddingLeft: "n", strokeWeight: "n" }));
  assert.deepEqual([layer.cornerRadii, layer.strokeWeight, layer.autoLayout], [[20, 2, 20, 2], 20, spacing]);
  // A corner wins over the uniform radius, in any order of the fields.
  for (const names of [{ cornerRadius: "n", RECTANGLE_TOP_RIGHT_CORNER_RADIUS: "m" }, { RECTANGLE_TOP_RIGHT_CORNER_RADIUS: "m", cornerRadius: "n" }]) {
    assert.deepEqual(show(card(names))[0].cornerRadii, [20, 5, 20, 20]);
  }
  const [sized, spaced, weighted, wrong] = show(label({ FONT_SIZE: "n" }), label({ fontSize: "n", LINE_HEIGHT: "n", LETTER_SPACING: "n" }),
    label({}, { variableBindings: { fontWeight: "1:10" } }), label({ FONT_SIZE: "s", LINE_HEIGHT: "s" }));
  // Proportional measures follow the new size.
  assert.deepEqual(sized.text, { ...text, fontSize: 20, lineHeight: 30, letterSpacing: 2 });
  assert.equal(spaced.text.fontSize, 20);
  assert.equal(spaced.text.lineHeight, 20);
  assert.equal(spaced.text.letterSpacing, 20);
  assert.equal(spaced.text.letterSpacingRatio, undefined);
  assert.equal(weighted.text.fontWeight, 20);
  assert.deepEqual(wrong.text, text);
});

const lookup = (id, value) => expr("VAR_MODE_LOOKUP", alias(id), value);
const variantOf = (id, entries) => expr("RESOLVE_VARIANT", { value: { symbolIdValue: { guid: guid(id) } } },
  { value: { mapValue: { values: Object.entries(entries).map(([key, value]) => ({ key, value })) } } });
const toggle = (id, properties, child) => node(id, {
  nodeType: "SYMBOL", variantProperties: properties, children: [node(child, { name: "Box" })],
});
const toggles = node(30, { isComponentSet: true, componentPropDefs: [{ id: "1:35", name: "Checked", propType: "VARIANT" }], children: [
  toggle(31, { Checked: "False", State: "Default" }, 41), toggle(32, { Checked: "True", State: "Default" }, 42),
  toggle(33, { Checked: "False", State: "Hover" }, 43), toggle(34, { Checked: "True", State: "Hover" }, 44),
] });

test("expressions read a variable in another mode and find a variant by its properties", () => {
  const file = { ...doc, internalSets: [toggles], variables: [
    ...doc.variables.slice(1), variable(10, "count", "FLOAT", 1, { "1:21": 1, "1:22": 2 }), variable(14, "name", "STRING", ""),
    variable(15, "same", "FLOAT", 0, { "1:21": 5, "1:22": { alias: { guid: guid(10) } } }),
  ] };
  const run = (...actions) => executeActions(file, link(...actions))?.state.values;
  const text = (textValue) => ({ value: { textValue } });
  for (const second of [text("1:22"), alias(22)]) {
    assert.deepEqual(run(set(10, lookup(10, second))), { "1:10 1:21": 2 });
    assert.deepEqual(run(set(15, lookup(15, second))), { "1:15 1:21": 2 });
  }
  assert.deepEqual(run(mode, set(10, lookup(10, text("1:21")))), { "1:10 1:22": 1 });
  assert.deepEqual(run(set(14, variantOf(31, { Checked: { value: { boolValue: true } } }))), { "1:14 1:21": "1:32" });
  assert.deepEqual(run(set(14, variantOf(34, { State: text("Default") }))), { "1:14 1:21": "1:32" });

  const [screen] = structuredClone(file.pages[0].children);
  let deep = number(1);
  for (let i = 0; i < 30; i++) deep = expr("NEGATE", deep);
  const many = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`p${i}`, text("x")]));
  for (const [bad, problem] of [
    [set(10, lookup(99, text("1:22"))), /variável não foi encontrada/],
    [set(10, lookup(10, text("1:99"))), /modo não foi encontrado/],
    [set(10, lookup(10, alias(99))), /modo não foi encontrado/],
    [set(10, expr("VAR_MODE_LOOKUP", alias(10))), /modo não foi encontrado/],
    [set(10, expr("VAR_MODE_LOOKUP", number(10), text("1:22"))), /variável não foi encontrada/],
    [set(14, variantOf(99, { Checked: text("True") })), /variante não foi encontrada/],
    [set(14, variantOf(31, { Checked: alias(99) })), /variável não foi encontrada/],
    [set(14, variantOf(31, { Checked: deep })), /verificar toda a sequência/],
    [set(14, variantOf(31, many)), /verificar toda a sequência/],
    [set(14, expr("RESOLVE_VARIANT", number(1))), /variante não foi encontrada/],
    [set(14, variantOf(31, { Nope: text("x") })), /propriedade da variante não foi encontrada/],
    [set(14, expr("RESOLVE_VARIANT", { value: { symbolIdValue: { guid: guid(31) } } },
      { value: { mapValue: { values: [{ guidKey: guid(99), value: text("x") }] } } })), /propriedade da variante não foi encontrada/],
    // Every object has a member with this name, and it is not a property of the variant.
    [set(14, variantOf(31, { toString: { value: { boolValue: true } } })), /propriedade da variante não foi encontrada/],
  ]) {
    assert.equal(run(increment, bad), undefined);
    screen.children[0].interactions = [link(increment, bad)];
    assert.match(prototypeWarnings(screen, file)[0] ?? "", problem);
  }
  // The value decides this one, and the diagnosis does not evaluate it.
  assert.equal(run(increment, set(14, variantOf(31, { Checked: text("Maybe") }))), undefined);
  screen.children[0].interactions = [link(set(10, lookup(10, text("1:22"))), set(14, variantOf(31, { Checked: alias(13) })))];
  assert.deepEqual(prototypeWarnings(screen, file), []);
});

test("an instance that follows a variable does not take the variant of another screen", () => {
  const use = (id, bound, extra) => node(id, { name: "Switch", nodeType: "INSTANCE", instanceRef: { symbolId: "1:31" }, children: [node(id + 100, { name: "Box" })],
    ...(bound && { variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Checked", value: alias(bound) }] } } } }), ...extra });
  const file = { ...doc, internalSets: [toggles], variables: [variable(13, "sound", "BOOLEAN", false), variable(16, "light", "BOOLEAN", false)],
    pages: [node(1, { children: [node(2, { children: [use(50, 13)] }), node(3, { children: [use(51, 16)] }), node(4, { children: [use(52)] }),
      node(5, { activeModes: { "1:20": "1:22" }, children: [use(53, 13)] })] })] };
  const shown = (state) => shownScreen(file, state).children[0].instanceRef.symbolId;
  const open = (state, id) => follow(state, newLink("1:" + id), file);
  const on = (id) => setVariable(start("1:2"), file, "1:" + id, true);
  assert.equal(shown(on(13)), "1:32");
  // Another variable, and the same one in another mode.
  assert.deepEqual([3, 5].map((id) => shown(open(on(13), id))), ["1:31", "1:31"]);
  assert.equal(shown(open(on(16), 3)), "1:32");
  // What the person chose is shared, and stays in an instance that is bound until its variable changes.
  const left = { ...start("1:2"), variants: { "1:50": "1:32" }, chosen: ["1:50"] };
  for (const there of [open(left, 3), open({ ...start("1:4"), variants: { "1:52": "1:32" } }, 3)]) {
    assert.equal(shown(there), "1:32");
    assert.ok(there.chosen.includes("1:51"));
  }
});

test("an instance shows the variant that its variables ask for, with its own changes", () => {
  const swap = (trigger, id) => ({ ...newLink("1:" + id), trigger, action: "SWAP_STATE" });
  const flip = link(set(13, expr("NOT", alias(13))));
  const host = (extra) => node(50, {
    nodeType: "INSTANCE", instanceRef: { symbolId: "1:31" }, interactions: [flip, swap("ON_HOVER", 33)],
    boundVariables: { opacity: "alpha" }, children: [node(41, { name: "Box" })], ...extra,
  });
  const checked = { value: { alias: { guid: guid(13) } } };
  for (const variableBindings of [
    { opacity: "1:16", VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Checked", value: checked }] } } },
    { opacity: "1:16", VARIANT_PROPERTIES: { mapValue: { values: [{ guidKey: guid(35), value: checked }] } } },
    { opacity: "1:16", OVERRIDDEN_SYMBOL_ID: variantOf(31, { Checked: checked }).value },
    // What Figma saves for a variant that is bound there.
    { opacity: "1:16", VARIANT_PROPERTIES: expr("RESOLVE_VARIANT", { value: { mapValue: { values: [
      { key: "Checked", guidKey: guid(35), value: expr("STRINGIFY", checked) }] } } }).value },
  ]) {
    const file = { ...doc, internalSets: [toggles], variables: [...doc.variables, variable(16, "alpha", "FLOAT", 50)],
      pages: [node(1, { children: [node(2, { children: [host({ opacity: 0.5, variableBindings })] }), node(6)] })] };
    const before = structuredClone(file);
    const shown = (state) => shownScreen(file, state).children[0];
    const symbol = (state) => shown(state).instanceRef.symbolId;
    const fire = (state, trigger = "ON_CLICK", id = "1:50") => fireAt(state, file, id, trigger);
    const on = fire(start("1:2"));
    assert.equal(symbol(on), "1:32");
    assert.equal(shown(on).id, "1:50");
    assert.equal(shown(on).opacity, 0.5);
    assert.deepEqual(shown(on).children.map((child) => child.id), ["1:50/1:42"]);
    assert.equal(symbol(fire(on)), "1:31");
    // A hover that leaves the bound property as the variable wants still follows it.
    const hover = fire(start("1:2"), "ON_HOVER");
    assert.equal(symbol(hover), "1:33");
    assert.equal(symbol(fire(hover)), "1:34");
    assert.equal(symbol(releaseHeld(fire(hover), file, "ON_HOVER")), "1:32");
    assert.deepEqual(file, before);
  }
});

test("a variable finds a variant whatever the case of its values, and a boolean only the ones with True and False", () => {
  const values = ["True", "false", "On", "Off"];
  const set = node(30, { isComponentSet: true, children: values.map((Checked, i) => node(31 + i, { nodeType: "SYMBOL", variantProperties: { Checked } })) });
  const shown = (value) => values[Number(variantWith({ id: "x", pages: [], internalSets: [set] }, "1:33", [["Checked", value]])?.slice(2)) - 31];
  assert.deepEqual([true, false, "true", "FALSE", "on", "yes"].map(shown), ["True", "false", "True", "false", "On", undefined]);
  // The case decides between two that are the same without it.
  values.push("on");
  set.children.push(node(35, { nodeType: "SYMBOL", variantProperties: { Checked: "on" } }));
  assert.deepEqual(["on", "On", "ON"].map(shown), ["on", "On", "On"]);
});

test("a variant changed by a variable takes the gestures of the layers it replaced", () => {
  const swap = (trigger, id) => ({ ...newLink("1:" + id), trigger, action: "SWAP_STATE" });
  const inner = { nodeType: "INSTANCE", name: "Icon", instanceRef: { symbolId: "1:31" }, interactions: [swap("ON_HOVER", 33)] };
  const panels = node(60, { isComponentSet: true, children: [
    node(61, { nodeType: "SYMBOL", variantProperties: { Open: "False" }, children: [node(71, inner)] }),
    node(62, { nodeType: "SYMBOL", variantProperties: { Open: "True" }, children: [node(72, { name: "Text" })] }),
  ] });
  const file = { ...doc, internalSets: [toggles, panels], pages: [node(1, { children: [node(2, { children: [
    node(50, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:61" }, variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Open", value: alias(13) }] } } },
      children: [node(71, { ...inner, interactions: [...inner.interactions, link(set(13, expr("NOT", alias(13))), navigate(6)),
        { ...link(set(13, expr("NOT", alias(13)))), trigger: "MOUSE_DOWN" }] })] }),
  ] }), node(6)] })] };
  const hover = fireAt(start("1:2"), file, "1:71", "ON_HOVER");
  assert.deepEqual(Object.keys(hover.variants), ["1:71"]);
  const open = fireAt(hover, file, "1:71", "MOUSE_DOWN");
  assert.deepEqual(shownScreen(file, open).children[0].children.map((child) => child.name), ["Text"]);
  assert.deepEqual([open.variants, open.held, open.fade], [{ "1:50": "1:62" }, [], null]);
  // The player moves the focus away from a layer that is gone.
  assert.equal(open.swaps, hover.swaps + 1);
  assert.equal(releaseHeld(open, file, "ON_HOVER"), open);
  assert.equal(fireAt(hover, file, "1:71", "ON_CLICK").current, "1:6");
});

/** A button whose `State` follows the variable `state`, next to layers that change this variable, another one or nothing. */
function stateful(value = "Default", fields = {}) {
  const text = (textValue) => ({ value: { textValue } });
  const states = ["Default", "Hover", "Pressed"].map((State, i) => node(81 + i, {
    nodeType: "SYMBOL", name: `State=${State}`, variantProperties: { State }, children: [node(91 + i, { name: "Box" })],
  }));
  const swap = (trigger, id) => ({ ...newLink("1:" + id), trigger, action: "SWAP_STATE" });
  const host = (id) => node(id, {
    nodeType: "INSTANCE", instanceRef: { symbolId: "1:81" }, children: [node(id + 100, { name: "Box" })],
    interactions: [swap("ON_HOVER", 82), swap("ON_PRESS", 83), swap("ON_CLICK", 83), swap("AFTER_TIMEOUT", 82)],
    variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "State", value: alias(17) }] } } }, ...fields,
  });
  const file = { ...doc, internalSets: [node(80, { isComponentSet: true, children: states })],
    variables: [...doc.variables, variable(17, "state", "STRING", value)],
    pages: [node(1, { children: [node(2, { children: [host(50),
      ...["Default", "Hover", "Pressed", "Nope"].map((name, i) => node(60 + i, { name, interactions: [link(set(17, text(name)))] })),
      node(64, { interactions: [link(increment)] }), node(65, { interactions: [newLink("1:6")] }),
    ] }), node(6, { children: [host(51), node(66, { interactions: [{ ...newLink(null), action: "BACK" }] }),
      node(67, { interactions: [link(set(17, text("Pressed")))] }), node(68, { interactions: [link(set(17, text("Nope")))] }),
      node(69, { interactions: [{ ...newLink("1:2"), source: { actions: [{ transitionResetInteractiveComponents: true }] } }] })] })] })] };
  const before = structuredClone(file);
  const at = { Default: 60, Hover: 61, Pressed: 62, Nope: 63, unrelated: 64, leave: 65, back: 66, "Pressed elsewhere": 67, "Nope elsewhere": 68, "back with a reset": 69 };
  return {
    fire: (state, trigger, id = 50) => fireAt(state, file, "1:" + id, trigger),
    act: (state, ...names) => names.reduce((next, name) => {
      const after = fireAt(next, file, "1:" + at[name], "ON_CLICK");
      assert.notEqual(after, next, `${name} did something`);
      return after;
    }, state),
    release: (state, trigger) => releaseHeld(state, file, trigger),
    shown: (state) => {
      assert.deepEqual(file, before);
      const id = shownScreen(file, state).children[0].instanceRef.symbolId;
      return states.find((item) => item.id === id).variantProperties.State;
    },
    file,
  };
}

test("a hover or a press on a bound property wins while it lasts, before and after variable actions", () => {
  const { fire, act, release, shown } = stateful();
  for (const [state, rest] of [
    [start("1:2"), "Default"], [act(start("1:2"), "unrelated"), "Default"],
    [act(start("1:2"), "Pressed"), "Pressed"], [act(start("1:2"), "Pressed", "unrelated"), "Pressed"],
    [act(start("1:2"), "Hover", "Default"), "Default"],
  ]) {
    assert.equal(shown(state), rest);
    for (const [trigger, held] of [["ON_HOVER", "Hover"], ["ON_PRESS", "Pressed"]]) {
      if (held === rest) continue;
      const once = fire(state, trigger);
      const again = fire(fire(once, trigger), trigger);
      assert.equal(shown(again), held);
      assert.deepEqual([again.held.length, again.swaps], [1, state.swaps + 1], "repeating the gesture does nothing");
      assert.equal(shown(act(again, "unrelated")), held);
      assert.equal(shown(release(act(again, "unrelated"), trigger)), rest);
      assert.equal(shown(release(again, trigger)), rest);
    }
  }
  // The variable writes under the gesture, which goes back to the new variant.
  const hovering = act(fire(start("1:2"), "ON_HOVER"), "Pressed");
  assert.equal(shown(hovering), "Hover");
  assert.equal(shown(release(hovering, "ON_HOVER")), "Pressed");
  const both = act(fire(fire(start("1:2"), "ON_HOVER"), "ON_PRESS"), "Pressed", "Default", "Pressed");
  assert.equal(shown(release(both, "ON_PRESS")), "Hover");
  assert.equal(shown(release(release(both, "ON_PRESS"), "ON_HOVER")), "Pressed");
  // The hover brings back the value that the variable had, and it is still the hover that chose it.
  const same = act(fire(fire(act(start("1:2"), "Hover"), "ON_CLICK"), "ON_HOVER"), "Default");
  assert.equal(shown(same), "Hover");
  assert.equal(shown(release(same, "ON_HOVER")), "Default");
  // A click over the hover is not undone by leaving the layer, and neither is the variable after it.
  const over = act(fire(fire(start("1:2"), "ON_HOVER"), "ON_CLICK"), "Hover");
  assert.equal(shown(release(over, "ON_HOVER")), "Hover");
});

test("a gesture that chose the bound property keeps winning after its variable had the same value", () => {
  const text = (textValue) => ({ value: { textValue } });
  const choose = (a, b) => ({ variableBindings: { OVERRIDDEN_SYMBOL_ID: expr("TERNARY", expr("EQUALS", alias(17), text("Hover")), a, b) } });
  const forms = [{}, { variableBindings: { OVERRIDDEN_SYMBOL_ID: variantOf(81, { State: alias(17) }) } },
    choose(variantOf(81, { State: text("Hover") }), variantOf(81, { State: text("Default") })), choose(text("1:82"), text("1:81"))];
  for (const form of forms) {
    const { fire, act, release, shown } = stateful("Default", form);
    const hovering = act(fire(start("1:2"), "ON_HOVER"), "Hover", "Default");
    assert.equal(shown(hovering), "Hover");
    assert.equal(shown(act(hovering, "Hover", "Default")), "Hover");
    assert.equal(shown(release(hovering, "ON_HOVER")), "Default");
  }
  const { fire, act, release, shown } = stateful();
  // A press that a timer replaced does not come back when the variable reaches the variant that it showed.
  const replaced = act(fire(fire(start("1:2"), "ON_PRESS"), "AFTER_TIMEOUT"), "Pressed", "Default");
  assert.equal(shown(replaced), "Default");
  assert.equal(shown(release(replaced, "ON_PRESS")), "Default");
  // An unrelated action does not change where a gesture goes back to.
  for (const names of [[], ["unrelated"]]) {
    const clicked = act(fire(fire(start("1:2"), "ON_HOVER"), "ON_CLICK"), ...names);
    assert.equal(shown(release(fire(clicked, "AFTER_TIMEOUT"), "ON_HOVER")), "Default");
  }
});

/** An instance with `Checked` bound to a boolean variable. `Look` is free, and `swap` goes to any variant from any trigger. */
function checkbox(bindings = { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Checked", value: alias(13) }] } } }, saved = "false/Rest") {
  const looks = ["Rest", "Hover", "Press"];
  const all = [false, true].flatMap((checked) => looks.map((look) => `${checked}/${look}`));
  const id = (variant) => 81 + all.indexOf(variant);
  const host = node(50, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:" + id(saved) }, children: [node(150, { name: "Box" })],
    variableBindings: bindings });
  const file = { ...doc, variables: [...doc.variables.filter((item) => item.id !== "1:13"), variable(13, "checked", "BOOLEAN", false)],
    internalSets: [node(80, { isComponentSet: true, children: all.map((variant) => node(id(variant), { nodeType: "SYMBOL",
      variantProperties: { Checked: variant.split("/")[0], Look: variant.split("/")[1] }, children: [node(id(variant) + 10, { name: "Box" })] })) })],
    pages: [node(1, { children: [node(2, { children: [host, node(60, { interactions: [link(set(13, expr("NOT", alias(13))))] }),
      node(61, { interactions: [link(increment)] })] })] })] };
  return {
    all,
    swap: (state, trigger, to) => {
      host.interactions = [{ ...newLink("1:" + id(to)), trigger, action: "SWAP_STATE" }];
      return fireAt(state, file, "1:50", trigger);
    },
    toggle: (state) => fireAt(state, file, "1:60", "ON_CLICK"),
    unrelated: (state) => fireAt(state, file, "1:61", "ON_CLICK"),
    restore: (state) => restoreValues(state, file),
    restoreOne: (state) => setVariable(state, file, "1:13", undefined),
    release: (state, trigger) => releaseHeld(state, file, trigger),
    shown: (state) => all[Number(shownScreen(file, state).children[0].instanceRef.symbolId.slice(2)) - 81],
  };
}

test("a gesture that ends under another one leaves nothing behind", () => {
  const checked = (boolValue) => variantOf(81, { Checked: { value: { boolValue } } });
  for (const bindings of [undefined, { OVERRIDDEN_SYMBOL_ID: expr("TERNARY", alias(13), checked(true), checked(false)) }]) {
    const { swap, toggle, release, shown } = checkbox(bindings);
    const both = swap(swap(start("1:2"), "ON_HOVER", "false/Hover"), "ON_PRESS", "false/Press");
    const pressed = toggle(release(both, "ON_HOVER"));
    assert.equal(shown(pressed), "true/Press");
    assert.equal(shown(release(pressed, "ON_PRESS")), "true/Rest");
  }
  const { swap, toggle, release, shown } = checkbox();
  // The hover follows the variable to the variant that the press chose, and the press still wins when the hover ends.
  const same = toggle(swap(swap(toggle(start("1:2")), "ON_HOVER", "true/Hover"), "ON_PRESS", "false/Hover"));
  assert.equal(shown(release(same, "ON_HOVER")), "false/Hover");
  assert.equal(shown(release(release(same, "ON_HOVER"), "ON_PRESS")), "false/Rest");
  // Only a later gesture can be over another one. This press started, and was replaced, before the second hover.
  let state = swap(swap(swap(start("1:2"), "ON_CLICK", "true/Rest"), "ON_HOVER", "true/Hover"), "ON_PRESS", "true/Rest");
  state = swap(release(swap(state, "AFTER_TIMEOUT", "false/Press"), "ON_HOVER"), "ON_HOVER", "true/Rest");
  assert.equal(shown(release(state, "ON_HOVER")), "false/Press");
  // A press on another property does not undo the property that the hover below it chose.
  const over = toggle(toggle(swap(swap(start("1:2"), "ON_HOVER", "true/Hover"), "ON_PRESS", "true/Press")));
  assert.equal(shown(over), "true/Press");
  assert.equal(shown(release(over, "ON_PRESS")), "true/Hover");
});

test("a replaced gesture stays replaced when another one follows its variable to the same variant", () => {
  const text = (textValue) => ({ value: { textValue } });
  const all = ["AH", "AP", "BR", "BP"];
  const host = node(50, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:83" }, children: [node(150, { name: "Box" })],
    variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Kind", value: alias(17) }] } } } });
  const file = { ...doc, variables: [...doc.variables, variable(17, "kind", "STRING", "B")],
    internalSets: [node(80, { isComponentSet: true, children: all.map(([Kind, Look], i) =>
      node(81 + i, { nodeType: "SYMBOL", variantProperties: { Kind, Look }, children: [node(91 + i, { name: "Box" })] })) })],
    pages: [node(1, { children: [node(2, { children: [host,
      ...["A", "C"].map((kind, i) => node(60 + i, { interactions: [link(set(17, text(kind)))] }))] })] })] };
  const swap = (state, trigger, to) => {
    host.interactions = [{ ...newLink("1:" + (81 + all.indexOf(to))), trigger, action: "SWAP_STATE" }];
    return fireAt(state, file, "1:50", trigger);
  };
  const shown = (state) => all[Number(shownScreen(file, state).children[0].instanceRef.symbolId.slice(2)) - 81];
  let state = fireAt(start("1:2"), file, "1:61", "ON_CLICK");
  for (const [trigger, to] of [["ON_CLICK", "BP"], ["ON_PRESS", "AP"], ["AFTER_TIMEOUT", "BR"], ["ON_HOVER", "BP"]]) {
    state = swap(state, trigger, to);
    assert.equal(shown(state), to);
  }
  state = fireAt(state, file, "1:60", "ON_CLICK");
  assert.equal(shown(state), "AP", "the hover follows the variable");
  state = releaseHeld(state, file, "ON_PRESS");
  assert.equal(shown(state), "AP");
  assert.equal(shown(releaseHeld(state, file, "ON_HOVER")), "BR");
});

test("in any order of gestures, lasting swaps and variable actions, the last one to write wins", () => {
  let seed = 158;
  const random = (count) => (seed = (seed * 48271) % 2147483647) % count;
  const checked = (variant, value) => `${value}/${variant.split("/")[1]}`;
  // The variable starts as false, and the instance can be saved as checked anyway.
  for (const saved of ["false/Rest", "true/Rest"]) for (let round = 0; round < 150; round++) {
    const { all, swap, toggle, unrelated, restore, restoreOne, release, shown } = checkbox(undefined, saved);
    // `replaced` has the gestures that a lasting swap took off the screen before they ended.
    let [state, value, rest, held, replaced] = [start("1:2"), false, saved, [], []];
    // Whether a lasting swap, and not the variable, was the last one to choose the bound property.
    let swapped = false;
    let [changed, others] = [false, false];
    const steps = [];
    for (let step = 0; step < 14; step++) {
      const trigger = ["ON_HOVER", "ON_PRESS", "ON_CLICK", "toggle", "unrelated", "restore", "restoreOne"][random(7)];
      const now = held.at(-1)?.to ?? rest;
      const to = all[random(all.length)];
      if (trigger === "unrelated") {
        state = unrelated(state);
        others = true;
      } else if (trigger.startsWith("restore")) {
        const next = trigger === "restore" ? restore(state) : restoreOne(state);
        const nothing = !changed && !(trigger === "restore" && others);
        assert.equal(next === state, nothing, steps.join(", "));
        if (nothing) continue;
        [state, value, changed] = [next, false, false];
        if (trigger === "restore") others = false;
        if (!swapped) {
          const initial = saved.split("/")[0];
          rest = checked(rest, initial);
          held.forEach((item, i) => { if (!held.slice(0, i + 1).some((other) => other.chose)) item.to = checked(item.to, initial); });
        }
      } else if (trigger === "toggle") {
        state = toggle(state);
        value = !value;
        [swapped, changed] = [false, true];
        rest = checked(rest, value);
        held.forEach((item, i) => { if (!held.slice(0, i + 1).some((other) => other.chose)) item.to = checked(item.to, value); });
        replaced.forEach((item) => { item.to = null; });
      } else if ([...held, ...replaced].some((item) => item.trigger === trigger)) {
        state = release(state, trigger);
        [held, replaced] = [held, replaced].map((items) => items.filter((item) => item.trigger !== trigger));
      } else if (to === now || [...(trigger === "ON_CLICK" ? [] : held), ...replaced].some((item) => item.to === to)) continue;
      else {
        state = swap(state, trigger, to);
        const chose = checked(to, now.split("/")[0]) !== to;
        if (trigger !== "ON_CLICK") held.push({ trigger, to, chose });
        else {
          swapped ||= chose || held.some((item) => item.chose);
          [rest, held, replaced] = [to, [], [...replaced, ...held]];
        }
      }
      steps.push(trigger.startsWith("ON_") ? `${trigger} ${to}` : trigger);
      assert.equal(shown(state), held.at(-1)?.to ?? rest, steps.join(", "));
    }
  }
});

test("a held layer inside another held one follows its own variable, and a variant that leaves takes the ones inside it", () => {
  const swap = (trigger, id) => ({ ...newLink("1:" + id), trigger, action: "SWAP_STATE" });
  const checked = { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Checked", value: alias(13) }] } } };
  const flip = link(set(13, expr("NOT", alias(13))));
  const box = (id) => node(id, { nodeType: "INSTANCE", name: "Check", instanceRef: { symbolId: "1:31" }, variableBindings: checked,
    interactions: [swap("ON_HOVER", 33), flip, swap("MOUSE_UP", 33)], children: [node(41, { name: "Box" })] });
  const cards = node(70, { isComponentSet: true, children: [["Default", 71], ["Hover", 72]].map(([Look, id]) =>
    node(id, { nodeType: "SYMBOL", variantProperties: { Look }, children: [box(id + 2)] })) });
  const card = { nodeType: "INSTANCE", instanceRef: { symbolId: "1:71" }, interactions: [swap("ON_HOVER", 72)] };
  const look = { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Look", value: alias(17) }] } } };
  const setLook = (textValue, boolValue) => link(set(17, { value: { textValue } }), set(13, { value: { boolValue } }));
  const file = { ...doc, internalSets: [toggles, cards], variables: [...doc.variables, variable(17, "look", "STRING", "Default")],
    pages: [node(1, { children: [
      node(2, { children: [node(50, { ...card, children: [box(56)] })] }),
      node(6, { children: [node(52, { ...card, variableBindings: look, children: [box(51)] }), node(53, { interactions: [{ ...newLink("1:7"), action: "OVERLAY" }] }),
        node(57, { interactions: [setLook("Hover", false)] }), node(58, { interactions: [setLook("Default", true)] })] }),
      node(7, { children: [node(54, { interactions: [setLook("Hover", false)] }), node(55, { interactions: [setLook("Default", true)] })] }),
    ] })] };
  const inside = (state) => shownFrame(file, state, state.current).children[0].children[0].instanceRef.symbolId;
  const card1 = fireAt(start("1:2"), file, "1:50", "ON_HOVER");
  const both = fireAt(card1, file, "1:50/1:74", "ON_HOVER");
  assert.deepEqual([inside(card1), inside(both)], ["1:31", "1:33"]);
  const ticked = fireAt(both, file, "1:50/1:74", "ON_CLICK");
  assert.equal(inside(ticked), "1:34", "checked, and still hovered");
  assert.equal(inside(releaseHeld(ticked, file, "ON_HOVER", ["1:50"])), "1:32");

  // The hovered card stays when its variable changes, and the check inside it follows its own.
  const hovered = fireAt(fireAt(start("1:6"), file, "1:52", "ON_HOVER"), file, "1:57", "ON_CLICK");
  const released = fireAt(hovered, file, "1:52/1:74", "MOUSE_UP");
  assert.deepEqual([inside(hovered), inside(released)], ["1:31", "1:33"]);
  assert.equal(inside(fireAt(released, file, "1:58", "ON_CLICK")), "1:34");

  // Under an overlay, the check loses its own variant when the card around it changes.
  const lasting = fireAt(fireAt(start("1:6"), file, "1:51", "MOUSE_UP"), file, "1:53", "ON_CLICK");
  assert.equal(inside(lasting), "1:33");
  const changed = fireAt(lasting, file, "1:54", "ON_CLICK");
  assert.equal(inside(changed), "1:31");
  assert.equal(inside(fireAt(changed, file, "1:55", "ON_CLICK")), "1:32");
});

test("a click or a timer on a bound property stays until its variable changes", () => {
  const { fire, act, shown } = stateful();
  for (const [trigger, to] of [["ON_CLICK", "Pressed"], ["AFTER_TIMEOUT", "Hover"]]) {
    for (const state of [start("1:2"), act(start("1:2"), "unrelated"), act(start("1:2"), "Hover", "Default")]) {
      const changed = fire(state, trigger);
      assert.equal(shown(changed), to);
      assert.equal(shown(act(changed, "unrelated")), to);
      assert.equal(shown(act(changed, "Default")), to, "the variable had this value already");
      assert.equal(shown(act(changed, "Nope")), to, "no variant has this value");
      const other = to === "Hover" ? "Pressed" : "Hover";
      assert.equal(shown(act(changed, other)), other);
      assert.equal(shown(act(changed, other, "Default")), "Default");
      assert.equal(shown(act(changed, other, "Nope")), other, "the last variant stays");
      assert.equal(shown(act(fire(act(changed, other), trigger), "unrelated")), to);
    }
  }
});

test("a timer between two variants of a bound property keeps running after a variable action", () => {
  const { fire, act, shown, file } = stateful();
  for (const [i, set] of file.internalSets[0].children.entries()) {
    set.interactions = [{ ...newLink(i ? "1:81" : "1:82"), trigger: "AFTER_TIMEOUT", action: "SWAP_STATE", inherited: true }];
  }
  const [button] = file.pages[0].children[0].children;
  button.interactions = structuredClone(file.internalSets[0].children[0].interactions);
  let state = act(start("1:2"), "unrelated");
  const seen = [];
  for (let i = 0; i < 4; i++) {
    const [timer] = timersOf(state, file);
    seen.push(timer.key);
    state = fireAt(state, file, timer.layerId, "AFTER_TIMEOUT");
  }
  assert.equal(new Set(seen).size, 2);
  assert.deepEqual(seen.slice(0, 2), seen.slice(2));
  assert.equal(state.swaps, 4);
});

test("a screen opens with the variant of its variable, and one left behind follows the last change", () => {
  const { fire, act, shown } = stateful();
  assert.equal(shown(act(start("1:2"), "Pressed", "leave")), "Pressed");
  assert.equal(shown(act(start("1:2"), "unrelated", "leave")), "Default");
  assert.equal(shown(act(start("1:2"), "Pressed", "leave", "Nope elsewhere")), "Pressed", "the variant that it opened with stays");
  // Resetting the variants of a screen is the same as opening it for the first time.
  assert.equal(shown({ ...act(start("1:2"), "Pressed"), variants: {} }), "Pressed");
  // The click on the first screen lasts until the second one changes the variable.
  const clicked = act(fire(start("1:2"), "AFTER_TIMEOUT"), "leave");
  assert.equal(shown(act(clicked, "back")), "Hover");
  assert.equal(shown(act(clicked, "Pressed elsewhere", "back")), "Pressed");
  // The saved variant can differ from the value of the variable, and only a change of value gives it up.
  const odd = stateful("Pressed");
  assert.equal(odd.shown(odd.act(start("1:2"), "unrelated")), "Default");
  assert.equal(odd.shown(odd.act(start("1:2"), "Hover", "Pressed")), "Pressed");
});

test("restoring brings back the saved variant, and keeps the ones that a gesture or a swap chose", () => {
  // The instance is saved as Default, and its variable starts as Pressed.
  const { fire, act, release, shown, file } = stateful("Pressed");
  const set = (state, value) => setVariable(state, file, "1:17", value);
  const one = (state) => set(state, undefined);
  const all = (state) => restoreValues(state, file);
  const swapped = (state) => inspectVariants(file, state).filter((item) => item.id === "1:50");
  for (const back of [one, all]) {
    for (const values of [["Default"], ["Hover"], ["Default", "Pressed"], ["Hover", "Pressed"], ["Hover", "Nope"]]) {
      const state = back(values.reduce(set, start("1:2")));
      assert.equal(shown(state), "Default", values.join(", "));
      assert.deepEqual([swapped(state), state.variants, state.local], [[], {}, undefined]);
    }
    // A screen that opened after the change has no variant of its own to give up.
    const opened = back(act(set(start("1:2"), "Hover"), "leave"));
    assert.equal(shown(opened), "Default");
    assert.equal(shown(act(opened, "back")), "Default");

    // The hover stays while it lasts, and ends on the saved variant.
    const hovering = back(set(fire(start("1:2"), "ON_HOVER"), "Hover"));
    assert.equal(shown(hovering), "Hover");
    assert.equal(shown(release(hovering, "ON_HOVER")), "Default");
    // Later changes still write below it.
    assert.equal(shown(release(set(hovering, "Hover"), "ON_HOVER")), "Hover");

    // A swap that lasts stays, also when no variant fits the variable after it. A variable after it takes its place.
    const clicked = fire(set(start("1:2"), "Hover"), "ON_CLICK");
    assert.deepEqual([shown(clicked), shown(back(clicked)), shown(back(set(clicked, "Nope")))], ["Pressed", "Pressed", "Pressed"]);
    assert.equal(shown(back(set(clicked, "Default"))), "Default");
    assert.equal(shown(back(set(set(clicked, "Default"), "Pressed"))), "Default");
  }
  // Another variable stays as the person left it.
  const both = setVariable(set(start("1:2"), "Hover"), file, "1:10", 3);
  assert.deepEqual([shown(one(both)), one(both).local], ["Default", { values: { "1:10": 3 }, modes: {} }]);
});

test("restoring reaches an instance inside another one that keeps its variant", () => {
  const checked = (value) => ({ VARIANT_PROPERTIES: { mapValue: { values: [{ key: "Checked", value }] } } });
  const box = (id) => node(id, { nodeType: "INSTANCE", name: "Check", instanceRef: { symbolId: "1:32" }, variableBindings: checked(alias(13)),
    children: [node(42, { name: "Box" })] });
  const cards = node(70, { isComponentSet: true, children: [["False", 71], ["True", 72]].map(([Checked, id]) =>
    node(id, { nodeType: "SYMBOL", variantProperties: { Checked }, children: [box(id + 2)] })) });
  // Both are saved as checked, and the variable starts as false.
  const file = { ...doc, internalSets: [toggles, cards], pages: [node(1, { children: [node(2, { children: [
    node(50, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:72" }, variableBindings: checked(alias(13)), children: [box(74)] })] })] })] };
  const shown = (state) => {
    const [card] = shownScreen(file, state).children;
    return [card.instanceRef.symbolId, card.children[0].instanceRef.symbolId];
  };
  const on = setVariable(start("1:2"), file, "1:13", true);
  assert.deepEqual(shown(on), ["1:72", "1:32"]);
  const off = setVariable(on, file, "1:13", false);
  assert.equal(shown(off)[0], "1:71");
  for (const state of [on, off, setVariable(off, file, "1:13", true)]) {
    assert.deepEqual(shown(restoreValues(state, file)), ["1:72", "1:32"]);
    assert.deepEqual(shown(setVariable(state, file, "1:13", undefined)), ["1:72", "1:32"]);
  }
});

/**
 * On two screens, a card with `Look` bound to a text variable and a check inside it with `Checked` bound to a boolean one.
 * A hover changes `Held` in the card and `State` in the check, which no variable chooses. `saved` has the variants of the document.
 */
function nested(saved = [71, 31]) {
  const swap = (trigger, id) => ({ ...newLink("1:" + id), trigger, action: "SWAP_STATE" });
  const bound = (key, id) => ({ VARIANT_PROPERTIES: { mapValue: { values: [{ key, value: alias(id) }] } } });
  const check = (id) => node(id, { nodeType: "INSTANCE", name: "Check", instanceRef: { symbolId: "1:" + saved[1] }, variableBindings: bound("Checked", 13),
    interactions: [swap("ON_HOVER", 33), swap("MOUSE_UP", 33)], children: [node(saved[1] + 10, { name: "Box" })] });
  const cards = node(70, { isComponentSet: true, children: [["Default", "No"], ["Open", "No"], ["Default", "Yes"], ["Open", "Yes"]].map(([Look, Held], i) =>
    node(71 + i, { nodeType: "SYMBOL", variantProperties: { Look, Held }, children: [check(75 + i)] })) });
  const card = (id) => node(id, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:" + saved[0] }, variableBindings: bound("Look", 17),
    interactions: [swap("ON_HOVER", 73)], children: [check(id + 1)] });
  const file = { ...doc, internalSets: [toggles, cards], variables: [...doc.variables, variable(17, "look", "STRING", "Default", { "1:21": "Default", "1:22": "Open" })],
    pages: [node(1, { children: [node(2, { children: [card(50)] }), node(6, { children: [card(52)] })] })] };
  const layers = (state) => {
    const [outer] = shownScreen(file, state).children;
    return [outer, outer.children[0]];
  };
  return {
    file, layers,
    set: (state, name, value) => setVariable(state, file, name === "look" ? "1:17" : "1:13", value),
    /** 0 is the card, and 1 is the check. */
    fire: (state, at, trigger) => fireAt(state, file, layers(state)[at].id, trigger),
    release: (state, ...keep) => releaseHeld(state, file, "ON_HOVER", keep.map((at) => layers(state)[at].id)),
    shown: (state) => layers(state).map((layer) => Number(layer.instanceRef.symbolId.slice(2))),
  };
}

test("restoring finds the saved variant inside the variant that is around it", () => {
  const { file, set, fire, release, shown } = nested();
  const all = (state) => restoreValues(state, file);
  const one = (state) => set(state, "checked", undefined);
  // The variable opens the card of the second screen, which no gesture and no change has touched.
  const opened = stepTo(set(start("1:2"), "look", "Open"), "1:6", file);
  assert.deepEqual([shown(opened), opened.variants["1:52"]], [[72, 31], undefined]);
  const ticked = set(opened, "checked", true);
  assert.deepEqual(shown(ticked), [72, 32]);
  assert.deepEqual([shown(one(ticked)), shown(all(ticked))], [[72, 31], [71, 31]]);
  assert.deepEqual(inspectVariants(file, one(ticked)).map((item) => item.name), ["N52"]);

  // The card is there only while the hover lasts.
  const hovered = set(fire(start("1:2"), 0, "ON_HOVER"), "checked", true);
  assert.deepEqual(shown(hovered), [73, 32]);
  for (const back of [one, all]) assert.deepEqual([shown(back(hovered)), shown(release(back(hovered)))], [[73, 31], [71, 31]]);

  // Restoring another variable does not change what is under a hover, which the card keeps when no variant fits.
  const over = one(set(fire(opened, 0, "ON_HOVER"), "checked", true));
  assert.deepEqual([shown(over), shown(release(set(over, "look", "Nope")))], [[73, 31], [72, 31]]);

  // Leaving the screen ends the hover, and what was inside it does not wait for the next one.
  const away = stepTo(hovered, "1:6", file);
  for (const next of [one(away), all(away), set(away, "checked", false)]) {
    assert.deepEqual(shown(fire(stepTo(next, "1:2", file), 0, "ON_HOVER")), [73, 31]);
  }
  assert.deepEqual(shown(fire(stepTo(away, "1:2", file), 0, "ON_HOVER")), [73, 32]);

  // The layers also leave when the hover shows the variant of the document, where they have the IDs of the document.
  const other = nested();
  const [card] = other.file.pages[0].children[0].children;
  card.interactions = [{ ...newLink("1:71"), trigger: "ON_HOVER", action: "SWAP_STATE" }];
  const over71 = other.set(other.fire(other.set(start("1:2"), "look", "Open"), 0, "ON_HOVER"), "checked", true);
  assert.deepEqual(other.shown(over71), [71, 32]);
  const returned = stepTo(other.set(stepTo(over71, "1:6", other.file), "checked", undefined), "1:2", other.file);
  assert.deepEqual(other.shown(other.fire(returned, 0, "ON_HOVER")), [71, 31]);

  // A swap that lasts still stays in both.
  for (const state of [opened, fire(start("1:2"), 0, "ON_HOVER")]) {
    const swapped = fire(set(state, "checked", true), 1, "MOUSE_UP");
    assert.equal(shown(swapped)[1], 33);
    assert.equal(shown(one(swapped))[1], 33);
  }
});

test("restoring one variable leaves alone an instance that follows another one", () => {
  // The card is saved as open, and its variable starts as closed.
  const { file, set, shown } = nested([72, 32]);
  const modes = (state, ...ids) => ids.reduce((old, id) => setMode(old, file, "1:20", id), state);
  for (const closed of [set(set(start("1:2"), "look", "Open"), "look", "Default"), modes(start("1:2"), "1:22", "1:21")]) {
    const ticked = set(closed, "checked", true);
    assert.deepEqual([shown(closed), shown(ticked)], [[71, 32], [71, 32]]);
    assert.deepEqual(shown(set(ticked, "checked", undefined)), [71, 32]);
    assert.deepEqual(shown(restoreValues(ticked, file)), [72, 32]);
  }
});

test("after a restore, the screen is the same as if the variable had never changed", () => {
  let seed = 162;
  const random = (count) => (seed = (seed * 48271) % 2147483647) % count;
  for (let round = 0; round < 90; round++) {
    // A swap goes away with the card around it, and goes to the same variant as the hover. It runs without both, to be the same in the two playbacks.
    const swaps = round % 3 === 0;
    // The saved variants are not the ones that the initial values ask for. Without a change, a screen or a card opens with the saved one,
    // so there only the restores that leave the card and the screen in place have a single answer.
    const odd = round % 3 === 1;
    const { file, layers, set, fire, release, shown } = nested(odd ? [72, 32] : undefined);
    // The pointer only enters a layer again after it leaves.
    const hover = (state, at) => (state.held.some((item) => item.layerId === layers(state)[at].id) ? state : fire(state, at, "ON_HOVER"));
    const events = {
      hoverCard: (state) => hover(state, 0), leave: (state) => release(state),
      tick: (state) => set(state, "checked", true), untick: (state) => set(state, "checked", false), "restore checked": (state) => set(state, "checked", undefined),
      ...(swaps ? { swap: (state) => fire(state, 1, "MOUSE_UP") } : {
        hoverCheck: (state) => hover(state, 1), leaveCheck: (state) => release(state, 0),
        open: (state) => set(state, "look", "Open"), close: (state) => set(state, "look", "Default"),
      }),
      ...(!swaps && !odd && { "restore look": (state) => set(state, "look", undefined) }),
      ...(!odd && { go: (state) => stepTo(state, state.current === "1:2" ? "1:6" : "1:2", file) }),
      restore: (state) => restoreValues(state, file),
    };
    const names = Object.keys(events);
    const play = (list) => list.reduce((state, name) => events[name](state), start("1:2"));
    const steps = [];
    for (let step = 0; step < 12; step++) {
      steps.push(names[random(names.length)]);
      const last = (...options) => Math.max(...options.map((name) => steps.lastIndexOf(name)));
      const [checked, look] = [last("restore checked", "restore"), last("restore look", "restore")];
      const never = steps.filter((name, i) => !name.startsWith("restore")
        && !(["tick", "untick"].includes(name) && i < checked) && !(["open", "close"].includes(name) && i < look));
      const [state, expected] = [play(steps), play(never)];
      // The value of a variable can decide what a gesture chooses, and whether it has anything to change.
      const chosen = (playback) => String(playback.held.map((item) => item.chose));
      if (chosen(state) === chosen(expected)) assert.deepEqual(shown(state), shown(expected), steps.join(", "));
      assert.deepEqual(shown(release(state)), shown(release(expected)), steps.join(", ") + ", leave");
    }
  }
});

test("a restore forgets a swap that a screen reset undid", () => {
  const { fire, act, shown, file } = stateful();
  const swapped = fire(act(start("1:2"), "Hover"), "ON_CLICK");
  assert.equal(shown(restoreValues(swapped, file)), "Pressed");
  const again = act(swapped, "leave", "back with a reset");
  assert.equal(shown(again), "Hover");
  assert.equal(shown(restoreValues(act(again, "Nope"), file)), "Default");
});

test("an instance enlarged by the scale tool enlarges the variables and the variants of its layers", () => {
  const symbol = (id, x) => node(id, { nodeType: "SYMBOL", effects: [], variantProperties: { Checked: id === 31 ? "False" : "True" }, children: [
    node(id + 10, { name: "Ícone", nodeType: "VECTOR", effects: [], x, y: 0, width: 10, height: 10, cornerRadius: 4, boundVariables: { cornerRadius: "size" }, vectorPaths: [{ data: "M 0 1.5 L -2 10 Z", windingRule: "nonzero", isStroke: false }] }),
  ] });
  const scaled = (id, scaleFactor, children) => node(id, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:31", scaleFactor }, children });
  const inner = (x, cornerRadius) => node(60, { name: "Ícone", nodeType: "VECTOR", x, y: 0, width: 20, height: 20, cornerRadius, boundVariables: { cornerRadius: "size" } });
  const file = { ...doc, variables: [variable(16, "size", "FLOAT", 4)], internalSets: [node(30, { isComponentSet: true, children: [symbol(31, 10), symbol(32, 20)] })],
    pages: [node(1, { children: [node(2, { children: [scaled(50, 2, [inner(20, 8)]), scaled(51, 3, [scaled(52, 2, [inner(60, 24)])])] })] })] };
  const show = (values, variants) => shownScreen(file, { ...start("1:2"), local: { values, modes: {} }, variants }).children;
  const [one, two] = show({ "1:16 1:21": 7 }, {});
  assert.deepEqual([one.children[0].cornerRadius, two.children[0].children[0].cornerRadius], [14, 42]);
  const [swapped, around] = show({}, { "1:50": "1:32", "1:52": "1:32" });
  const [icon] = swapped.children;
  assert.deepEqual([icon.x, icon.cornerRadius], [40, 8]);
  assert.equal(enlarged(symbol(31, 10), 2).children[0].vectorPaths[0].data, "M 0 3 L -4 20 Z");
  assert.equal(around.children[0].children[0].x, 120);
  assert.deepEqual(displacement(file.pages[0].children[0], "1:50", "1:60", "1:32", file), { x: 20, y: 0 });
});

test("a swapped layer takes the name and the ID of each binding from the same place", () => {
  const paint = (boundVariable) => [{ paintType: "SOLID", visible: true, opacity: 1, boundVariable }];
  const symbol = (id, field) => node(id, { nodeType: "SYMBOL", opacity: 1, boundVariables: { opacity: field.name }, fills: paint(field.name),
    variableBindings: { opacity: field.id, "fills/0": field.id } });
  const own = { name: "count", id: "1:19" };
  const file = { ...doc, id: "file", internalSets: [node(30, { isComponentSet: true, children: [
    symbol(31, { name: "count", id: "1:18" }), symbol(32, { name: "size", id: "1:16" }), symbol(33, { name: "count", id: "1:18" }),
  ] })], variables: [variable(16, "size", "FLOAT", 90), variable(18, "count", "FLOAT", 10), variable(19, "count", "FLOAT", 50)],
  pages: [node(1, { children: [node(2, { children: [{ ...symbol(50, own), nodeType: "INSTANCE", instanceRef: { symbolId: "1:31" } }] })] })] };
  const swapped = (variant) => shownScreen(file, { ...start("1:2"), local: changed(file), variants: { "1:50": variant } }).children[0];
  const shown = swapped("1:33");
  assert.equal(shown.opacity, 0.5);
  assert.deepEqual([shown.boundVariables, shown.variableBindings], [{ opacity: "count" }, { opacity: "1:19", "fills/0": "1:19" }]);
  assert.equal(shown.fills[0].boundVariable, "count");
  // Where the variants have different variables, the instance follows the new one, with or without a variable of its own.
  const follows = () => {
    const { opacity, variableBindings, fills } = swapped("1:32");
    assert.deepEqual([opacity, variableBindings, fills[0].boundVariable], [0.9, { opacity: "1:16", "fills/0": "1:16" }, "size"]);
  };
  follows();
  Object.assign(file.pages[0].children[0].children[0], symbol(50, { name: "count", id: "1:18" }), { nodeType: "INSTANCE" });
  follows();
});

test("a name from the file that every object has does not break a screen", () => {
  const file = { ...doc, internalSets: [toggles], pages: [node(1, { children: [node(2, { children: [
    node(3, { interactions: [link(increment, set(16, number(50)))] }),
    node(50, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:31" }, boundVariables: { opacity: "odd", constructor: "odd" }, opacity: 1,
      variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ key: "toString", value: alias(13) }] } } } }),
  ] })] })], variables: [...doc.variables, { ...variable(16, "odd", "FLOAT", 100), collectionName: "constructor", aliasIds: {} }],
  // The mode and the collection have the names of members of `Object.prototype`.
  variableCollections: [{ id: "1:20", defaultModeId: "1:21", modes: [{ modeId: "1:21", name: "valueOf" }, { modeId: "1:22", name: "x" }] }] };
  const [, shown] = shownScreen(file, fireAt(start("1:2"), file, "1:3", "ON_CLICK")).children;
  assert.deepEqual([shown.instanceRef.symbolId, shown.opacity], ["1:31", 0.5]);
});

test("the inspector shows each variable with its value, its initial value and the mode of its collection", () => {
  const file = { ...doc, id: "file", variables: [
    { ...variable(30, "brand", "COLOR", "#112233"), docId: "library", collectionId: "1:40", collectionName: "Tokens" },
    ...doc.variables.map((item) => ({ ...item, docId: "file", collectionId: "1:20" })), variable(14, "cycle", "FLOAT", { alias: { guid: guid(14) } }),
  ], variableCollections: [{ ...doc.variableCollections[0], name: "Estado" }] };
  const before = structuredClone(file);
  const [own, library] = inspectState(file, undefined);
  assert.deepEqual([own.id, own.name, own.mode, own.modes.length, own.local], ["1:20", "Estado", "1:21", 2, true]);
  assert.deepEqual([library.name, library.mode, library.modes, library.local], ["Tokens", undefined, [], false]);
  assert.deepEqual(own.variables[1], { id: "1:11", name: "color", type: "COLOR", value: "#000000", initial: "#000000", changed: false });
  assert.deepEqual([own.variables[4].name, own.variables[4].value], ["cycle", undefined]);

  // The mode of the screen counts until the playback chooses another one.
  assert.deepEqual(inspectState(file, undefined, { "1:20": "1:22" })[0].variables[2].value, "#00FF00");
  // A layer can name the collection and the mode instead of using their IDs, and so can the values.
  const named = { ...file, variables: [{ ...variable(11, "color", "COLOR", "#000000", { Claro: "#000000", Escuro: "#00FF00" }), collectionName: "Estado" }],
    variableCollections: [{ ...file.variableCollections[0], modes: [{ modeId: "1:21", name: "Claro" }, { modeId: "1:22", name: "Escuro" }] }] };
  const [byName] = inspectState(named, undefined, { Estado: "Escuro" });
  assert.deepEqual([byName.mode, byName.variables[0].value], ["1:22", "#00FF00"]);
  const state = setVariable(setMode(start("1:2"), file, "1:20", "1:22"), file, "1:11", "#FFFFFF");
  const [now] = inspectState(file, state.local);
  assert.equal(now.mode, "1:22");
  assert.deepEqual(now.variables[1], { id: "1:11", name: "color", type: "COLOR", value: "#FFFFFF", initial: "#00FF00", changed: true });
  assert.deepEqual([now.variables[2].value, now.variables[2].initial, now.variables[2].changed], ["#FFFFFF", "#00FF00", false]);
  assert.deepEqual(file, before);
});

test("a value chosen in the player takes the branches of a condition, fits its type and never changes the document", () => {
  const file = { ...doc, variables: [...doc.variables, variable(14, "name", "STRING", "")] };
  const before = structuredClone(file);
  const state = start("1:2");
  const click = (old) => fireAt(old, file, "1:5", "ON_CLICK").current;
  assert.equal(click(setVariable(state, file, "1:10", 1)), "1:7");
  const five = setVariable(state, file, "1:10", 5);
  assert.equal(click(five), "1:8");
  assert.equal(shownScreen(file, five).children[1].text.characters, "5");
  for (const [id, value] of [["1:10", NaN], ["1:10", Infinity], ["1:10", "5"], ["1:11", "red"], ["1:11", "#12345"], ["1:13", "true"],
    ["1:14", 1], ["1:14", "x".repeat(16385)], ["1:99", 1]]) assert.equal(setVariable(state, file, id, value), state, `${id} ${String(value).slice(0, 9)}`);
  for (const [id, value, slot] of [["1:11", "#12345678", "1:11 1:21"], ["1:13", true, "1:13"], ["1:14", "Ana", "1:14 1:21"]]) {
    assert.deepEqual(setVariable(state, file, id, value).local.values, { [slot]: value });
  }
  assert.equal(setMode(state, file, "1:20", "1:99"), state);
  assert.equal(setMode(state, file, "1:99", "1:21"), state);

  // One variable goes back alone, and all of them together leave the playback as it began.
  const both = setMode(setVariable(five, file, "1:13", true), file, "1:20", "1:22");
  assert.deepEqual(setVariable(both, file, "1:10", undefined).local, { values: { "1:13": true }, modes: { "1:20": "1:22" } });
  assert.equal(restoreValues(both, file).local, undefined);
  assert.equal(setVariable(five, file, "1:10", undefined).local, undefined, "nothing is left to restore");
  assert.deepEqual(shownScreen(file, restoreValues(both, file)), shownScreen(file, state));
  assert.equal(restoreValues(state, file), state);
  assert.deepEqual(file, before);
});

test("variables chosen in the player change bound variants, and a missing combination shows in the inspector", () => {
  const { file } = stateful("Default", { instanceRef: { symbolId: "1:81", componentName: "State=Default" } });
  const bound = (state) => inspectVariants(file, state).find((item) => item.id === "1:50");
  assert.equal(bound(start("1:2")), undefined);
  const pressed = setVariable(start("1:2"), file, "1:17", "Pressed");
  assert.deepEqual(bound(pressed), { id: "1:50", name: "N50", variant: "State=Pressed", problem: undefined });
  const missing = setVariable(pressed, file, "1:17", "Nope");
  assert.deepEqual(bound(missing), { id: "1:50", name: "N50", variant: "State=Pressed", problem: "Nenhuma variante tem a combinação pedida." });
  assert.equal(bound(restoreValues(missing, file)), undefined);
  const never = setVariable(start("1:2"), file, "1:17", "Nope");
  assert.deepEqual(bound(never), { id: "1:50", name: "N50", variant: "State=Default", problem: "Nenhuma variante tem a combinação pedida." });
  const orphan = { ...file, variables: file.variables.filter((item) => item.id !== "1:17") };
  assert.equal(inspectVariants(orphan, start("1:2"))[0].problem, "A variável não foi encontrada.");
});

test("the playback records what ran and why a sequence was cancelled", () => {
  const entries = [];
  const recorded = (bad, action = [increment, bad]) => {
    const file = { ...doc, variables: [...doc.variables, variable(14, "loop", "FLOAT", { alias: { guid: guid(14) } })], pages: [node(1, { children: [
      node(2, { children: [node(3, { interactions: [link(...action)] })] }), node(6)] })] };
    entries.length = 0;
    const state = { ...start("1:2"), record: (entry) => entries.push(entry) };
    const next = fireAt(state, file, "1:3", "ON_CLICK");
    return [entries.length, entries[0].layer, entries[0].reason, next === state];
  };
  assert.deepEqual(recorded(null, [increment, navigate(6)]), [1, "N3", undefined, false]);
  assert.equal(entries[0].action, "Várias ações");
  for (const [bad, reason] of [
    [set(10, expr("DIVIDE", number(1), number(0))), "Divisão por zero."],
    [set(99, number(1)), "A variável não foi encontrada."],
    [set(10, alias(99)), "A variável não foi encontrada."],
    [set(10, alias(14)), "O valor da variável “loop” não pôde ser lido."],
    [set(10, { value: { textValue: "x" } }), "O valor não serve para a variável “count”."],
    [set(10, lookup(10, { value: { textValue: "1:99" } })), "O modo não foi encontrado nesta coleção."],
    [set(10, variantOf(99, {})), "Nenhuma variante tem a combinação pedida."],
    [set(10, expr("UNKNOWN", number(1))), "Uma expressão usa uma função ou um tipo de valor sem suporte."],
    [set(10, expr("MULTIPLY", number(1e200), number(1e200))), "O resultado de uma conta é grande demais."],
    [set(10, { value: { textValue: "x".repeat(16385) } }), "Um texto passou do limite de 16.384 caracteres."],
    [set(10, expr("ADDITION", { value: { textValue: "x".repeat(16384) } }, { value: { textValue: "x" } })), "Um texto passou do limite de 16.384 caracteres."],
    [conditional({ condition: number(1), actions: [] }), "A condição não resultou em verdadeiro ou falso."],
    [{ ...mode, targetVariableModeID: guid(999) }, "O modo não foi encontrado nesta coleção."],
    [{ connectionType: "UPDATE_MEDIA_RUNTIME" }, "Uma das ações ainda não é reproduzida aqui."],
    [{ connectionType: "INTERNAL_NODE", navigationType: "NAVIGATE" }, "O destino não foi encontrado."],
    [navigate(999), "A tela de destino não foi encontrada nesta página."],
  ]) assert.deepEqual(recorded(bad), [1, "N3", reason, true]);
  assert.deepEqual(recorded(conditional({ actions: Array(129).fill(increment) })), [1, "N3", "A sequência passou do limite de etapas ou de níveis.", true]);
  let deep = number(1);
  for (let i = 0; i < 30; i++) deep = expr("NEGATE", deep);
  assert.equal(recorded(set(10, deep))[2], "A sequência passou do limite de etapas ou de níveis.");
});

test("a native control finds the variable bound to its value, its variant or its text", () => {
  const file = { ...doc, id: "file", internalSets: [toggles], variables: [
    variable(13, "on", "BOOLEAN", false), variable(14, "name", "STRING", "Ana"), variable(15, "volume", "FLOAT", 30, { "1:21": 30, "1:22": 60 }),
  ] };
  const find = (layer, type, extra = {}, state) => controlVariables(file, state)(node(50, { nodeType: "INSTANCE", ...layer }), { type, modes: {}, ...extra });
  const to = (field, name, ref) => ({ boundVariables: { [field]: name }, variableBindings: { [field]: ref } });
  const checked = (value) => ({ instanceRef: { symbolId: "1:31" }, variableBindings: { VARIANT_PROPERTIES: { mapValue: { values: [{ guidKey: guid(35), value }] } } } });

  assert.deepEqual(find(to("checked", "on", "1:13"), "BOOLEAN"), { id: "1:13", value: false, initial: false, by: "value" });
  assert.deepEqual(find(checked(alias(13)), "BOOLEAN", { property: "Checked" }), { id: "1:13", value: false, initial: false, by: "variant" });
  // Figma saves the same binding as a conversion to text, inside the expression that chooses the variant.
  const { VARIANT_PROPERTIES } = checked(expr("STRINGIFY", alias(13))).variableBindings;
  const figma = { ...checked(), variableBindings: { VARIANT_PROPERTIES: expr("RESOLVE_VARIANT", { value: VARIANT_PROPERTIES }).value } };
  assert.equal(find(figma, "BOOLEAN", { property: "Checked" }).id, "1:13");
  assert.deepEqual(find(to("value", "volume", "1:15"), "FLOAT", { modes: { "1:20": "1:22" } }), { id: "1:15", value: 60, initial: 60, by: "value" });
  const label = node(51, { nodeType: "TEXT", ...to("TEXT_DATA", "name", "1:14") });
  assert.deepEqual(find({}, "STRING", { label }, { values: { "1:14 1:21": "Bia" }, modes: {} }), { id: "1:14", value: "Bia", initial: "Ana", by: "text" });
  assert.equal(find({ ...to("characters", "name", "1:14") }, "STRING").id, "1:14");

  // Another type, an expression that cannot be written back and a missing variable leave the control on its own.
  for (const found of [find(to("value", "name", "1:14"), "FLOAT"), find({}, "FLOAT", { label }), find({}, "STRING"),
    find(checked(expr("NOT", alias(13))), "BOOLEAN", { property: "Checked" }), find(checked(alias(13)), "BOOLEAN", { property: "Disabled" }),
    find(to("value", "gone", "1:99"), "STRING")]) assert.equal(found, undefined);
});

test("a value counts only in the mode where it was set, and is there again when the mode comes back", () => {
  const modes = (modeId) => ({ activeModes: { "1:20": modeId } });
  const text = (id, extra) => node(id, { nodeType: "TEXT", text: { characters: "0" }, boundVariables: { TEXT_DATA: "count" }, ...extra });
  const file = { ...doc, variables: [variable(10, "count", "FLOAT", 0, { "1:21": 0, "1:22": 10 })], pages: [node(1, { children: [node(2, { children: [
    node(3, { interactions: [link(increment)] }), text(4), node(5, { ...modes("1:22"), children: [node(6, { interactions: [link(increment)] }), text(7, { text: { characters: "10" } })] }),
  ] })] })] };
  const before = structuredClone(file);
  const shown = (state) => {
    const [, light, { children: [, dark] }] = shownScreen(file, state).children;
    return [light, dark].map((layer) => layer.text.characters);
  };
  const click = (state, id) => fireAt(state, file, id, "ON_CLICK");
  // Each layer adds one in its own mode.
  const once = click(start("1:2"), "1:3");
  assert.deepEqual(shown(once), ["1", "10"]);
  const both = click(once, "1:6");
  assert.deepEqual(shown(both), ["1", "11"]);

  // A mode that an action or the person chooses counts for every layer.
  const dark = setMode(once, file, "1:20", "1:22");
  assert.deepEqual(shown(dark), ["10", "10"]);
  const added = click(click(dark, "1:3"), "1:3");
  assert.deepEqual([shown(added), shown(setMode(added, file, "1:20", "1:21"))], [["12", "12"], ["1", "1"]]);
  const read = executeActions(file, link(set(10, lookup(10, alias(21)))), added.local);
  assert.equal(read.state.values["1:10 1:22"], 1, "an expression reads what another mode has now");

  // The player changes and restores the variable in the mode of the layer, by its ID or its name.
  const values = (state, modes) => { const [{ variables: [{ value, initial, changed }] }] = inspectState(file, state.local, modes); return [value, initial, changed]; };
  const typed = setVariable(once, file, "1:10", 5, { "1:20": "1:22" });
  assert.deepEqual([values(typed), values(typed, { "1:20": "1:22" })], [[1, 0, true], [5, 10, true]]);
  assert.deepEqual(setVariable(typed, file, "1:10", undefined, { "1:20": "1:22" }).local, once.local);
  const input = (state, modes) => controlVariables(file, state.local)(node(50, { nodeType: "INSTANCE", boundVariables: { value: "count" } }), { type: "FLOAT", modes });
  assert.deepEqual([input(typed, {}).value, input(typed, { "1:20": "1:22" }).value, input(typed, { "1:20": "1:22" }).initial], [1, 5, 10]);
  assert.deepEqual(file, before);
});

test("what a property of the component gives to a layer follows its variable, also in another variant", () => {
  // In the component, neither of these layers has a variable: each instance gives its own.
  const layers = (id, words, label = {}, icon = {}) => [
    node(id + 1, { name: "Label", nodeType: "TEXT", text: { characters: words }, ...label }), node(id + 2, { name: "Icon", ...icon }),
  ];
  const symbol = (id) => node(id, { nodeType: "SYMBOL", children: layers(id, "Text") });
  const to = (field, name, ref) => ({ boundVariables: { [field]: name }, variableBindings: { [field]: ref } });
  const file = {
    internalSets: [node(69, { isComponentSet: true, children: [symbol(70), symbol(80)] })],
    variables: [variable(13, "on", "BOOLEAN", true), variable(14, "name", "STRING", "Ana")],
    pages: [node(1, { children: [node(2, { children: [node(50, { nodeType: "INSTANCE", instanceRef: { symbolId: "1:70" },
      children: layers(50, "Ana", to("TEXT_DATA", "name", "1:14"), to("VISIBLE", "on", "1:13")) })] })] })],
  };
  const typed = setVariable(setVariable(start("1:2"), file, "1:14", "Bia"), file, "1:13", false);
  for (const variants of [{}, { "1:50": "1:80" }]) {
    const [input] = shownScreen(file, { ...typed, variants }).children;
    const [label, icon] = input.children;
    assert.deepEqual([label.text.characters, icon.visible], ["Bia", false]);
    assert.deepEqual(controlVariables(file, typed.local)(input, { type: "STRING", label, modes: {} }), { id: "1:14", value: "Bia", initial: "Ana", by: "text" });
  }
});
