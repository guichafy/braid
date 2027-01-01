import type { FigNode, Paint, PrototypeLink, RawFigmaVariable, RgbaColor, TextStyle, VariableMode } from "../types";
import { materialize, modesOf, own, variantLike, variantProperty, variantsDiffer, variantWith, type Components, type Variants } from "./interactive.ts";
import type { Playback } from "./prototype.ts";
import { scaleOf } from "./scale.ts";

type Scalar = string | number | boolean;
export type Kiwi = Record<string, unknown>;
export interface LocalState {
  /** By `slotOf`. As in Figma, a value only counts in the mode where it was set. */
  values: Record<string, Scalar>;
  modes: Record<string, string>;
}

export const object = (value: unknown): Kiwi => value && typeof value === "object" && !Array.isArray(value) ? value as Kiwi : {};
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** The file has 32-bit numbers, so 0.1 comes back as 0.10000000149011612. This is the shortest one that is the same there. */
export function shortest(number: number): number {
  const stored = Math.fround(number);
  return Number.isInteger(number) ? number : [6, 7, 8, 9].map((digits) => Number(stored.toPrecision(digits))).find((item) => Math.fround(item) === stored) ?? number;
}
const plain = (value: Scalar) => (typeof value === "number" ? shortest(value) : value);
const scalar = (v: unknown): v is Scalar => finite(v) || typeof v === "boolean" || typeof v === "string" && v.length <= 16384;

/** Figma stores "no destination" as an ID with every bit set. */
export function id(value: unknown): string | undefined {
  const { sessionID, localID } = object(object(value).guid ?? value);
  if (finite(sessionID) && finite(localID) && sessionID !== 0xffffffff) return `${sessionID}:${localID}`;
}

export function hasStateActions(link: PrototypeLink): boolean {
  if (!["SET_VARIABLE", "SET_VARIABLE_MODE", "CONDITIONAL", "MULTIPLE"].includes(link.action)) return false;
  const actions = list(object(link.source).actions);
  return actions.length <= 128 && actions.some((action) =>
    ["SET_VARIABLE", "SET_VARIABLE_MODE", "CONDITIONAL", "INTERNAL_NODE", "BACK", "CLOSE", "URL"].includes(String(object(action).connectionType)));
}

export function navigationOf(link: PrototypeLink, action: Kiwi): PrototypeLink {
  const internal = action.connectionType === "INTERNAL_NODE";
  const kind = internal ? action.navigationType ?? "NAVIGATE" : action.connectionType;
  return { ...link, action: typeof kind === "string" ? kind : "",
    destinationId: internal ? id(action.transitionNodeID) ?? null : null,
    transition: typeof action.transitionType === "string" ? action.transitionType : "INSTANT_TRANSITION",
    easing: typeof action.easingType === "string" ? action.easingType : "OUT_CUBIC",
    durationMs: finite(action.transitionDuration) ? Math.round(action.transitionDuration * 1000) : 300,
    source: { ...object(link.source), actions: [action] } };
}

/** Every action a link can reach in any branch, without evaluating conditions. */
export function reachableActions(link: PrototypeLink): PrototypeLink[] {
  const visit = (items: unknown[], depth: number): PrototypeLink[] => (depth > 16 || items.length > 128 ? [] : items.flatMap((raw) => {
    const action = object(raw);
    if (action.connectionType !== "CONDITIONAL") return [navigationOf(link, action)];
    return list(action.conditionalActions).flatMap((branch) => visit(list(object(branch).actions), depth + 1));
  }));
  return hasStateActions(link) ? visit(list(object(link.source).actions), 0) : [link];
}

export function targetVariable(action: Kiwi) {
  return id(object(action.targetVariable).id) ?? id(action.targetVariableID);
}

/** The steps of the longest path of a list, counted as `executeActions` does. */
function stepsOf(items: unknown[]): number {
  const valueSteps = (raw: unknown): number =>
    list(object(object(object(raw).value ?? raw).expressionValue).expressionArguments).reduce((sum: number, arg) => sum + valueSteps(arg), 1);
  return items.reduce((sum: number, raw) => {
    const action = object(raw);
    if (action.connectionType === "SET_VARIABLE") return sum + 1 + valueSteps(action.targetVariableData ?? action.targetVariableValue);
    if (action.connectionType !== "CONDITIONAL") return sum + 1;
    let tests = 0;
    const paths = list(action.conditionalActions).map((raw, i) => {
      const branch = object(raw);
      const condition = branch.condition ?? list(action.conditions)[i];
      if (condition != null) tests += valueSteps(condition);
      return tests + stepsOf(list(branch.actions));
    });
    return sum + 1 + Math.max(0, ...paths);
  }, 0);
}

