import type { FigNode, Paint, PrototypeLink, RawFigmaVariable, RgbaColor, TextStyle } from "../types";
import { materialize, own, variantProperty, variantsDiffer, variantWith, type Components, type Variants } from "./interactive.ts";
import type { Playback } from "./prototype.ts";

type Scalar = string | number | boolean;
type Kiwi = Record<string, unknown>;
export interface LocalState {
  values: Record<string, Scalar>;
  modes: Record<string, string>;
}

const object = (value: unknown): Kiwi => value && typeof value === "object" && !Array.isArray(value) ? value as Kiwi : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const scalar = (v: unknown): v is Scalar => finite(v) || typeof v === "boolean" || typeof v === "string" && v.length <= 16384;

function id(value: unknown): string | undefined {
  const { sessionID, localID } = object(object(value).guid ?? value);
  if (finite(sessionID) && finite(localID)) return `${sessionID}:${localID}`;
}

export function hasStateActions(link: PrototypeLink): boolean {
  if (!["SET_VARIABLE", "SET_VARIABLE_MODE", "CONDITIONAL", "MULTIPLE"].includes(link.action)) return false;
  const actions = list(object(link.source).actions);
  return actions.length <= 128 && actions.some((action) =>
    ["SET_VARIABLE", "SET_VARIABLE_MODE", "CONDITIONAL", "INTERNAL_NODE", "BACK", "CLOSE", "URL"].includes(String(object(action).connectionType)));
}

function navigationOf(link: PrototypeLink, action: Kiwi): PrototypeLink {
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

function targetVariable(action: Kiwi) {
  return id(object(action.targetVariable).id) ?? id(action.targetVariableID);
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
  if (!visit(list(object(link.source).actions), 0, "", [from])) warnings.add("Não foi possível verificar toda a sequência.");
  return [...warnings].join(" ");
}

function colorOf(value: unknown): RgbaColor | undefined {
  if (typeof value !== "string" || !/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) return;
  const [r, g, b, a = 1] = value.slice(1).match(/../g)!.map((pair) => parseInt(pair, 16) / 255);
  return { r, g, b, a };
}

function matches(variable: RawFigmaVariable, value: Scalar) {
  switch (variable.valueType) {
    case "FLOAT": return finite(value);
    case "STRING": return typeof value === "string";
    case "BOOLEAN": return typeof value === "boolean";
    case "COLOR": return !!colorOf(value);
    default: return false;
  }
}

const UNTOUCHED: LocalState = { values: {}, modes: {} };
type Environment = ReturnType<typeof environment>;
const NO_VARIABLE = "A variável não foi encontrada.";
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
}

