/**
 * Edits the Kiwi actions of a link in `source`, where the player and Rust read them. The forms only read what they
 * can write back. Everything else has a summary, and its data stays as it came.
 */
import { colorOf, finite, hasStateActions, id, list, navigationOf, object, targetVariable, type Kiwi } from "./prototypeState.ts";
import type { ParsedFigDocument, PrototypeLink, RawFigmaVariable, RgbaColor, VariableCollection } from "../types";

type Doc = Pick<ParsedFigDocument, "variables">;
type Variables = Pick<ParsedFigDocument, "id" | "variables" | "variableCollections">;

/** The same limits of `executeActions` and of `check_actions` in Rust. */
export const MAX_ACTIONS = 128;
export const MAX_DEPTH = 16;
/** Each comparison is one more level of the expression, and playback reads up to 24. */
export const MAX_COMPARISONS = 24;

export const SET_VARIABLE = "SET_VARIABLE";
export const SET_MODE = "SET_VARIABLE_MODE";
export const CONDITIONAL = "CONDITIONAL";

export type Literal = string | number | boolean | RgbaColor;
export type Operand = { value: Literal } | { variable: string };
export interface Assignment {
  variable: RawFigmaVariable;
  operation: "SET" | "ADDITION" | "SUBTRACTION";
  operand: Operand;
}
export interface Comparison {
  variable: RawFigmaVariable;
  comparator: string;
  operand: Operand;
}
export interface Condition {
  joiner: "AND" | "OR";
  comparisons: Comparison[];
}

const guidOf = (text: string) => {
  const [sessionID, localID] = text.split(":").map(Number);
  return { sessionID, localID };
};

/** The document comes after its libraries, so it wins when both have the same ID. */
export function variableOf(doc: Doc, ref: string | undefined): RawFigmaVariable | undefined {
  return ref ? doc.variables?.filter((variable) => variable.id === ref).at(-1) : undefined;
}

/** Variables that a link can name by ID. The ID of a variable that only a library file has would mean nothing in this one. */
export function localVariables(doc: Variables): RawFigmaVariable[] {
  return (doc.variables ?? []).filter((item) => item.docId === doc.id && /^\d+:\d+$/.test(item.id) && item.valueType in FIELDS);
}

/** Collections with variables of this document, and with modes that a link can name. */
export function localCollections(doc: Variables): VariableCollection[] {
  const own = new Set((doc.variables ?? []).filter((item) => item.docId === doc.id).map((item) => item.collectionId));
  const last = new Map((doc.variableCollections ?? []).map((item) => [item.id, item]));
  return [...last.values()].filter((item) => own.has(item.id) && item.modes.length
    && [item.id, ...item.modes.map((mode) => mode.modeId)].every((text) => /^\d+:\d+$/.test(text)));
}

/** One action with the fields of a link, which the panel and the player use. */
export function viewOf(link: PrototypeLink, action: Kiwi): PrototypeLink {
  const destinationId = id(action.transitionNodeID) ?? null;
  // Figma can leave the connection out when there is a destination.
  const complete = action.connectionType == null && destinationId ? { ...action, connectionType: "INTERNAL_NODE" } : action;
  return { ...navigationOf(link, complete), destinationId, source: { ...object(link.source), actions: [action] } };
}

export function actionsOf(link: PrototypeLink): Kiwi[] {
  const actions = list(object(link.source).actions).map(object);
  if (!actions.length) return [withNavigation({}, link)];
  if (actions.length > 1 || hasStateActions(link)) return actions;
  // Rust brings a change in these fields to the action, but the person can go on before it answers. A kind that only
  // the file knows has no name here, and stays.
  const saved = viewOf(link, actions[0]);
  const changed = (["action", "destinationId", "transition", "durationMs", "easing"] as const)
    .filter((key) => link[key] !== saved[key] && saved[key] !== "");
  return [withNavigation(actions[0], Object.fromEntries(changed.map((key) => [key, link[key]])))];
}