/** Inspect every branch without evaluating it or changing which branch playback takes. `follow` moves as playback does. */
export function stateWarnings(doc: Components, link: PrototypeLink, from: Playback,
  follow: (state: Playback, link: PrototypeLink) => Playback, inspect: (action: PrototypeLink, state: Playback) => string): string {
  const warnings = new Set<string>();
  let refs: Environment | undefined;
  const references = () => refs ??= environment(doc, UNTOUCHED);
  let budget = 512;
  function checkValue(raw: unknown, path: string, depth = 0): boolean {
    if (--budget < 0 || depth > 24) return false;
    const data = object(object(raw).value ?? raw);
    if (data.alias && !references().find(id(data.alias))) warnings.add(path + NO_VARIABLE);
    const { expressionFunction: op, expressionArguments } = object(data.expressionValue);
    let args = list(expressionArguments);
    if (args.length > 3) return false;
    if (op === "VAR_MODE_LOOKUP") {
      const found = references().valueInMode(args);
      if (typeof found === "string") warnings.add(path + found);
      return true;
    }
    if (op === "RESOLVE_VARIANT") {
      const { symbol, properties } = variantQuery(args);
      if (!variantWith(doc, symbol, [])) warnings.add(path + "A variante não foi encontrada.");
      else if (properties.some(([key]) => !variantProperty(doc, symbol, key))) warnings.add(path + "A propriedade da variante não foi encontrada.");
      if (properties.length > 128) return false;
      args = properties.map(([, value]) => value);
    }
    return args.every((arg) => checkValue(arg, path, depth + 1));
  }
  // Only Back reads the history. Otherwise, paths that reach the same screens are one, or a few conditions use up the budget.
  const goesBack = JSON.stringify(link.source ?? null).includes('"connectionType":"BACK"');
  const keyOf = ({ current, overlays, history }: Playback) =>
    JSON.stringify([current, ...[overlays, goesBack ? history : []].map((items) => items.map((item) => item.screenId))]);
  function visit(items: unknown[], depth: number, path: string, states: Playback[]): Playback[] | undefined {
    if (items.length > 128 || depth > 16) return;
    for (const raw of items) {
      if (--budget < 0) return;
      const action = object(raw);
      const kind = action.connectionType;
      if (kind === "CONDITIONAL") {
        const branches = list(action.conditionalActions);
        if (branches.length > 128 || !branches.length) return;
        // A shared continuation can run on any branch's final screen, including fallthrough without Else.
        const exits = new Map<string, Playback>();
        for (const [i, branch] of branches.entries()) {
          const label = `${path}Ramo ${i + 1}. `;
          const condition = object(branch).condition ?? list(action.conditions)[i];
          if (condition != null && !checkValue(condition, label)) return;
          const result = visit(list(object(branch).actions), depth + 1, label, states);
          if (!result || (budget -= result.length) < 0) return;
          for (const state of result) exits.set(keyOf(state), state);
          if (i === branches.length - 1 && condition != null) {
            for (const state of states) exits.set(keyOf(state), state);
          }
        }
        states = [...exits.values()];
      } else if (kind === "SET_VARIABLE") {
        if (!references().find(targetVariable(action))) warnings.add(path + NO_VARIABLE);
        if (!checkValue(action.targetVariableData ?? action.targetVariableValue, path)) return;
      } else if (kind === "SET_VARIABLE_MODE") {
        const mode = references().targetMode(action);
        if (typeof mode === "string") warnings.add(path + mode);
      } else {
        const nav = navigationOf(link, action);
        budget -= states.length - 1;
        if (budget < 0) return;
        for (const state of states) {
          const issue = inspect(nav, state);
          if (issue) warnings.add(path + issue);
        }
        states = states.map((state) => follow(state, nav));
      }
    }
    return states;
  }
  const actions = list(object(link.source).actions);
  if (!visit(actions, 0, "", [from])) {
    warnings.add(stepsOf(actions) > 512 ? "A sequência pode passar de 512 passos, o limite da reprodução. Quando passa, nenhuma ação dela funciona."
      : "Não foi possível verificar toda a sequência.");
  }
  return [...warnings].join(" ");
}

export function colorOf(value: unknown): RgbaColor | undefined {
  if (typeof value !== "string" || !/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) return;
  const [r, g, b, a = 1] = value.slice(1).match(/../g)!.map((pair) => parseInt(pair, 16) / 255);
  return { r, g, b, a };
}

function matches(variable: Pick<RawFigmaVariable, "valueType">, value: Scalar) {
  switch (variable.valueType) {
    case "FLOAT": return finite(value);
    case "STRING": return typeof value === "string";
    case "BOOLEAN": return typeof value === "boolean";
    case "COLOR": return !!colorOf(value);
    default: return false;
  }
}

/** The place of a variable in one mode of its collection. */
const slotOf = ({ id }: RawFigmaVariable, mode?: string) => (mode ? `${id} ${mode}` : id);
const UNTOUCHED: LocalState = { values: {}, modes: {} };
type Environment = ReturnType<typeof environment>;
const NO_VARIABLE = "A variável não foi encontrada.";
const OVER_LIMIT = "A sequência passou do limite de etapas ou de níveis.";
const UNSUPPORTED = "Uma expressão usa uma função ou um tipo de valor sem suporte.";
const TOO_LONG = "Um texto passou do limite de 16.384 caracteres.";
const NO_VARIANT = "Nenhuma variante tem a combinação pedida.";
const GUID = /^\d+:\d+$/;