/** Evaluate Kiwi data only. No code, paths, property access or URL actions from the file. */
function environment(doc: Components, state: LocalState) {
  const variables = new Map((doc.variables ?? []).map((variable) => [variable.id, variable]));
  const collections = new Map((doc.variableCollections ?? []).map((c) => [c.id, c]));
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

  function read(ref: string | undefined, modes: Record<string, string>, depth = 0, fixed: Record<string, string> = {}): Scalar | undefined {
    const variable = find(ref);
    if (!variable || depth > 24) return;
    if (Object.hasOwn(state.values, variable.id)) return state.values[variable.id];
    const group = variable.collectionId ?? "";
    const collection = collections.get(group);
    const mode = fixed[group] ?? state.modes[group] ?? modes[group] ?? own(modes, variable.collectionName) ?? collection?.defaultModeId;
    const name = collection?.modes.find((m) => m.modeId === mode)?.name;
    const key = [mode, name].find((item) => item && own(variable.modeValues, item) != null);
    const raw = key ? variable.modeValues[key] : variable.value;
    // The name of the target is all that older data has. With the IDs, a mode without one has its own value.
    const alias = id(object(raw).alias) ?? (variable.aliasIds ? own(variable.aliasIds, key ?? "default") : variable.aliasTarget);
    if (alias) return read(alias, modes, depth + 1, fixed);
    return scalar(raw) ? raw : undefined;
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

  function evaluate(raw: unknown, scope: Scope, depth = 0): Scalar | undefined {
    if (--scope.steps < 0 || depth > 24) return;
    const data = object(object(raw).value ?? raw);
    if (data.alias) return read(id(data.alias), scope.modes);
    if (data.colorValue) {
      const { r, g, b, a = 1 } = object(data.colorValue);
      const rgba = [r, g, b, a];
      if (rgba.every(finite) && rgba.every((n) => n >= 0 && n <= 1))
        return "#" + rgba.map((n) => Math.round(n * 255).toString(16).padStart(2, "0")).join("");
      return;
    }
    for (const key of ["boolValue", "floatValue", "textValue"]) if (scalar(data[key])) return data[key];
    const { expressionFunction: op, expressionArguments } = object(data.expressionValue);
    const args = list(expressionArguments);
    if (args.length < 1 || args.length > 3) return;
    if (op === "VAR_MODE_LOOKUP") {
      const found = valueInMode(args);
      return typeof found === "string" ? undefined : read(found.ref, scope.modes, 0, found.fixed);
    }
    if (op === "RESOLVE_VARIANT") {
      const { symbol, properties } = variantQuery(args);
      if (properties.length > 128) return;
      const wanted = properties.map(([key, value]) => [key, evaluate(value, scope, depth + 1)] as const);
      return wanted.some(([, value]) => value === undefined) ? undefined : variantWith(doc, scope.symbol ?? symbol, wanted);
    }
    const a = evaluate(args[0], scope, depth + 1);
    if (a === undefined) return;
    if (op === "TERNARY") return typeof a === "boolean" ? evaluate(args[a ? 1 : 2], scope, depth + 1) : undefined;
    if (op === "AND" && a === false || op === "OR" && a === true) return a;
    const result = calculate(op, a, args.length === 2 ? evaluate(args[1], scope, depth + 1) : undefined);
    return scalar(result) ? result : undefined;
  }
  function targetMode(action: Kiwi) {
    const group = id(action.targetVariableSetID);
    const mode = id(action.targetVariableModeID);
    const collection = group && collections.get(group);
    if (!group || !collection) return "A coleção de variáveis não foi encontrada.";
    if (!mode || !collection.modes.some((item) => item.modeId === mode)) return "O modo não foi encontrado nesta coleção.";
    return { group, mode };
  }
  return { find, targetMode, read, valueInMode, evaluate };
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

/** One interaction is atomic. An invalid test must never accidentally select Else. */
export function executeActions(doc: Components, link: PrototypeLink, previous?: LocalState,
  inherited: Record<string, string> = {}) {
  const state = { values: { ...previous?.values }, modes: { ...previous?.modes } };
  const { find, targetMode, evaluate } = environment(doc, state);
  const scope: Scope = { modes: inherited, steps: 512 };
  let changed = false;
  const navigations: PrototypeLink[] = [];
  function run(items: unknown[], depth: number): boolean {
    if (depth > 16 || items.length > 128) return false;
    for (const raw of items) {
      if (--scope.steps < 0) return false;
      const action = object(raw);
      switch (action.connectionType) {
        case "SET_VARIABLE": {
          const variable = find(targetVariable(action));
          const value = evaluate(action.targetVariableData ?? action.targetVariableValue, scope);
          if (!variable || value === undefined || !matches(variable, value)) return false;
          state.values[variable.id] = value;
          changed = true;
          break;
        }
        case "SET_VARIABLE_MODE": {
          const target = targetMode(action);
          if (typeof target === "string") return false;
          state.modes[target.group] = target.mode;
          changed = true;
          break;
        }
        case "CONDITIONAL": {
          const branches = list(action.conditionalActions);
          if (!branches.length || branches.length > 128) return false;
          for (const [i, rawBranch] of branches.entries()) {
            const branch = object(rawBranch);
            const condition = branch.condition ?? list(action.conditions)[i];
            const test = condition == null && i === branches.length - 1 ? true : evaluate(condition, scope);
            if (typeof test !== "boolean") return false;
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
          if (!navigation.destinationId || !["NAVIGATE", "SWAP_STATE", "OVERLAY", "SWAP", "SCROLL_TO"].includes(navigation.action)) return false;
          navigations.push(navigation);
          break;
        }
        default: return false;
      }
    }
    return true;
  }
  if (!run(list(object(link.source).actions), 0)) return;
  return { state: changed ? state : previous, navigations };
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
  return expression ?? (properties && { expressionValue: { expressionFunction: "RESOLVE_VARIANT", expressionArguments: [properties] } });
}

/** The variant that the variables of a bound instance ask for, starting from `symbol`. Without one, the instance keeps what it has. */
function variantAsked({ evaluate }: Environment, node: FigNode, modes: Record<string, string>, symbol?: string | null): string | undefined {
  const query = variantBinding(node);
  const variant = symbol && query ? evaluate(query, { modes, steps: 512, symbol }) : undefined;
  return typeof variant === "string" ? variant : undefined;
}

/** Whether a swap changes what the variables of the instance choose: some properties or, without `RESOLVE_VARIANT`, the whole variant. */
export function swapsBound(doc: Components, node: FigNode, from: string, to: string): boolean {
  const keysOf = (raw: unknown, depth = 0): string[] => {
    const { expressionFunction: op, expressionArguments } = object(object(object(raw).value ?? raw).expressionValue);
    const args = list(expressionArguments);
    if (op === "RESOLVE_VARIANT") return variantQuery(args).properties.map(([key]) => key);
    return depth > 24 ? [] : args.flatMap((arg) => keysOf(arg, depth + 1));
  };
  const query = variantBinding(node);
  const keys = keysOf(query);
  return !!query && (!keys.length || variantsDiffer(doc, from, to, keys));
}

export interface BoundVariant {
  hostId: string;
  /** What the variables write below the gestures, when they ask for another variant than before. */
  next?: string;
  /** The same for the variant of a gesture. An instance keeps its variant if the variables ask for one that does not exist. */
  follow: (variant?: string) => string | undefined;
}

/** The variant below the gestures of an instance, and whether one of them chose the bound property. */
export type Gestures = Map<string, { below: string; chose: boolean }>;

/** What changing the variables from `was` to `now` does to each bound instance on a screen. */
export function boundVariants(root: FigNode, doc: Components, was: LocalState | undefined, now: LocalState, gestures: Gestures): BoundVariant[] {
  const [before, after] = [was ?? UNTOUCHED, now].map((state) => environment(doc, state));
  function visit(node: FigNode, inherited: Record<string, string>): BoundVariant[] {
    const modes = node.activeModes ? { ...inherited, ...node.activeModes } : inherited;
    const shown = node.instanceRef?.symbolId ?? undefined;
    const gesture = gestures.get(node.id);
    const follow = (variant?: string) => {
      const asked = variantAsked(after, node, modes, variant);
      return asked === variantAsked(before, node, modes, variant) ? undefined : asked ?? variant;
    };
    const stays = gesture?.chose || (follow(shown) ?? shown) === shown;
    // The layers of a variant that leaves go with it.
    const inside = stays ? node.children.flatMap((child) => visit(child, modes)) : [];
    return node.variableBindings ? [{ hostId: node.id, next: follow(gesture?.below ?? shown), follow }, ...inside] : inside;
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
  const { find, read } = current;
  let untouched: Environment | undefined;
  /** The ID holds while the layer has the name that came with it, because the editor only changes the name. */
  const refOf = (binding: unknown, name?: string | null) => {
    if (!name || typeof binding !== "string") return name ?? undefined;
    const known = find(binding);
    return known && known.name !== name ? name : binding;
  };
  /** The saved variant stays until the variables ask for another one than they do in the file. */
  function inBoundVariant(node: FigNode, modes: Record<string, string>): FigNode {
    const variant = Object.hasOwn(variants, node.id) ? undefined : variantAsked(current, node, modes, node.instanceRef?.symbolId);
    if (!variant || variant === variantAsked(untouched ??= environment(doc, UNTOUCHED), node, modes, node.instanceRef?.symbolId)) return node;
    return materialize(node, doc, { ...variants, [node.id]: variant });
  }
  function visit(source: FigNode, inherited: Record<string, string>): FigNode {
    const modes = source.activeModes ? { ...inherited, ...source.activeModes } : inherited;
    const node = inBoundVariant(source, modes);
    const children = node.children.map((child) => visit(child, modes));
    const bindings = node.variableBindings ?? {};
    const names = Object.entries(node.boundVariables ?? {});
    // Most layers have no variables, and the ones that stay the same keep their measures.
    if (!names.length && bindings.fontWeight === undefined && ![...node.fills ?? [], ...node.strokes ?? []].some((p) => p.boundVariable)) {
      return children.every((child, i) => child === node.children[i]) ? node : { ...node, children };
    }
    const refs = new Map(names.map(([field, name]) => [field.replace(/_/g, "").toLowerCase(), refOf(bindings[field], name)]));
    if (typeof bindings.fontWeight === "string") refs.set("fontweight", bindings.fontWeight);
    const value = (field: string) => read(refs.get(field), modes);
    const number = (field: string, min: number) => {
      const found = value(field);
      return finite(found) ? Math.max(min, found) : undefined;
    };
    const paint = (list: string, field: string) => (p: Paint, index: number) => {
      const color = colorOf(read(refOf(bindings[`${list}/${index}`], p.boundVariable) ?? refs.get(field), modes));
      return color ? { ...p, color } : p;
    };
    const next = { ...node, fills: (node.fills ?? []).map(paint("fills", "fill")), strokes: (node.strokes ?? []).map(paint("strokes", "stroke")), children };
    const visible = value("visible");
    if (typeof visible === "boolean") next.visible = visible;
    const opacity = number("opacity", 0);
    if (opacity !== undefined) next.opacity = Math.min(1, opacity);
    next.width = number("width", 1) ?? next.width;
    next.height = number("height", 1) ?? next.height;
    next.strokeWeight = number("strokeweight", 0) ?? next.strokeWeight;
    const radius = number("cornerradius", 0);
    if (radius !== undefined) Object.assign(next, { cornerRadius: radius, cornerRadii: null });
    const corners = ["topleft", "topright", "bottomright", "bottomleft"].map((corner) => number(`rectangle${corner}cornerradius`, 0));
    if (corners.some((corner) => corner !== undefined)) {
      next.cornerRadii = corners.map((corner, i) => corner ?? next.cornerRadii?.[i] ?? next.cornerRadius) as FigNode["cornerRadii"];
    }
    const layout = next.autoLayout;
    if (layout) {
      next.autoLayout = {
        ...layout, spacing: number("itemspacing", 0) ?? layout.spacing,
        paddingTop: number("paddingtop", 0) ?? layout.paddingTop, paddingRight: number("paddingright", 0) ?? layout.paddingRight,
        paddingBottom: number("paddingbottom", 0) ?? layout.paddingBottom, paddingLeft: number("paddingleft", 0) ?? layout.paddingLeft,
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
      const fontSize = number("fontsize", 1);
      if (fontSize !== undefined) {
        edits.fontSize = fontSize;
        if (text.lineHeightRatio != null) edits.lineHeight = Math.round(text.lineHeightRatio * fontSize * 100) / 100;
        if (text.letterSpacingRatio != null) edits.letterSpacing = Math.round(text.letterSpacingRatio * fontSize * 100) / 100;
      }
      const fontWeight = number("fontweight", 1);
      if (fontWeight !== undefined) edits.fontWeight = Math.min(1000, fontWeight);
      const lineHeight = number("lineheight", 0);
      if (lineHeight !== undefined) Object.assign(edits, { lineHeight, lineHeightRatio: undefined });
      const letterSpacing = value("letterspacing");
      if (finite(letterSpacing)) Object.assign(edits, { letterSpacing, letterSpacingRatio: undefined });
      if (Object.keys(edits).length) next.text = { ...text, ...edits };
    }
    return next;
  }
  return visit(root, {});
}