/** The link with another list. One action alone fills the other fields too, as Rust does when it reads the file. */
export function withActions(link: PrototypeLink, actions: Kiwi[]): Partial<PrototypeLink> {
  const source = { event: { interactionType: link.trigger }, ...object(link.source), actions };
  return actions.length > 1 ? { action: "MULTIPLE", source }
    : { ...viewOf(link, actions[0]), source };
}

/** An action that opens, closes or scrolls, with the fields that the person changed. */
export function withNavigation(action: Kiwi, change: Partial<PrototypeLink>): Kiwi {
  const saved = change.source ? object(list(object(change.source).actions)[0]) : action;
  const { transitionNodeID, navigationType, connectionType, ...rest } = saved;
  let next: Kiwi = saved;
  if (change.action !== undefined || change.destinationId !== undefined) {
    const kind = change.action ?? (connectionType === "INTERNAL_NODE" ? navigationType ?? "NAVIGATE" : connectionType);
    const kept = [SET_VARIABLE, SET_MODE, CONDITIONAL].includes(String(connectionType)) ? {} : rest;
    next = kind === "BACK" || kind === "CLOSE" ? { ...kept, connectionType: kind } : {
      ...kept, connectionType: "INTERNAL_NODE", navigationType: kind,
      ...(change.destinationId && { transitionNodeID: guidOf(change.destinationId) }),
    };
  }
  if (change.transition !== undefined) {
    // This flag would override the transition that the person has just chosen.
    const { transitionShouldSmartAnimate: _, ...others } = next;
    next = { ...others, transitionType: change.transition };
  }
  if (change.durationMs !== undefined) next = { ...next, transitionDuration: change.durationMs / 1000 };
  if (change.easing !== undefined) {
    const { easingFunction: _, ...others } = next;
    next = { ...others, easingType: change.easing };
  }
  return next;
}

export function move<T>(items: T[], index: number, by: number): T[] {
  const next = items.filter((_, i) => i !== index);
  next.splice(index + by, 0, items[index]);
  return next;
}

const FIELDS: Record<string, string> = { FLOAT: "floatValue", STRING: "textValue", BOOLEAN: "boolValue", COLOR: "colorValue" };

function dataOf(type: string, operand: Operand): Kiwi {
  if ("variable" in operand) return { value: { alias: { guid: guidOf(operand.variable) } }, dataType: "ALIAS", resolvedDataType: type };
  return { value: { [FIELDS[type]]: operand.value }, dataType: type, resolvedDataType: type };
}

function expression(type: string, expressionFunction: string, ...expressionArguments: Kiwi[]): Kiwi {
  return { value: { expressionValue: { expressionFunction, expressionArguments } }, dataType: "EXPRESSION", resolvedDataType: type };
}

const valueOf = (raw: unknown) => object(object(raw).value ?? raw);

/** A fixed value or another variable of the same type. */
function readOperand(doc: Doc, raw: unknown, type: string): Operand | null {
  const { alias, floatValue, textValue, boolValue, colorValue } = valueOf(raw);
  if (alias) {
    const variable = variableOf(doc, id(alias));
    return variable?.valueType === type ? { variable: variable.id } : null;
  }
  if (type === "FLOAT" && finite(floatValue)) return { value: floatValue };
  if (type === "STRING" && typeof textValue === "string") return { value: textValue };
  if (type === "BOOLEAN" && typeof boolValue === "boolean") return { value: boolValue };
  const { r, g, b, a = 1 } = object(colorValue);
  return type === "COLOR" && [r, g, b, a].every(finite) ? { value: { r, g, b, a } as RgbaColor } : null;
}

/** The two sides of a function whose first side is a variable. */
function readPair(doc: Doc, raw: unknown) {
  const { expressionFunction: name, expressionArguments } = object(valueOf(raw).expressionValue);
  const args = list(expressionArguments);
  const variable = variableOf(doc, id(valueOf(args[0]).alias));
  const operand = args.length === 2 && variable && readOperand(doc, args[1], variable.valueType);
  return operand ? { name: String(name), variable, operand } : null;
}