/** `RESOLVE_VARIANT`: a variant of the set and the properties to change. The schema does not say the order of the arguments. */
function variantQuery(args: unknown[]) {
  const values = args.map((arg) => object(object(arg).value ?? arg));
  return {
    symbol: values.map((value) => id(value.symbolIdValue)).find((symbol) => symbol),
    properties: values.flatMap((value) => list(object(value.mapValue).values)).map((entry) => {
      const { key, guidKey, value } = object(entry);
      return [typeof key === "string" && key ? key : id(guidKey) ?? "", value] as const;
    }),
  };
}

/** What limits one evaluation: the modes of the layer, the steps left and, in a binding, the variant that the instance shows. */
interface Scope {
  modes: Record<string, string>;
  steps: number;
  symbol?: string;
  /** Why the evaluation failed, for the person. */
  problem?: string;
}

/** The first thing that goes wrong is the reason. What fails around it only repeats that there is no value. */
function fail(scope: Scope, problem: string): undefined {
  scope.problem ??= problem;
}

/** Evaluate Kiwi data only. No code, paths, property access or URL actions from the file. */
function environment(doc: Components, state: LocalState) {
  const variables = new Map((doc.variables ?? []).map((variable) => [variable.id, variable]));
  const collections = new Map((doc.variableCollections ?? []).map((c) => [c.id, c]));
  /** The values and the modes of the playback that were read. */
  const changes = new Set<string>();
  const names = new Map<string, RawFigmaVariable[]>();
  for (const variable of doc.variables ?? []) {
    const namesakes = names.get(variable.name);
    if (namesakes) namesakes.push(variable);
    else names.set(variable.name, [variable]);
  }

  /** An ID never stands for a name. A name needs a single owner in this document or, without one here, in the open libraries. */
  function find(ref: string | undefined): RawFigmaVariable | undefined {
    if (!ref) return;
    const known = variables.get(ref);
    if (known || GUID.test(ref)) return known;
    const all = names.get(ref) ?? [];
    const own = all.filter((variable) => variable.docId === doc.id);
    const [only, other] = own.length ? own : all;
    return other ? undefined : only;
  }

  /** The ID holds while the layer has the name that came with it, because the editor only changes the name. */
  function refOf(binding: unknown, name?: string | null) {
    if (!name || typeof binding !== "string") return name ?? undefined;
    const known = find(binding);
    return known && known.name !== name ? name : binding;
  }

  function modeOf({ collectionId = "", collectionName }: RawFigmaVariable, modes: Record<string, string>) {
    if (state.modes[collectionId]) changes.add(collectionId);
    const collection = collections.get(collectionId);
    const mode = state.modes[collectionId] ?? modes[collectionId] ?? own(modes, collectionName) ?? collection?.defaultModeId;
    // A layer can have the name of the mode instead of its ID.
    return collection?.modes.find((item) => item.modeId === mode || item.name === mode)?.modeId ?? mode;
  }

  function read(ref: string | undefined, modes: Record<string, string>, depth = 0, fixed: Record<string, string> = {}): Scalar | undefined {
    const variable = find(ref);
    if (!variable || depth > 24) return;
    const mode = fixed[variable.collectionId ?? ""] ?? modeOf(variable, modes);
    const slot = slotOf(variable, mode);
    if (Object.hasOwn(state.values, slot)) {
      changes.add(slot);
      return plain(state.values[slot]);
    }
    const name = collections.get(variable.collectionId ?? "")?.modes.find((m) => m.modeId === mode)?.name;
    const key = [mode, name].find((item) => item && own(variable.modeValues, item) != null);
    const raw = key ? variable.modeValues[key] : variable.value;
    // The name of the target is all that older data has. With the IDs, a mode without one has its own value.
    const alias = id(object(raw).alias) ?? (variable.aliasIds ? own(variable.aliasIds, key ?? "default") : variable.aliasTarget);
    if (alias) return read(alias, modes, depth + 1, fixed);
    return scalar(raw) ? plain(raw) : undefined;
  }

  /** `VAR_MODE_LOOKUP`: a variable and one mode of its collection. The schema does not name the arguments, so nothing else is accepted. */
  function valueInMode(args: unknown[]) {
    const [target, wanted] = args.map((arg) => object(object(arg).value ?? arg));
    const variable = find(id(target?.alias));
    if (!variable) return NO_VARIABLE;
    const group = variable.collectionId ?? "";
    const mode = id(wanted?.alias) ?? wanted?.textValue;
    const known = collections.get(group)?.modes.find((item) => item.modeId === mode);
    return known ? { ref: variable.id, fixed: { [group]: known.modeId } } : "O modo não foi encontrado nesta coleção.";
  }

  function valueOf(ref: string | undefined, scope: Scope, fixed?: Record<string, string>) {
    const found = read(ref, scope.modes, 0, fixed);
    if (found === undefined) fail(scope, find(ref) ? `O valor da variável “${find(ref)!.name}” não pôde ser lido.` : NO_VARIABLE);
    return found;
  }

  function evaluate(raw: unknown, scope: Scope, depth = 0): Scalar | undefined {
    if (--scope.steps < 0 || depth > 24) return fail(scope, OVER_LIMIT);
    const data = object(object(raw).value ?? raw);
    if (data.alias) return valueOf(id(data.alias), scope);
    if (data.colorValue) {
      const { r, g, b, a = 1 } = object(data.colorValue);
      const rgba = [r, g, b, a];
      if (rgba.every(finite) && rgba.every((n) => n >= 0 && n <= 1))
        return "#" + rgba.map((n) => Math.round(n * 255).toString(16).padStart(2, "0")).join("");
      return;
    }
    for (const key of ["boolValue", "floatValue", "textValue"]) if (scalar(data[key])) return plain(data[key]);
    if (typeof data.textValue === "string") return fail(scope, TOO_LONG);
    const { expressionFunction: op, expressionArguments } = object(data.expressionValue);
    const args = list(expressionArguments);
    if (args.length < 1 || args.length > 3) return fail(scope, UNSUPPORTED);
    if (op === "VAR_MODE_LOOKUP") {
      const found = valueInMode(args);
      return typeof found === "string" ? fail(scope, found) : valueOf(found.ref, scope, found.fixed);
    }
    if (op === "RESOLVE_VARIANT") {
      const { symbol, properties } = variantQuery(args);
      if (properties.length > 128) return fail(scope, OVER_LIMIT);
      const wanted = properties.map(([key, value]) => [key, evaluate(value, scope, depth + 1)] as const);
      const variant = wanted.some(([, value]) => value === undefined) ? undefined : variantWith(doc, scope.symbol ?? symbol, wanted);
      return variant ?? fail(scope, NO_VARIANT);
    }
    const a = evaluate(args[0], scope, depth + 1);
    if (a === undefined) return;
    if (op === "TERNARY") return typeof a === "boolean" ? evaluate(args[a ? 1 : 2], scope, depth + 1) : fail(scope, UNSUPPORTED);
    if (op === "AND" && a === false || op === "OR" && a === true) return a;
    const b = args.length === 2 ? evaluate(args[1], scope, depth + 1) : undefined;
    const result = calculate(op, a, b);
    if (scalar(result)) return plain(result);
    return fail(scope, typeof result === "string" ? TOO_LONG : typeof result === "number" ? "O resultado de uma conta é grande demais."
      : op === "DIVIDE" && b === 0 ? "Divisão por zero." : UNSUPPORTED);
  }
  function targetMode(action: Kiwi) {
    const group = id(action.targetVariableSetID);
    const mode = id(action.targetVariableModeID);
    const collection = group && collections.get(group);
    if (!group || !collection) return "A coleção de variáveis não foi encontrada.";
    if (!mode || !collection.modes.some((item) => item.modeId === mode)) return "O modo não foi encontrado nesta coleção.";
    return { group, mode };
  }
  return { variables, collections, changes, find, refOf, modeOf, targetMode, read, valueInMode, evaluate };
}

