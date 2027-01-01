import assert from "node:assert/strict";
import test from "node:test";
import { isEditable, linkWarning, newLink } from "../src/lib/prototype.ts";
import { executeActions } from "../src/lib/prototypeState.ts";
import { MAX_ACTIONS, MAX_COMPARISONS, MAX_DEPTH, actionsOf, branchesOf, describe, move, readAssignment, readCondition, withActions, withAssignment, withBranch, withCondition, withMode, withNavigation, withOtherwise } from "../src/lib/prototypeActions.ts";

const guid = (localID) => ({ sessionID: 1, localID });
const node = (id, extra) => ({ id: "1:" + id, name: "N" + id, nodeType: "FRAME", visible: true, children: [], fills: [], strokes: [], ...extra });
const variable = (id, name, valueType, value) => ({ id: "1:" + id, docId: "app", name, valueType, value, modeValues: {}, collectionId: "1:20" });
const doc = {
  id: "app", pages: [node(1, { children: [node(2, { children: [node(3)] }), node(4)] })],
  variables: [variable(10, "count", "FLOAT", 0), variable(11, "limit", "FLOAT", 3), variable(12, "name", "STRING", "Ana"),
    variable(13, "open", "BOOLEAN", false), variable(14, "accent", "COLOR", "#000000")],
  variableCollections: [{ id: "1:20", defaultModeId: "1:21", modes: [{ modeId: "1:21" }, { modeId: "1:22" }] }],
};
const [count, limit, name, open, accent] = doc.variables;
const base = { connectionType: "SET_VARIABLE", unknown: [1] };
const run = (...actions) => executeActions(doc, { ...newLink(null), ...withActions(newLink(null), actions) });
const compare = (variable, comparator, operand) => ({ variable, comparator, operand });

test("the assignments of the form read back the same and run", () => {
  for (const [target, operation, operand, expected] of [
    [count, "SET", { value: 2.5 }, 2.5], [count, "ADDITION", { value: 2 }, 2], [count, "SUBTRACTION", { variable: "1:11" }, -3],
    [name, "SET", { value: "" }, ""], [name, "ADDITION", { value: " Maria" }, "Ana Maria"], [open, "SET", { value: true }, true],
    [accent, "SET", { value: { r: 1, g: 0, b: 0, a: 0.5 } }, "#ff000080"], [count, "SET", { variable: "1:11" }, 3],
  ]) {
    const action = withAssignment(base, { variable: target, operation, operand });
    assert.deepEqual(readAssignment(doc, action), { variable: target, operation, operand });
    assert.deepEqual(action.unknown, [1]);
    assert.equal(run(action).state.values[target.id + " 1:21"], expected);
  }
  // Older files name the variable and the value in other fields, and their schema may not have the new ones.
  const older = { connectionType: "SET_VARIABLE", targetVariableID: guid(10), targetVariableValue: { floatValue: 1 } };
  assert.deepEqual(readAssignment(doc, older), { variable: count, operation: "SET", operand: { value: 1 } });
  assert.deepEqual(withAssignment(older, { variable: limit, operation: "SET", operand: { value: 4 } }),
    { connectionType: "SET_VARIABLE", targetVariableID: guid(11), targetVariableValue: { floatValue: 4 } });
});