/** What a variable starts with in the form. */
export function startingValue({ valueType, value }: RawFigmaVariable): Literal {
  if (valueType === "COLOR") return colorOf(value) ?? { r: 0, g: 0, b: 0, a: 1 };
  if (valueType === "FLOAT") return finite(value) ? value : 0;
  if (valueType === "BOOLEAN") return value === true;
  return typeof value === "string" ? value : "";
}

/** `null` when the form has no place for this value. */
export function readAssignment(doc: Doc, action: Kiwi): Assignment | null {
  const variable = variableOf(doc, targetVariable(action));
  if (!variable) return null;
  const data = action.targetVariableData ?? action.targetVariableValue;
  const operand = readOperand(doc, data, variable.valueType);
  if (operand) return { variable, operation: "SET", operand };
  const pair = readPair(doc, data);
  if (pair?.variable !== variable || !operationsOf(variable).includes(pair.name as Assignment["operation"])) return null;
  return { variable, operation: pair.name as Assignment["operation"], operand: pair.operand };
}

/** Two texts can be joined, and the other types can only be replaced. */
export function operationsOf({ valueType }: RawFigmaVariable): Assignment["operation"][] {
  return valueType === "FLOAT" ? ["SET", "ADDITION", "SUBTRACTION"] : valueType === "STRING" ? ["SET", "ADDITION"] : ["SET"];
}

export function withAssignment(action: Kiwi, { variable, operation, operand }: Assignment): Kiwi {
  const type = variable.valueType;
  const right = dataOf(type, operand);
  const data = operation === "SET" ? right : expression(type, operation, dataOf(type, { variable: variable.id }), right);
  // The schema of an older file may have no place for the newer fields.
  return action.targetVariableValue && !action.targetVariableData
    ? { ...action, targetVariableID: guidOf(variable.id), targetVariableValue: data.value }
    : { ...action, connectionType: SET_VARIABLE, targetVariable: { id: { guid: guidOf(variable.id) } }, targetVariableData: data };
}

export function comparatorsOf({ valueType }: RawFigmaVariable): string[] {
  const same = ["EQUALS", "NOT_EQUAL"];
  if (valueType === "FLOAT") return [...same, "LESS_THAN", "LESS_THAN_OR_EQUAL", "GREATER_THAN", "GREATER_THAN_OR_EQUAL"];
  // Playback does not compare colors, and neither does Figma.
  return valueType === "STRING" || valueType === "BOOLEAN" ? same : [];
}

/** `null` when the form has no place for this condition. */
export function readCondition(doc: Doc, raw: unknown): Condition | null {
  let joiner: Condition["joiner"] | undefined;
  function visit(data: unknown, depth: number): Comparison[] | null {
    const { alias, expressionValue } = valueOf(data);
    const variable = variableOf(doc, id(alias));
    if (variable) return variable.valueType === "BOOLEAN" ? [{ variable, comparator: "EQUALS", operand: { value: true } }] : null;
    const { expressionFunction: name, expressionArguments } = object(expressionValue);
    if (name === "AND" || name === "OR") {
      const args = list(expressionArguments);
      if (args.length !== 2 || depth >= MAX_COMPARISONS || (joiner ??= name) !== name) return null;
      const [left, right] = args.map((arg) => visit(arg, depth + 1));
      return left && right && [...left, ...right];
    }
    const pair = readPair(doc, data);
    return pair && comparatorsOf(pair.variable).includes(pair.name)
      ? [{ variable: pair.variable, comparator: pair.name, operand: pair.operand }] : null;
  }
  const comparisons = visit(raw, 0);
  return comparisons && comparisons.length <= MAX_COMPARISONS ? { joiner: joiner ?? "AND", comparisons } : null;
}

export function withCondition({ joiner, comparisons }: Condition): Kiwi {
  return comparisons.map(({ variable, comparator, operand }) => expression("BOOLEAN", comparator,
    dataOf(variable.valueType, { variable: variable.id }), dataOf(variable.valueType, operand)))
    .reduce((left, right) => expression("BOOLEAN", joiner, left, right));
}