function calculate(op: unknown, a: Scalar, b?: Scalar): Scalar | undefined {
  if (op === "IS_TRUTHY") return !!a;
  if (op === "NOT" && typeof a === "boolean") return !a;
  if (op === "NEGATE" && finite(a)) return -a;
  if (op === "STRINGIFY") return String(a);
  if (b === undefined) return;
  if (op === "EQUALS") return a === b;
  if (op === "NOT_EQUAL") return a !== b;
  if (op === "AND" && typeof a === "boolean" && typeof b === "boolean") return a && b;
  if (op === "OR" && typeof a === "boolean" && typeof b === "boolean") return a || b;
  if (op === "ADDITION" && typeof a === "string" && typeof b === "string") return a + b;
  if (!finite(a) || !finite(b)) return;
  switch (op) {
    case "ADDITION": return a + b;
    case "SUBTRACTION": return a - b;
    case "MULTIPLY": return a * b;
    case "DIVIDE": return b === 0 ? undefined : a / b;
    case "LESS_THAN": return a < b;
    case "LESS_THAN_OR_EQUAL": return a <= b;
    case "GREATER_THAN": return a > b;
    case "GREATER_THAN_OR_EQUAL": return a >= b;
  }
}

/** One interaction is atomic. An invalid test must never accidentally select Else. `onCancel` gets the reason of a failure. */
export function executeActions(doc: Components, link: PrototypeLink, previous?: LocalState,
  inherited: Record<string, string> = {}, onCancel?: (reason: string) => void) {
  const state = { values: { ...previous?.values }, modes: { ...previous?.modes } };
  const { find, modeOf, targetMode, evaluate } = environment(doc, state);
  const scope: Scope = { modes: inherited, steps: 512 };
  const cancel = (problem: string) => {
    fail(scope, problem);
    return false;
  };
  let changed = false;
  const navigations: PrototypeLink[] = [];
  function run(items: unknown[], depth: number): boolean {
    if (depth > 16 || items.length > 128) return cancel(OVER_LIMIT);
    for (const raw of items) {
      if (--scope.steps < 0) return cancel(OVER_LIMIT);
      const action = object(raw);
      switch (action.connectionType) {
        case "SET_VARIABLE": {
          const variable = find(targetVariable(action));
          const value = evaluate(action.targetVariableData ?? action.targetVariableValue, scope);
          if (!variable) return cancel(NO_VARIABLE);
          if (value === undefined || !matches(variable, value)) return cancel(`O valor não serve para a variável “${variable.name}”.`);
          state.values[slotOf(variable, modeOf(variable, inherited))] = value;
          changed = true;
          break;
        }
        case "SET_VARIABLE_MODE": {
          const target = targetMode(action);
          if (typeof target === "string") return cancel(target);
          state.modes[target.group] = target.mode;
          changed = true;
          break;
        }
        case "CONDITIONAL": {
          const branches = list(action.conditionalActions);
          if (!branches.length || branches.length > 128) return cancel("A condição não tem ramos ou tem ramos demais.");
          for (const [i, rawBranch] of branches.entries()) {
            const branch = object(rawBranch);
            const condition = branch.condition ?? list(action.conditions)[i];
            const test = condition == null && i === branches.length - 1 ? true : evaluate(condition, scope);
            if (typeof test !== "boolean") return cancel("A condição não resultou em verdadeiro ou falso.");
            if (!test) continue;
            if (!run(list(branch.actions), depth + 1)) return false;
            break;
          }
          break;
        }
        case "BACK":
        case "CLOSE":
        case "URL":
          navigations.push(navigationOf(link, action));
          break;
        case "INTERNAL_NODE": {
          const navigation = navigationOf(link, action);
          if (!navigation.destinationId || !["NAVIGATE", "SWAP_STATE", "OVERLAY", "SWAP", "SCROLL_TO"].includes(navigation.action)) return cancel("O destino não foi encontrado.");
          navigations.push(navigation);
          break;
        }
        default: return cancel("Uma das ações ainda não é reproduzida aqui.");
      }
    }
    return true;
  }
  if (!run(list(object(link.source).actions), 0)) {
    onCancel?.(scope.problem!);
    return;
  }
  return { state: changed ? state : previous, navigations };
}