test("the conditions of the form read back the same, run and stay inside the limits of playback", () => {
  const rows = [compare(count, "EQUALS", { value: 0 }), compare(limit, "GREATER_THAN", { variable: "1:10" }), compare(name, "NOT_EQUAL", { value: "" })];
  const set = (value) => withAssignment(base, { variable: count, operation: "SET", operand: { value } });
  const branch = (condition) => ({ connectionType: "CONDITIONAL", conditionalActions: [{ condition, actions: [set(1)] }, { actions: [set(2)] }] });
  for (const joiner of ["AND", "OR"]) {
    const data = withCondition({ joiner, comparisons: rows });
    assert.deepEqual(readCondition(doc, data), { joiner, comparisons: rows });
    assert.equal(run(branch(data)).state.values["1:10 1:21"], 1);
  }
  const off = compare(open, "EQUALS", { value: true });
  assert.equal(run(branch(withCondition({ joiner: "AND", comparisons: [rows[0], off] }))).state.values["1:10 1:21"], 2);
  assert.equal(run(branch(withCondition({ joiner: "OR", comparisons: [off, rows[0]] }))).state.values["1:10 1:21"], 1);
  // Figma may save a boolean variable alone as the condition.
  assert.deepEqual(readCondition(doc, { value: { alias: { guid: guid(13) } } }), { joiner: "AND", comparisons: [off] });

  const longest = branch(withCondition({ joiner: "AND", comparisons: Array(MAX_COMPARISONS).fill(rows[0]) }));
  assert.equal(run(longest).state.values["1:10 1:21"], 1);
  assert.equal(run(branch(withCondition({ joiner: "AND", comparisons: Array(MAX_COMPARISONS + 1).fill(rows[0]) }))), undefined);
  const deep = (levels) => Array(levels).fill().reduce((inner) => ({ connectionType: "CONDITIONAL", conditionalActions: [{ actions: [inner] }] }), set(5));
  assert.equal(run(deep(MAX_DEPTH)).state.values["1:10 1:21"], 5);
  assert.equal(run(deep(MAX_DEPTH + 1)), undefined);
  assert.equal(run(...Array(MAX_ACTIONS).fill(set(6))).state.values["1:10 1:21"], 6);
  assert.equal(run(...Array(MAX_ACTIONS + 1).fill(set(6))), undefined);
  const screen = doc.pages[0].children[0];
  const warned = (...actions) => linkWarning(screen, screen.children[0], { ...newLink(null), ...withActions(newLink(null), actions) }, doc);
  assert.deepEqual([warned(longest), warned(deep(MAX_DEPTH)), warned(...Array(MAX_ACTIONS).fill(set(6)))], ["", "", ""]);
  // Every list is inside its own limit, but playback counts 512 steps in the whole link.
  const add = withAssignment(base, { variable: count, operation: "ADDITION", operand: { value: 1 } });
  const always = (actions) => ({ connectionType: "CONDITIONAL", conditionalActions: [{ actions }] });
  assert.equal(run(...Array(MAX_ACTIONS).fill(add)).state.values["1:10 1:21"], 128);
  assert.equal(warned(...Array(MAX_ACTIONS).fill(add)), "");
  assert.equal(run(...Array(MAX_ACTIONS - 1).fill(add), always([add, add])), undefined);
  assert.equal(warned(...Array(MAX_ACTIONS - 1).fill(add), always([add, add])),
    "A sequência pode passar de 512 passos, o limite da reprodução. Quando passa, nenhuma ação dela funciona.");
  // The branches are not added up, because only one runs.
  const either = { connectionType: "CONDITIONAL", conditionalActions: Array(4).fill({ condition: { value: { alias: { guid: guid(13) } } }, actions: Array(64).fill(add) }) };
  assert.ok(run(either));
  assert.equal(warned(either), "Não foi possível verificar toda a sequência.");
});

test("what the form cannot show has a summary and stays the same while the others change", () => {
  const alias = (id) => ({ value: { alias: { guid: guid(id) } } });
  const call = (expressionFunction, ...expressionArguments) => ({ value: { expressionValue: { expressionFunction, expressionArguments } } });
  const mixed = call("OR", call("AND", alias(13), call("LESS_THAN", call("MULTIPLY", alias(10), { value: { floatValue: 2 } }), alias(11))), call("NOT", alias(13)));
  const hidden = { ...base, targetVariable: { id: { guid: guid(10) } }, targetVariableData: call("TERNARY", alias(13), alias(99), { value: { floatValue: 1.5 } }) };
  assert.equal(readCondition(doc, mixed), null);
  assert.equal(readAssignment(doc, hidden), null);
  assert.equal(describe(doc, mixed), "(open e ((count × 2) < limit)) ou não(open)");
  assert.equal(describe(doc, hidden.targetVariableData), "se(open; variável não encontrada; 1,5)");
  assert.equal(describe(doc, { value: { textValue: "Olá" } }), "“Olá”");
  assert.equal(describe(doc, call("RESOLVE_VARIANT", alias(10))), "expressão do Figma");
  assert.equal(describe(doc, Array(60).fill().reduce((inner) => call("NOT", inner), alias(13))).includes("…"), true);
  for (const strange of [null, 3, "x", [], {}, { value: { expressionValue: { expressionFunction: "EQUALS", expressionArguments: 3 } } }, call("EQUALS", alias(10))]) {
    assert.equal(readCondition(doc, strange), null);
    assert.equal(typeof describe(doc, strange), "string");
  }
  // A comparison that playback would always refuse is not one of the form.
  assert.equal(readCondition(doc, call("LESS_THAN", alias(12), { value: { textValue: "a" } })), null);
  assert.equal(readCondition(doc, call("EQUALS", alias(10), alias(12))), null);
  assert.equal(readCondition(doc, call("EQUALS", alias(14), alias(14))), null);

  const conditional = { connectionType: "CONDITIONAL", custom: 1, conditionalActions: [{ condition: mixed, actions: [hidden], other: 2 }] };
  const link = { ...newLink(null), ...withActions(newLink(null), [hidden, conditional]), id: "1:50" };
  const added = withOtherwise(conditional, [withMode({ connectionType: "SET_VARIABLE_MODE", targetVariableSetKey: "k" }, "1:20", "1:22")]);
  const next = withActions(link, move([...actionsOf(link).slice(0, 1), added], 1, -1));
  assert.deepEqual(next.source.actions, [{ ...conditional, conditionalActions: [conditional.conditionalActions[0],
    { actions: [{ connectionType: "SET_VARIABLE_MODE", targetVariableSetID: { guid: guid(20) }, targetVariableModeID: guid(22) }] }] }, hidden]);
  assert.equal(next.source.event.interactionType, "ON_CLICK");
  // Without actions, the last branch goes away unless the file brought something else in it.
  assert.deepEqual(withOtherwise(added, []), conditional);
  assert.deepEqual(withOtherwise({ connectionType: "CONDITIONAL" }, [hidden]), { connectionType: "CONDITIONAL", conditionalActions: [{ actions: [hidden] }] });
  // Older files keep the conditions beside the branches.
  const beside = { connectionType: "CONDITIONAL", conditions: [mixed], conditionalActions: [{ actions: [hidden] }] };
  assert.deepEqual(branchesOf(beside), [{ condition: mixed, actions: [hidden] }]);
  assert.deepEqual(withBranch(beside, 0, { condition: alias(13) }), { ...beside, conditions: [alias(13)] });
  assert.deepEqual(withBranch(conditional, 0, { condition: alias(13) }).conditionalActions, [{ condition: alias(13), actions: [hidden], other: 2 }]);
});