export function withMode(action: Kiwi, collectionId: string, modeId: string): Kiwi {
  const { targetVariableSetKey: _, variableSetTargetExtensionId: __, ...others } = action;
  return { ...(id(action.targetVariableSetID) === collectionId ? action : others), connectionType: SET_MODE,
    targetVariableSetID: { guid: guidOf(collectionId) }, targetVariableModeID: guidOf(modeId) };
}

export interface Branch {
  condition: unknown;
  actions: Kiwi[];
}

/** Older files keep the conditions beside the branches. */
export function branchesOf(action: Kiwi): Branch[] {
  return list(action.conditionalActions).map((branch, index) => ({
    condition: object(branch).condition ?? list(action.conditions)[index] ?? null,
    actions: list(object(branch).actions).map(object),
  }));
}

export function withBranch(action: Kiwi, index: number, change: Partial<Branch>): Kiwi {
  const beside = list(action.conditions);
  const next = { ...action, conditionalActions: list(action.conditionalActions).map((branch, i) => {
    if (i !== index) return branch;
    const { condition, actions } = change;
    const inside = condition && (object(branch).condition != null || beside[i] == null);
    return { ...object(branch), ...(inside ? { condition } : {}), ...(actions && { actions }) };
  }) };
  return change.condition && beside[index] != null
    ? { ...next, conditions: beside.map((old, i) => i === index ? change.condition : old) } : next;
}

/** The branch without a condition, which runs when no other one does. It only exists while it has something. */
export function withOtherwise(action: Kiwi, actions: Kiwi[]): Kiwi {
  const saved = list(action.conditionalActions);
  const branches = branchesOf(action);
  const last = branches.length - 1;
  if (last < 0 || branches[last].condition != null) {
    return actions.length ? { ...action, conditionalActions: [...saved, { actions }] } : action;
  }
  const alone = Object.keys(object(saved[last])).every((key) => key === "actions");
  return !actions.length && last > 0 && alone ? { ...action, conditionalActions: saved.slice(0, -1) } : withBranch(action, last, { actions });
}

/** Where a new action starts, already complete and valid. */
export function newComparison(variable: RawFigmaVariable): Comparison {
  return { variable, comparator: "EQUALS", operand: { value: startingValue(variable) } };
}

const SYMBOLS: Record<string, string> = {
  ADDITION: "+", SUBTRACTION: "−", MULTIPLY: "×", DIVIDE: "÷", EQUALS: "=", NOT_EQUAL: "≠", LESS_THAN: "<", LESS_THAN_OR_EQUAL: "≤",
  GREATER_THAN: ">", GREATER_THAN_OR_EQUAL: "≥", AND: "e", OR: "ou",
};
const FUNCTIONS: Record<string, string> = { NOT: "não", NEGATE: "−", TERNARY: "se", STRINGIFY: "texto", IS_TRUTHY: "tem valor" };

/** A short text for what the form cannot show. */
export function describe(doc: Doc, raw: unknown, depth = 0): string {
  const { alias, floatValue, textValue, boolValue, colorValue, expressionValue } = valueOf(raw);
  if (alias) return variableOf(doc, id(alias))?.name ?? "variável não encontrada";
  if (finite(floatValue)) return floatValue.toLocaleString("pt-BR");
  if (typeof textValue === "string") return `“${textValue}”`;
  if (typeof boolValue === "boolean") return boolValue ? "verdadeiro" : "falso";
  if (colorValue) return "cor";
  const { expressionFunction, expressionArguments } = object(expressionValue);
  const name = String(expressionFunction);
  const args = list(expressionArguments);
  if (!Object.hasOwn(SYMBOLS, name) && !Object.hasOwn(FUNCTIONS, name) || !args.length || args.length > 3) return "expressão do Figma";
  if (depth > 6) return "…";
  const parts = args.map((arg) => describe(doc, arg, depth + 1));
  if (!Object.hasOwn(SYMBOLS, name)) return `${FUNCTIONS[name]}(${parts.join("; ")})`;
  const text = parts.join(` ${SYMBOLS[name]} `);
  return depth ? `(${text})` : text;
}