/** What the person typed for a number, a text or a color, or null when it does not fit. */
export function parseValue(valueType: string, text: string): string | number | null {
  const value = valueType === "FLOAT" ? Number(text.trim() || NaN) : valueType === "COLOR" ? text.trim() : text;
  return scalar(value) && matches({ valueType }, value) ? value : null;
}

/** A value from the person on a layer with these modes, or `undefined` to give it back to the document. One that does not fit the variable changes nothing. */
export function withValue(doc: Components, state: LocalState = UNTOUCHED, ref: string, value: unknown, modes: Record<string, string> = {}): LocalState | undefined {
  const { find, modeOf } = environment(doc, state);
  const variable = find(ref);
  if (!variable) return;
  const slot = slotOf(variable, modeOf(variable, modes));
  const { [slot]: _, ...values } = state.values;
  if (value === undefined) return Object.hasOwn(state.values, slot) ? { ...state, values } : undefined;
  return scalar(value) && matches(variable, value) ? { ...state, values: { ...values, [slot]: value } } : undefined;
}

export function withMode(doc: Components, state: LocalState = UNTOUCHED, collection: string, mode: string): LocalState | undefined {
  const known = environment(doc, state).collections.get(collection)?.modes.some((item) => item.modeId === mode);
  return known ? { ...state, modes: { ...state.modes, [collection]: mode } } : undefined;
}

export interface InspectedCollection {
  id: string;
  name: string;
  modes: VariableMode[];
  mode?: string;
  /** From the document itself, and not from an open library. */
  local: boolean;
  variables: { id: string; name: string; type: string; value?: Scalar; initial?: Scalar; changed: boolean }[];
}

/** What the variables are worth in the playback, on a screen with these modes. The collections of the document come first. */
export function inspectState(doc: Components, state: LocalState = UNTOUCHED, modes: Record<string, string> = {}): InspectedCollection[] {
  const [current, initial] = [state, { ...state, values: {} }].map((item) => environment(doc, item));
  const groups = new Map<string, InspectedCollection>();
  for (const variable of current.variables.values()) {
    const { id, name, valueType: type, collectionId = "", collectionName } = variable;
    const key = collectionId || collectionName;
    const collection = current.collections.get(collectionId);
    const mode = current.modeOf(variable, modes);
    if (!groups.has(key)) groups.set(key, {
      id: collectionId, name: collection?.name ?? collectionName, modes: collection?.modes ?? [],
      mode: collection?.modes.find((item) => item.modeId === mode)?.modeId,
      local: variable.docId === doc.id, variables: [],
    });
    groups.get(key)!.variables.push({ id, name, type, value: current.read(id, modes), initial: initial.read(id, modes),
      changed: Object.hasOwn(state.values, slotOf(variable, mode)) });
  }
  return [...groups.values()].sort((a, b) => Number(b.local) - Number(a.local));
}