test("a link moves between a single action and a list without losing fields", () => {
  const source = { id: guid(50), event: { interactionType: "ON_CLICK", kept: true }, actions: [{ connectionType: "INTERNAL_NODE", navigationType: "NAVIGATE",
    transitionNodeID: guid(4), transitionType: "DISSOLVE", transitionDuration: 0.30000001192092896, easingType: "LINEAR", unknown: 1 }] };
  const link = { ...newLink("1:4"), id: "1:50", transition: "DISSOLVE", easing: "LINEAR", source };
  const [first] = actionsOf(link);
  assert.equal(first, source.actions[0]);
  const list = { ...link, ...withActions(link, [first, { connectionType: "BACK" }]) };
  assert.deepEqual([list.action, isEditable(list), isEditable({ ...list, trigger: "ON_HOVER" }), isEditable({ ...list, trigger: "ON_KEY_DOWN" })],
    ["MULTIPLE", true, false, false]);
  const { source: saved, ...single } = { ...list, ...withActions(list, [first]) };
  assert.deepEqual([single, saved], [(({ source: _, ...rest }) => rest)(link), source]);
  // A new link has no Kiwi action yet.
  assert.deepEqual(actionsOf(newLink("1:4")), [{ connectionType: "INTERNAL_NODE", navigationType: "NAVIGATE", transitionNodeID: guid(4),
    transitionType: "INSTANT_TRANSITION", transitionDuration: 0.3, easingType: "OUT_CUBIC" }]);

  // Figma saves "no destination" as an ID with every bit set, and nobody edited this action.
  const nowhere = { ...first, transitionNodeID: { sessionID: 4294967295, localID: 4294967295 } };
  assert.equal(actionsOf({ ...link, destinationId: null, source: { ...source, actions: [nowhere] } })[0], nowhere);

  assert.deepEqual(withNavigation(first, { durationMs: 450 }), { ...first, transitionDuration: 0.45 });
  // Until Rust answers, a change in the fields of the link is not in its action yet.
  assert.deepEqual(actionsOf({ ...link, durationMs: 450 }), [{ ...first, transitionDuration: 0.45 }]);
  assert.deepEqual(actionsOf({ ...link, action: "OVERLAY", destinationId: "1:3", easing: "HOLD" }),
    [{ ...first, navigationType: "OVERLAY", transitionNodeID: guid(3), easingType: "HOLD" }]);
  assert.deepEqual(withNavigation({ ...first, easingFunction: [1], transitionShouldSmartAnimate: true }, { easing: "HOLD", transition: "MOVE_FROM_LEFT" }),
    { ...first, easingType: "HOLD", transitionType: "MOVE_FROM_LEFT" });
  const { transitionNodeID: _, navigationType: __, ...rest } = first;
  assert.deepEqual(withNavigation(first, { action: "BACK", destinationId: null }), { ...rest, connectionType: "BACK" });
  assert.deepEqual(withNavigation(first, { destinationId: "1:3" }), { ...first, transitionNodeID: guid(3) });
  assert.deepEqual(withNavigation({ ...hiddenFields, connectionType: "SET_VARIABLE" }, { action: "OVERLAY", destinationId: "1:4" }),
    { connectionType: "INTERNAL_NODE", navigationType: "OVERLAY", transitionNodeID: guid(4) });
});
const hiddenFields = { targetVariable: { id: { guid: guid(10) } }, targetVariableData: { value: { floatValue: 1 } } };
