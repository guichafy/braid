import type { ReactNode } from "react";
import type { FigNode } from "../types";
import type { controlVariables, ControlVariable } from "../lib/prototypeState";
import { rgbaToCss } from "../canvas/DomSvgRenderer";

export type ControlValue = string | number | boolean;
export type PlayableLayer = { label: string; control?: ReactNode };

const keys = ["switch", "checkbox", "slider", "tabs", "input", "textarea", "select"] as const;
type Kind = typeof keys[number];
/** The type of the variable that each control can read and write. */
const TYPES: Record<Kind, string> = {
  switch: "BOOLEAN", checkbox: "BOOLEAN", slider: "FLOAT", tabs: "STRING", input: "STRING", textarea: "STRING", select: "STRING",
};
/** The property of the library component that says the same as the control. */
const PROPERTIES: Partial<Record<Kind, string>> = { switch: "checked", checkbox: "checked", tabs: "activeTab" };
const ACTIVE_TABS = ["first", "second", "third"];

export interface ControlState {
  /** Controls without a variable keep their value here. */
  values: Record<string, ControlValue>;
  setValue: (id: string, value: ControlValue) => void;
  variableOf: ReturnType<typeof controlVariables>;
  setVariable: (id: string, value: ControlValue, modes: Record<string, string>) => void;
}

function parts(node: FigNode) {
  return (node.instanceRef?.componentKey || node.componentKey || "").toLowerCase().split("/");
}

/** Only allow known library controls. Never mount source code from a project into the Studio. */
export function controlKind(node: FigNode): Kind | undefined {
  if (!node.instanceRef && node.nodeType !== "INSTANCE") return;
  const [key] = parts(node);
  return keys.find((name) => key === `shadcn:${name}`);
}

function texts(node: FigNode): FigNode[] {
  if (!node.visible) return [];
  return node.text ? [node] : node.children.flatMap(texts);
}

export function addControls(layers: Map<string, PlayableLayer>, node: FigNode, state: ControlState, inherited: Record<string, string> = {}) {
  if (!node.visible) return;
  const modes = node.activeModes ? { ...inherited, ...node.activeModes } : inherited;
  const kind = node.liveControl && controlKind(node);
  if (kind) {
    const hasText = kind === "input" || kind === "textarea" || kind === "select";
    const variable = state.variableOf(node, { type: TYPES[kind], property: PROPERTIES[kind], label: hasText ? texts(node)[0] : undefined, modes });
    layers.set(node.id, { label: node.name, control: <Control node={node} kind={kind} variable={variable}
      value={variable ? variable.value : state.values[node.id]}
      change={(next) => (variable ? state.setVariable(variable.id, next, modes) : state.setValue(node.id, next))} /> });
    return;
  }
  for (const child of node.children) addControls(layers, child, state, modes);
}

function Control({ node, kind, variable, value, change }: {
  node: FigNode; kind: Kind; variable?: ControlVariable; value?: ControlValue; change: (value: ControlValue) => void;
}) {
  const [, variant, flag] = parts(node);
  const props = node.variantProperties ?? {};
  const disabled = (props.disabled ?? flag) === "true" || (props.state ?? variant) === "disabled";
  const labels = texts(node);
  const ink = labels[0]?.fills.find((paint) => paint.visible && paint.color)?.color;
  const foreground = ink ? rgbaToCss(ink) : "#475569";
  // A bound text follows the value, so what it said at the start is the placeholder.
  const label = (variable?.by === "text" ? String(variable.initial ?? "") : labels[0]?.text?.characters) || node.name;
  const style = { color: foreground, fontSize: labels[0]?.text?.fontSize ?? 14, lineHeight: 1.2 };
  const accessibleName = node.name.includes("=") ? (kind === "tabs" ? "Abas" : label.split("|")[0].trim()) : node.name;
  const shared = { "aria-label": accessibleName, disabled, style };
  const field = "h-full w-full select-text rounded-[inherit] bg-transparent px-3 outline-offset-[-3px] focus-visible:outline-2 focus-visible:outline-blue-500";
  if (kind === "switch" || kind === "checkbox") {
    const checked = value === undefined ? (props.checked ?? variant) === "true" : value === true;
    const toggle = kind === "switch";
    return <label style={style} className="flex h-full w-full cursor-pointer items-center gap-2 rounded-sm focus-within:outline-2 focus-within:outline-blue-500">
      <input type="checkbox" role={toggle ? "switch" : undefined} disabled={disabled} checked={checked}
        onChange={(e) => change(e.target.checked)}
        className={toggle ? "h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-slate-300 p-0.5 before:block before:size-4 before:rounded-full before:bg-white checked:bg-blue-600 checked:before:translate-x-4" : "size-4 shrink-0 accent-blue-600"} />
      <span className="truncate">{label}</span>
    </label>;
  }
  if (kind === "slider") {
    return <input {...shared} className="h-full w-full accent-blue-600" type="range" min={0} max={100}
      value={Number(value ?? 50)} onChange={(e) => change(e.target.valueAsNumber)} />;
  }
  if (kind === "tabs") {
    const labelsText = labels.map((item) => item.text!.characters);
    const tabs = labelsText.length > 1 ? labelsText : ["Visão geral", "Análises", "Relatórios"];
    const names = variable?.by === "variant" ? tabs.map((tab, i) => ACTIVE_TABS[i] ?? tab) : tabs;
    const found = variable ? names.indexOf(String(value)) : Number(value ?? -1);
    const active = found >= 0 ? found : (props.activeTab ?? variant) === "second" ? 1 : 0;
    const choose = (i: number) => change(variable ? names[i] : i);
    return <div role="tablist" aria-label={accessibleName} style={style} className="flex h-full w-full gap-1 p-1">
      {tabs.map((tab, i) => <button key={i} type="button" role="tab" disabled={disabled} tabIndex={active === i ? 0 : -1}
        aria-selected={active === i} className="min-w-0 flex-1 truncate rounded-md px-1 aria-selected:bg-white aria-selected:text-slate-900 aria-selected:shadow-sm focus-visible:outline-2 focus-visible:outline-blue-500"
        onClick={() => choose(i)} onKeyDown={(e) => {
          const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1
            : e.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length : e.key === "ArrowRight" ? (i + 1) % tabs.length : null;
          if (next === null) return;
          e.preventDefault();
          choose(next);
          e.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
        }}>{tab}</button>)}
    </div>;
  }
  if (kind === "select") {
    const [placeholder, ...options] = label.split("|").map((item) => item.trim()).filter(Boolean);
    const chosen = variable?.by === "text" && value === variable.initial ? "" : String(value ?? "");
    const known = options.length ? options : ["Opção 1", "Opção 2", "Opção 3"];
    return <select {...shared} className={field} value={chosen} onChange={(e) => change(e.target.value)}>
      <option value="" disabled>{placeholder}</option>
      {(chosen && !known.includes(chosen) ? [...known, chosen] : known).map((option, i) => <option key={i}>{option}</option>)}
    </select>;
  }
  return kind === "textarea"
    ? <textarea {...shared} className={field + " resize-none py-2"} placeholder={label} value={String(value ?? "")} onChange={(e) => change(e.target.value)} />
    : <input {...shared} className={field} placeholder={label} value={String(value ?? "")} onChange={(e) => change(e.target.value)} />;
}