/** The variable of each bound field. Figma and the editor write the same field in different ways. */
function boundFields({ refOf }: Environment, { boundVariables, variableBindings }: FigNode): Map<string, string | undefined> {
  return new Map(Object.entries(boundVariables ?? {}).map(([field, name]) =>
    [field.replace(/_/g, "").toLowerCase(), refOf(variableBindings?.[field], name)]));
}

/** Segments count Unicode characters. The ones that reached the end of the old text still do, and the others need to fit in the new one. */
function segmentsFor(text: TextStyle, characters: string) {
  const [before, after] = [text.characters, characters].map((item) => Array.from(item).length);
  return (text.styledSegments ?? []).flatMap((part) => {
    const end = part.end >= before ? after : part.end;
    return part.start < end && end <= after ? [{ ...part, end }] : [];
  });
}

/** The expression that chooses the variant of a bound instance. */
function variantBinding({ variableBindings }: FigNode): unknown {
  const { OVERRIDDEN_SYMBOL_ID: expression, VARIANT_PROPERTIES: properties } = variableBindings ?? {};
  // Figma saves the whole expression in the second field too, where older files have only the properties.
  return expression ?? (object(properties).mapValue ? { expressionValue: { expressionFunction: "RESOLVE_VARIANT", expressionArguments: [properties] } } : properties);
}

/** The variant that the variables of a bound instance ask for, starting from `symbol`. Without one, the instance keeps what it has. */
function variantAsked({ evaluate }: Environment, node: FigNode, modes: Record<string, string>, symbol?: string | null): string | undefined {
  const query = variantBinding(node);
  const variant = symbol && query ? evaluate(query, { modes, steps: 512, symbol }) : undefined;
  return typeof variant === "string" ? variant : undefined;
}

/** Bound instances that keep the variant on screen because their variables do not lead to one, with the reason. */
export function unmatchedVariants(root: FigNode, doc: Components, state: LocalState = UNTOUCHED): Map<string, string> {
  const current = environment(doc, state);
  const problems = new Map<string, string>();
  const visit = (node: FigNode, inherited: Record<string, string>) => {
    const modes = node.activeModes ? { ...inherited, ...node.activeModes } : inherited;
    const symbol = node.instanceRef?.symbolId ?? undefined;
    const scope: Scope = { modes, steps: 512, symbol };
    if (variantBinding(node) && variantWith(doc, symbol, []) && typeof current.evaluate(variantBinding(node), scope) !== "string") {
      problems.set(node.id, scope.problem ?? NO_VARIANT);
    }
    node.children.forEach((child) => visit(child, modes));
  };
  visit(root, {});
  return problems;
}

/** The properties that the variables of an instance choose. Without `RESOLVE_VARIANT` there are none, and they choose the whole variant. */
function boundProperties(raw: unknown, depth = 0): string[] {
  const { expressionFunction: op, expressionArguments } = object(object(object(raw).value ?? raw).expressionValue);
  const args = list(expressionArguments);
  if (op === "RESOLVE_VARIANT") return variantQuery(args).properties.map(([key]) => key);
  return depth > 24 ? [] : args.flatMap((arg) => boundProperties(arg, depth + 1));
}

/** Whether a swap changes what the variables of the instance choose. */
export function swapsBound(doc: Components, node: FigNode, from: string, to: string): boolean {
  const query = variantBinding(node);
  const keys = boundProperties(query);
  return !!query && (!keys.length || variantsDiffer(doc, from, to, keys));
}

export interface BoundVariant {
  hostId: string;
  /** What the variables write below the gestures, when they ask for another variant than before. */
  next?: string;
  /** The variables do lead to a variant, so `next` is not only the one that was there. */
  found: boolean;
  /** The variant of the document, for an instance that goes back to it. */
  saved?: string;
  /** The same for the variant of a gesture. An instance keeps its variant if the variables ask for one that does not exist. */
  follow: (variant?: string) => string | undefined;
}

/** The variant below the gestures of an instance, and whether one of them chose the bound property. */
export type Gestures = Map<string, { below: string; chose: boolean }>;

/**
 * What changing the variables from `was` to `now` does to each bound instance on a screen. When the person restores them,
 * `savedOf` tells the variant that the document has in an instance, or nothing if a swap chose the one on screen.
 */
export function boundVariants(root: FigNode, doc: Components, was: LocalState | undefined, now: LocalState, gestures: Gestures,
  savedOf?: (hostId: string) => string | undefined): BoundVariant[] {
  const [before, after, untouched] = [was ?? UNTOUCHED, now, UNTOUCHED].map((state) => environment(doc, state));
  function visit(node: FigNode, inherited: Record<string, string>): BoundVariant[] {
    const modes = node.activeModes ? { ...inherited, ...node.activeModes } : inherited;
    const shown = node.instanceRef?.symbolId ?? undefined;
    const gesture = gestures.get(node.id);
    const query = variantBinding(node);
    const saved = query ? savedOf?.(node.id) : undefined;
    const follow = (variant?: string) => {
      before.changes.clear();
      const [old, asked] = [before, after].map((item) => variantAsked(item, node, modes, variant));
      if (savedOf && query) {
        const restored = [...before.changes].some((ref) => !Object.hasOwn(now.values, ref) && !Object.hasOwn(now.modes, ref));
        if (!saved || !variant || !restored) return;
        // The document can have another variant than the one that the initial values ask for.
        if (asked === variantAsked(untouched, node, modes, variant)) {
          const keys = boundProperties(query);
          return keys.length ? variantLike(doc, variant, saved, keys) ?? saved : saved;
        }
      }
      return asked === old ? undefined : asked ?? variant;
    };
    const below = gesture?.below ?? shown;
    const stays = gesture?.chose || (follow(shown) ?? shown) === shown;
    // The layers of a variant that leaves go with it.
    const inside = stays ? node.children.flatMap((child) => visit(child, modes)) : [];
    return query ? [{ hostId: node.id, next: follow(below), found: !!variantAsked(after, node, modes, below), saved, follow }, ...inside] : inside;
  }
  return visit(root, {});
}

/**
 * A copy of the screen with the values and the variants that its variables ask for. An instance in `variants`
 * already has the last one that a gesture or a variable gave it.
 */
export function applyLocalState(root: FigNode, doc: Components, state?: LocalState, variants: Variants = {}): FigNode {
  if (!state) return root;
  const current = environment(doc, state);
  const { refOf } = current;
  let untouched: Environment | undefined;
  const before = () => untouched ??= environment(doc, UNTOUCHED);
  /** The saved variant stays until the variables ask for another one than they do in the file. */
  function inBoundVariant(node: FigNode, modes: Record<string, string>): FigNode {
    const variant = Object.hasOwn(variants, node.id) ? undefined : variantAsked(current, node, modes, node.instanceRef?.symbolId);
    if (!variant || variant === variantAsked(before(), node, modes, node.instanceRef?.symbolId)) return node;
    return materialize(node, doc, { ...variants, [node.id]: variant });
  }
  /** `drawn` has the modes that the values of the file came with, which are the ones of the component in a variant that was swapped. */
  function visit(source: FigNode, inherited: Record<string, string>, drawn: Record<string, string>, around: number): FigNode {
    const merged = (modes: Record<string, string>) => (source.activeModes ? { ...modes, ...source.activeModes } : modes);
    const modes = merged(inherited);
    const node = inBoundVariant(source, modes);
    const saved = node !== source || Object.hasOwn(variants, node.id) ? modesOf(doc, node.instanceRef?.symbolId) : merged(drawn);
    const scale = around * scaleOf(node);
    const children = node.children.map((child) => visit(child, modes, saved, scale));
    const bindings = node.variableBindings ?? {};
    const names = Object.entries(node.boundVariables ?? {});
    // Most layers have no variables, and the ones that stay the same keep their measures.
    if (!names.length && bindings.fontWeight === undefined && ![...node.fills ?? [], ...node.strokes ?? []].some((p) => p.boundVariable)) {
      return children.every((child, i) => child === node.children[i]) ? node : { ...node, children };
    }
    const refs = boundFields(current, node);
    if (typeof bindings.fontWeight === "string") refs.set("fontweight", bindings.fontWeight);
    /** The value of the file stays when nothing changed it. Older files do not tell which mode it came from. */
    const read = (ref: string | undefined) => {
      current.changes.clear();
      const found = current.read(ref, modes);
      return current.changes.size || found !== before().read(ref, saved) ? found : undefined;
    };
    const value = (field: string) => read(refs.get(field));
    const number = (field: string, min: number) => {
      const found = value(field);
      return finite(found) ? Math.max(min, found) : undefined;
    };
    /** A variable has the measure of the component. */
    const measure = (field: string, min: number) => {
      const found = number(field, min);
      return found && found * scale;
    };
    const paint = (list: string, field: string) => (p: Paint, index: number) => {
      const color = colorOf(read(refOf(bindings[`${list}/${index}`], p.boundVariable) ?? refs.get(field)));
      return color ? { ...p, color } : p;
    };
    const next = { ...node, fills: (node.fills ?? []).map(paint("fills", "fill")), strokes: (node.strokes ?? []).map(paint("strokes", "stroke")), children };
    const visible = value("visible");
    if (typeof visible === "boolean") next.visible = visible;
    const opacity = number("opacity", 0);
    // A variable counts the opacity from 0 to 100.
    if (opacity !== undefined) next.opacity = Math.min(1, opacity / 100);
    next.width = measure("width", 1) ?? next.width;
    next.height = measure("height", 1) ?? next.height;
    next.strokeWeight = measure("strokeweight", 0) ?? next.strokeWeight;
    const radius = measure("cornerradius", 0);
    if (radius !== undefined) Object.assign(next, { cornerRadius: radius, cornerRadii: null });
    const corners = ["topleft", "topright", "bottomright", "bottomleft"].map((corner) => measure(`rectangle${corner}cornerradius`, 0));
    if (corners.some((corner) => corner !== undefined)) {
      next.cornerRadii = corners.map((corner, i) => corner ?? next.cornerRadii?.[i] ?? next.cornerRadius) as FigNode["cornerRadii"];
    }
    const layout = next.autoLayout;
    if (layout) {
      next.autoLayout = {
        ...layout, spacing: measure("itemspacing", 0) ?? layout.spacing,
        paddingTop: measure("paddingtop", 0) ?? layout.paddingTop, paddingRight: measure("paddingright", 0) ?? layout.paddingRight,
        paddingBottom: measure("paddingbottom", 0) ?? layout.paddingBottom, paddingLeft: measure("paddingleft", 0) ?? layout.paddingLeft,
      };
    }
    const text = next.text;
    if (text) {
      // The measured lines belong to the text object, so it only changes with its content.
      const edits: Partial<TextStyle> = {};
      const characters = value("textdata") ?? value("characters") ?? value("text");
      if (characters !== undefined && String(characters) !== text.characters) {
        Object.assign(edits, { characters: String(characters), styledSegments: segmentsFor(text, String(characters)) });
      }
      const fontSize = measure("fontsize", 1);
      if (fontSize !== undefined) {
        edits.fontSize = fontSize;
        if (text.lineHeightRatio != null) edits.lineHeight = Math.round(text.lineHeightRatio * fontSize * 100) / 100;
        if (text.letterSpacingRatio != null) edits.letterSpacing = Math.round(text.letterSpacingRatio * fontSize * 100) / 100;
      }
      const fontWeight = number("fontweight", 1);
      if (fontWeight !== undefined) edits.fontWeight = Math.min(1000, fontWeight);
      const lineHeight = measure("lineheight", 0);
      if (lineHeight !== undefined) Object.assign(edits, { lineHeight, lineHeightRatio: undefined });
      const letterSpacing = value("letterspacing");
      if (finite(letterSpacing)) Object.assign(edits, { letterSpacing: letterSpacing * scale, letterSpacingRatio: undefined });
      if (Object.keys(edits).length) next.text = { ...text, ...edits };
    }
    return next;
  }
  return visit(root, {}, {}, 1);
}

export interface ControlVariable {
  id: string;
  value?: Scalar;
  initial?: Scalar;
  /** Where the layer is bound: to the value of the control, to the property of its variant or to its text. */
  by: "value" | "variant" | "text";
}

/** Whether variables choose the variant of this instance. */
export const followsVariables = (node: FigNode) => !!variantBinding(node);

/** Finds the variable that a native control reads and writes. An expression cannot be written back, so only a plain reference counts. */
export function controlVariables(doc: Components, state: LocalState = UNTOUCHED) {
  let environments: Environment[] | undefined;
  return (node: FigNode, { type, property, label, modes }: {
    type: string;
    /** The property of the variant that says the same as the control. */
    property?: string;
    /** The layer with the text of the control, when the text is its value. */
    label?: FigNode;
    modes: Record<string, string>;
  }): ControlVariable | undefined => {
    const [current, initial] = environments ??= [state, { ...state, values: {} }].map((item) => environment(doc, item));
    const field = (layer: FigNode, ...names: string[]) => {
      const refs = boundFields(current, layer);
      return refs.get(names.find((name) => refs.has(name)) ?? "");
    };
    const { expressionArguments } = object(object(variantBinding(node)).expressionValue);
    const symbol = node.instanceRef?.symbolId ?? undefined;
    const bound = variantQuery(list(expressionArguments)).properties
      .find(([key]) => property && (variantProperty(doc, symbol, key) ?? key) === property)?.[1];
    // Figma saves a boolean in a variant as its conversion to text.
    const chosen = object(object(bound).value ?? bound);
    const conversion = object(chosen.expressionValue);
    const text = ["textdata", "characters", "text"];
    const places = {
      value: field(node, "value", "checked"),
      variant: id((conversion.expressionFunction === "STRINGIFY" ? object(object(list(conversion.expressionArguments)[0]).value) : chosen).alias),
      text: field(node, ...text) ?? (label && field(label, ...text)),
    };
    for (const by of ["value", "variant", "text"] as const) {
      const variable = current.find(places[by]);
      if (variable?.valueType === type) return { id: variable.id, value: current.read(variable.id, modes), initial: initial.read(variable.id, modes), by };
    }
  };
}
