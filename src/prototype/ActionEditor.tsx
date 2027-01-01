import { useRef } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { ColorInput, DraftInput, Labeled, field, smallButton } from "./fields";
import { supportsEasing, usesSmartAnimate } from "./motion";
import { transitionScroll } from "./usePlaybackScroll";
import { BACK, CLOSE, NAVIGATE, OVERLAY, SCROLL_TO, SWAP, SWAP_OVERLAY, actionName, keepsState, optionsOf, withOptions } from "../lib/prototype";
import { CONDITIONAL, MAX_ACTIONS, MAX_COMPARISONS, MAX_DEPTH, SET_MODE, SET_VARIABLE, branchesOf, comparatorsOf, describe, move, newComparison, operationsOf, readAssignment, readCondition, startingValue, variableOf, viewOf, withAssignment, withBranch, withCondition, withMode, withNavigation, withOtherwise, type Assignment, type Comparison, type Condition, type Operand } from "../lib/prototypeActions";
import { id, targetVariable, type Kiwi } from "../lib/prototypeState";
import type { FigNode, ParsedFigDocument, PrototypeLink, RawFigmaVariable, VariableCollection } from "../types";

/** What the actions of one layer can use. */
export interface ActionContext {
  doc: ParsedFigDocument;
  targets: FigNode[];
  scroll: FigNode[];
  variants: FigNode[];
  /** Variants already there. Swapping to one of them would do nothing. */
  inPlace: Set<string | null | undefined>;
  variables: RawFigmaVariable[];
  collections: VariableCollection[];
}
/** `live` marks the steps of a gesture that is still going on. */
type Change<T> = (value: T, live?: boolean) => void;

const SIDES = [["RIGHT", "da direita", "à direita"], ["LEFT", "da esquerda", "à esquerda"], ["TOP", "de cima", "para cima"], ["BOTTOM", "de baixo", "para baixo"]];
const TRANSITIONS: [string, string][] = [
  ["INSTANT_TRANSITION", "Instantânea"],
  ["DISSOLVE", "Dissolver"],
  ["SMART_ANIMATE", "Smart Animate"],
  ...[["MOVE", "Entrar"], ["PUSH", "Empurrar"], ["SLIDE", "Deslizar"]].flatMap(([kind, label]) =>
    SIDES.map(([side, from]): [string, string] => [`${kind}_FROM_${side}`, `${label} ${from}`])),
  ...[["MOVE", "Sair"], ["SLIDE", "Deslizar"]].flatMap(([kind, label]) =>
    SIDES.map(([side, , to]): [string, string] => [`${kind}_OUT_TO_${side}`, `${label} ${to}`])),
];
const EASINGS: [string, string][] = [
  ["OUT_CUBIC", "Desacelerar"],
  ["IN_CUBIC", "Acelerar"],
  ["INOUT_CUBIC", "Acelerar e desacelerar"],
  ["LINEAR", "Linear"],
  ["IN_BACK_CUBIC", "Antecipar"],
  ["OUT_BACK_CUBIC", "Ultrapassar"],
  ["INOUT_BACK_CUBIC", "Antecipar e ultrapassar"],
  ["SPRING", "Mola"],
  ["GENTLE_SPRING", "Mola suave"],
  ["SPRING_PRESET_ONE", "Mola rápida"],
  ["SPRING_PRESET_TWO", "Mola saltitante"],
  ["SPRING_PRESET_THREE", "Mola lenta"],
  ["HOLD", "Manter até o fim"],
];
const NAVIGATIONS = [NAVIGATE, BACK, OVERLAY, SWAP_OVERLAY, CLOSE, SCROLL_TO, SWAP];
const COMPARATORS: Record<string, string> = {
  EQUALS: "é igual a", NOT_EQUAL: "é diferente de", LESS_THAN: "é menor que", LESS_THAN_OR_EQUAL: "é menor ou igual a",
  GREATER_THAN: "é maior que", GREATER_THAN_OR_EQUAL: "é maior ou igual a",
};
const iconButton = "shrink-0 rounded p-1 text-muted hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";

function destinationsFor({ targets, scroll, variants, inPlace }: ActionContext, action: string, current: string | null): FigNode[] {
  if (action === BACK || action === CLOSE) return [];
  if (action === SWAP) return variants.filter((item) => !inPlace.has(item.id) || item.id === current);
  return action === SCROLL_TO ? scroll : targets;
}

export function isMissing(context: ActionContext, { action, destinationId }: PrototypeLink): boolean {
  return NAVIGATIONS.includes(action) && !!destinationId
    && !destinationsFor(context, action, destinationId).some((item) => item.id === destinationId);
}

/** The actions of a link or of a branch, in the order they run. */
export function ActionList({ link, actions, depth = 0, blocked = "", context, onChange, onNavigate }: {
  link: PrototypeLink;
  actions: Kiwi[];
  depth?: number;
  /** Why this list cannot have another action. */
  blocked?: string;
  context: ActionContext;
  onChange: Change<Kiwi[]>;
  /** For a link that only opens, closes or scrolls. Rust writes the fields of the link in its action. */
  onNavigate?: (change: Partial<PrototypeLink>) => void;
}) {
  const items = useRef<HTMLOListElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const alone = !depth && actions.length === 1;
  const reason = blocked || (actions.length >= MAX_ACTIONS ? `Cada lista aceita até ${MAX_ACTIONS} ações.` : "");
  const moveBy = (index: number, by: number) => {
    onChange(move(actions, index, by));
    // The buttons stay in place, so the focus follows the action. At an end of the list only the other button works.
    const place = index + by;
    const [up, down] = items.current!.children[place].querySelectorAll<HTMLButtonElement>("button");
    (place === 0 ? down : place === actions.length - 1 ? up : by < 0 ? up : down).focus();
  };
  const remove = (index: number) => {
    onChange(actions.filter((_, i) => i !== index));
    // The button stays for the next action. Without one, the focus goes to the action before or, when it has no buttons, to the end.
    const last = actions.length - 1;
    if (last <= (depth ? 0 : 1)) add.current!.focus();
    else if (index === last) items.current!.children[last - 1].querySelectorAll<HTMLButtonElement>("button")[2].focus();
  };
  return (
    <>
      <ol ref={items} className="space-y-2">
        {actions.map((action, index) => (
          <li key={index}>
            <fieldset aria-label={alone ? undefined : `Ação ${index + 1}`} className={alone ? "space-y-2" : "space-y-2 border-l-2 border-line pl-2"}>
              {!alone && (
                <div className="flex items-center">
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-muted">Ação {index + 1}</span>
                  <button type="button" className={iconButton} disabled={!index} aria-label="Mover para cima" title="Mover para cima"
                    onClick={() => moveBy(index, -1)}><ArrowUp size={12} aria-hidden="true" /></button>
                  <button type="button" className={iconButton} disabled={index === actions.length - 1} aria-label="Mover para baixo" title="Mover para baixo"
                    onClick={() => moveBy(index, 1)}><ArrowDown size={12} aria-hidden="true" /></button>
                  <button type="button" className={iconButton} aria-label="Remover ação" title="Remover ação"
                    onClick={() => remove(index)}><Trash2 size={12} aria-hidden="true" /></button>
                </div>
              )}
              <ActionFields link={link} action={action} depth={depth} context={context} onNavigate={onNavigate}
                onChange={(next, live) => onChange(actions.map((item, i) => (i === index ? next : item)), live)} />
            </fieldset>
          </li>
        ))}
      </ol>
      <button ref={add} type="button" className={`${smallButton} w-full`} disabled={!!reason} onClick={() => onChange([...actions, context.targets.length
        ? withNavigation({}, { action: NAVIGATE, destinationId: context.targets[0].id }) : { connectionType: BACK }])}>
        <Plus size={13} aria-hidden="true" /> Adicionar ação
      </button>
      {reason && <p className="text-[11px] text-muted">{reason}</p>}
    </>
  );
}

function ActionFields({ link, action, depth, context, onChange, onNavigate }: {
  link: PrototypeLink;
  action: Kiwi;
  depth: number;
  context: ActionContext;
  onChange: Change<Kiwi>;
  onNavigate?: (change: Partial<PrototypeLink>) => void;
}) {
  const { variables, collections } = context;
  const comparable = variables.filter((variable) => comparatorsOf(variable).length > 0);
  const view = onNavigate ? link : viewOf(link, action);
  const navigate = onNavigate ?? ((change) => onChange(withNavigation(action, change)));
  const kind = view.action;
  const blocked: Record<string, string> = {
    [SET_VARIABLE]: variables.length ? "" : "o arquivo não tem variáveis",
    [SET_MODE]: collections.length ? "" : "o arquivo não tem coleções de variáveis",
    [CONDITIONAL]: !variables.length ? "o arquivo não tem variáveis" : !comparable.length ? "nenhuma variável do arquivo pode ser comparada" : depth >= MAX_DEPTH ? `limite de ${MAX_DEPTH} condições` : "",
  };
  if (!NAVIGATIONS.includes(kind) && !(kind in blocked)) return <Preserved text={actionName(kind)} />;

  const choose = (next: string) => {
    if (next === SET_VARIABLE) {
      onChange(withAssignment({}, { variable: variables[0], operation: "SET", operand: { value: startingValue(variables[0]) } }));
    } else if (next === SET_MODE) {
      const [{ id: collectionId, modes, defaultModeId }] = collections;
      onChange(withMode({}, collectionId, (modes.find((mode) => mode.modeId !== defaultModeId) ?? modes[0]).modeId));
    } else if (next === CONDITIONAL) {
      const condition = withCondition({ joiner: "AND", comparisons: [newComparison(comparable[0])] });
      onChange({ connectionType: CONDITIONAL, conditionalActions: [{ condition, actions: [] }] });
    } else {
      const options = destinationsFor(context, next, view.destinationId);
      const first = options.find((item) => item.id === view.destinationId) ?? options[0];
      const incompatible = !transitionsFor(next).some(([value]) => value === view.transition);
      navigate({ action: next, destinationId: first?.id ?? null, ...(incompatible && { transition: "INSTANT_TRANSITION" }) });
    }
  };
  return (
    <>
      <Labeled label="Ação">
        <select className={field} value={kind} onChange={(event) => choose(event.target.value)}>
          {NAVIGATIONS.map((item) => (item === kind || item === BACK || item === CLOSE || destinationsFor(context, item, view.destinationId).length > 0)
            && <option key={item} value={item}>{actionName(item)}</option>)}
          {Object.entries(blocked).map(([item, reason]) => (
            <option key={item} value={item} disabled={!!reason && item !== kind}>{actionName(item)}{reason && ` (${reason})`}</option>
          ))}
        </select>
      </Labeled>
      {kind === SET_VARIABLE ? <AssignmentFields action={action} context={context} onChange={onChange} />
        : kind === SET_MODE ? <ModeFields action={action} context={context} onChange={onChange} />
          : kind === CONDITIONAL ? <ConditionalFields link={link} action={action} depth={depth} context={context} onChange={onChange} />
            : <NavigationFields link={view} context={context} onEdit={navigate} />}
    </>
  );
}

function Preserved({ text }: { text: string }) {
  return (
    <p className="leading-relaxed text-body">
      <strong className="break-words font-semibold">{text}</strong>
      <br />
      <span className="text-muted">Criada no Figma. Fica preservada no arquivo.</span>
    </p>
  );
}

const transitionsFor = (action: string) => action === SWAP ? TRANSITIONS.slice(0, 3)
  : action === NAVIGATE ? TRANSITIONS : TRANSITIONS.filter(([value]) => value !== "SMART_ANIMATE");

function NavigationFields({ link, context, onEdit }: {
  link: PrototypeLink;
  context: ActionContext;
  onEdit: (change: Partial<PrototypeLink>) => void;
}) {
  const swaps = link.action === SWAP;
  const scrolls = link.action === SCROLL_TO;
  const destinations = destinationsFor(context, link.action, link.destinationId);
  const missing = isMissing(context, link);
  const options = optionsOf(link);
  const transitions = transitionsFor(link.action);
  const known = transitions.some(([value]) => value === link.transition);
  const knownEasing = EASINGS.some(([value]) => value === link.easing);
  return (
    <>
      {link.action !== BACK && link.action !== CLOSE && (
        <>
          <Labeled label={swaps ? "Variante" : "Destino"}>
            <select className={field} value={missing ? "" : link.destinationId ?? ""}
              onChange={(event) => onEdit({ destinationId: event.target.value })}>
              {(missing || !link.destinationId) && <option value="" disabled>{swaps ? "Escolha uma variante" : scrolls ? "Escolha uma camada" : "Escolha uma tela"}</option>}
              {destinations.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
            </select>
          </Labeled>
          {missing && (
            <p role="alert" className="text-danger">
              {swaps ? "A variante de destino não está neste componente. Escolha outra."
                : scrolls ? "A camada de destino não está nesta tela. Escolha outra." : "A tela de destino foi excluída. Escolha outra."}
            </p>
          )}
        </>
      )}
      {link.action === NAVIGATE && (
        <Labeled label="Rolagem da tela que abre">
          <select className={field} value={transitionScroll({ from: "", link, reverse: false })} onChange={(event) => onEdit(withOptions(link, {
            transitionPreserveScroll: event.target.value === "keep", transitionResetScrollPosition: event.target.value === "top" && keepsState(link),
          }))}>
            {keepsState(link) ? <option value="last">Continuar de onde parou</option> : <option value="keep">Manter a posição desta tela</option>}
            <option value="top">Começar no topo</option>
          </select>
        </Labeled>
      )}
      {scrolls && (
        <OffsetInput value={options.extraScrollOffset} onCommit={(extraScrollOffset) => onEdit(withOptions(link, { extraScrollOffset }))} />
      )}
      {(link.action === OVERLAY || link.action === SWAP_OVERLAY)
        && context.targets.find((item) => item.id === link.destinationId)?.overlayPositionType === "MANUAL" && (
        <OffsetInput value={options.overlayRelativePosition} hint="A partir da camada que abre o overlay."
          onCommit={(overlayRelativePosition) => onEdit(withOptions(link, { overlayRelativePosition }))} />
      )}
      {link.action !== BACK && !scrolls && (
        <>
          <Labeled label="Transição">
            <select className={field} value={link.transition} onChange={(event) => onEdit({ transition: event.target.value })}>
              {!known && (
                <option value={link.transition}>
                  {usesSmartAnimate(link) ? "Smart Animate (Figma)" : "Transição do Figma (reproduz como Dissolver)"}
                </option>
              )}
              {transitions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </Labeled>
          {link.transition !== "INSTANT_TRANSITION" && (
            <div className="grid grid-cols-2 gap-2">
              <Labeled label="Duração (ms)">
                <DraftInput type="number" min={0} max={10000} step={50} value={String(link.durationMs)}
                  onCommit={(value) => onEdit({ durationMs: Math.min(10000, Math.max(0, Number(value) || 0)) })} />
              </Labeled>
              <Labeled label="Ritmo">
                <select className={field} value={link.easing} onChange={(event) => onEdit({ easing: event.target.value })}>
                  {!knownEasing && <option value={link.easing}>{supportsEasing(link) ? "Curva do Figma" : "Curva do Figma (reproduz como Desacelerar)"}</option>}
                  {EASINGS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </Labeled>
            </div>
          )}
        </>
      )}
    </>
  );
}

/** Variables grouped by collection, because their names can repeat. */
function VariableOptions({ variables }: { variables: RawFigmaVariable[] }) {
  return [...new Set(variables.map((variable) => variable.collectionId))].map((collectionId) => {
    const group = variables.filter((variable) => variable.collectionId === collectionId);
    return (
      <optgroup key={collectionId} label={group[0].collectionName || "Sem coleção"}>
        {group.map((variable) => <option key={variable.id} value={variable.id}>{variable.name}</option>)}
      </optgroup>
    );
  });
}

function VariableSelect({ variable, variables, onChoose }: {
  variable: RawFigmaVariable;
  variables: RawFigmaVariable[];
  onChoose: (variable: RawFigmaVariable) => void;
}) {
  return (
    <Labeled label="Variável">
      <select className={field} value={variable.id} onChange={(event) => onChoose(variables.find((item) => item.id === event.target.value)!)}>
        {!variables.includes(variable) && <option value={variable.id}>{variable.name} (biblioteca)</option>}
        <VariableOptions variables={variables} />
      </select>
    </Labeled>
  );
}

const MAX_NUMBER = 1_000_000_000;

function OperandFields({ variable, operand, context, onChange }: {
  variable: RawFigmaVariable;
  operand: Operand;
  context: ActionContext;
  onChange: Change<Operand>;
}) {
  const others = context.variables.filter((item) => item.valueType === variable.valueType);
  const chosen = "variable" in operand ? variableOf(context.doc, operand.variable) : undefined;
  return (
    <div className="grid grid-cols-2 gap-2">
      <Labeled label="Valor">
        <select className={field} value={chosen?.id ?? ""}
          onChange={(event) => onChange(event.target.value ? { variable: event.target.value } : { value: startingValue(variable) })}>
          <option value="">Valor fixo</option>
          {chosen && !others.includes(chosen) && <option value={chosen.id}>{chosen.name} (biblioteca)</option>}
          <VariableOptions variables={others} />
        </select>
      </Labeled>
      {"value" in operand && (
        <Labeled label="Valor fixo">
          {typeof operand.value === "boolean" ? (
            <select className={field} value={String(operand.value)} onChange={(event) => onChange({ value: event.target.value === "true" })}>
              <option value="true">Verdadeiro</option>
              <option value="false">Falso</option>
            </select>
          ) : typeof operand.value === "number" ? (
            <DraftInput type="number" step="any" min={-MAX_NUMBER} max={MAX_NUMBER} value={String(operand.value)}
              onCommit={(value) => onChange({ value: Number(value) })} />
          ) : typeof operand.value === "string" ? (
            <DraftInput verbatim maxLength={16384} value={operand.value} onCommit={(value) => onChange({ value })} />
          ) : (
            <ColorInput color={operand.value} onChange={(value, live) => onChange({ value }, live)} />
          )}
        </Labeled>
      )}
    </div>
  );
}

function AssignmentFields({ action, context, onChange }: { action: Kiwi; context: ActionContext; onChange: Change<Kiwi> }) {
  const { doc, variables } = context;
  const assignment = readAssignment(doc, action);
  if (!assignment) {
    const name = variableOf(doc, targetVariable(action))?.name ?? "variável não encontrada";
    return <Preserved text={`${name} = ${describe(doc, action.targetVariableData ?? action.targetVariableValue)}`} />;
  }
  const { variable, operation, operand } = assignment;
  const edit = (change: Partial<Assignment>, live?: boolean) => onChange(withAssignment(action, { ...assignment, ...change }), live);
  const names = { SET: "Definir como", ADDITION: variable.valueType === "STRING" ? "Juntar ao fim" : "Somar", SUBTRACTION: "Subtrair" };
  return (
    <>
      <VariableSelect variable={variable} variables={variables} onChoose={(next) => edit({ variable: next,
        ...(next.valueType !== variable.valueType && { operation: "SET", operand: { value: startingValue(next) } }) })} />
      {operationsOf(variable).length > 1 && (
        <Labeled label="Operação">
          <select className={field} value={operation} onChange={(event) => edit({ operation: event.target.value as Assignment["operation"] })}>
            {operationsOf(variable).map((item) => <option key={item} value={item}>{names[item]}</option>)}
          </select>
        </Labeled>
      )}
      <OperandFields variable={variable} operand={operand} context={context} onChange={(next, live) => edit({ operand: next }, live)} />
    </>
  );
}

function ModeFields({ action, context: { doc, collections }, onChange }: { action: Kiwi; context: ActionContext; onChange: Change<Kiwi> }) {
  const collectionId = id(action.targetVariableSetID);
  const modeId = id(action.targetVariableModeID);
  const collection = collections.find((item) => item.id === collectionId);
  const outside = collection ? undefined : doc.variableCollections?.find((item) => item.id === collectionId);
  const modes = (collection ?? outside)?.modes ?? [];
  return (
    <>
      <Labeled label="Coleção">
        <select className={field} value={collection || outside ? collectionId : ""} onChange={(event) => {
          const next = collections.find((item) => item.id === event.target.value)!;
          onChange(withMode(action, next.id, next.modes[0].modeId));
        }}>
          {outside && <option value={outside.id}>{outside.name} (biblioteca)</option>}
          {!collection && !outside && <option value="" disabled>Escolha uma coleção</option>}
          {collections.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Labeled>
      {modes.length > 0 && (
        <Labeled label="Modo">
          <select className={field} value={modes.some((mode) => mode.modeId === modeId) ? modeId : ""}
            onChange={(event) => onChange(withMode(action, collectionId!, event.target.value))}>
            {!modes.some((mode) => mode.modeId === modeId) && <option value="" disabled>Escolha um modo</option>}
            {modes.map((mode) => <option key={mode.modeId} value={mode.modeId}>{mode.name}</option>)}
          </select>
        </Labeled>
      )}
    </>
  );
}

function ConditionalFields({ link, action, depth, context, onChange }: {
  link: PrototypeLink;
  action: Kiwi;
  depth: number;
  context: ActionContext;
  onChange: Change<Kiwi>;
}) {
  const branches = branchesOf(action);
  const otherwise = branches.at(-1)?.condition == null ? branches.pop() : undefined;
  const list = (label: string, actions: Kiwi[], save: Change<Kiwi[]>) => (
    <div role="group" aria-label={label} className="space-y-2">
      <h4 className="text-[11px] font-semibold text-body">{label}</h4>
      <ActionList link={link} actions={actions} depth={depth + 1} context={context} onChange={save} />
    </div>
  );
  return (
    <>
      {branches.map(({ condition, actions }, index) => {
        const label = index ? "Senão, se" : "Se";
        const known = readCondition(context.doc, condition);
        return (
          <div key={index} className="space-y-2">
            <div role="group" aria-label={label} className="space-y-2">
              <h4 className="text-[11px] font-semibold text-body">{label}</h4>
              {known ? <ConditionFields condition={known} context={context}
                onChange={(next) => onChange(withBranch(action, index, { condition: withCondition(next) }))} />
                : <Preserved text={describe(context.doc, condition)} />}
            </div>
            {list("Então", actions, (next, live) => onChange(withBranch(action, index, { actions: next }), live))}
          </div>
        );
      })}
      {list("Senão", otherwise?.actions ?? [], (next, live) => onChange(withOtherwise(action, next), live))}
    </>
  );
}

function ConditionFields({ condition, context, onChange }: { condition: Condition; context: ActionContext; onChange: (condition: Condition) => void }) {
  const { joiner, comparisons } = condition;
  const variables = context.variables.filter((variable) => comparatorsOf(variable).length > 0);
  const replace = (index: number, change: Partial<Comparison>) =>
    onChange({ joiner, comparisons: comparisons.map((item, i) => (i === index ? { ...item, ...change } : item)) });
  const full = comparisons.length >= MAX_COMPARISONS;
  return (
    <>
      {comparisons.length > 1 && (
        <Labeled label="Juntar comparações com">
          <select className={field} value={joiner} onChange={(event) => onChange({ comparisons, joiner: event.target.value as Condition["joiner"] })}>
            <option value="AND">E (todas verdadeiras)</option>
            <option value="OR">Ou (pelo menos uma verdadeira)</option>
          </select>
        </Labeled>
      )}
      {comparisons.map(({ variable, comparator, operand }, index) => (
        <div key={index} role="group" aria-label={`Comparação ${index + 1}`} className="space-y-2">
          <div className="flex items-end gap-1">
            <VariableSelect variable={variable} variables={variables} onChoose={(next) => replace(index, next.valueType === variable.valueType
              ? { variable: next } : newComparison(next))} />
            {comparisons.length > 1 && (
              <button type="button" className={`${iconButton} mb-1`} aria-label="Remover comparação" title="Remover comparação"
                onClick={() => onChange({ joiner, comparisons: comparisons.filter((_, i) => i !== index) })}>
                <Trash2 size={12} aria-hidden="true" />
              </button>
            )}
          </div>
          <Labeled label="Comparador">
            <select className={field} value={comparator} onChange={(event) => replace(index, { comparator: event.target.value })}>
              {comparatorsOf(variable).map((item) => <option key={item} value={item}>{COMPARATORS[item]}</option>)}
            </select>
          </Labeled>
          <OperandFields variable={variable} operand={operand} context={context} onChange={(next) => replace(index, { operand: next })} />
        </div>
      ))}
      <button type="button" className={`${smallButton} w-full`} disabled={full || !variables.length}
        onClick={() => onChange({ joiner, comparisons: [...comparisons, newComparison(variables[0])] })}>
        <Plus size={13} aria-hidden="true" /> Adicionar comparação
      </button>
      {full && <p className="text-[11px] text-muted">Cada condição aceita até {MAX_COMPARISONS} comparações.</p>}
    </>
  );
}

/** Far enough for any screen. */
const MAX_OFFSET = 100_000;

function OffsetInput({ value: { x, y } = { x: 0, y: 0 }, hint, onCommit }: {
  value?: { x: number; y: number };
  hint?: string;
  onCommit: (value: { x: number; y: number }) => void;
}) {
  const input = (label: string, value: number, change: (value: number) => { x: number; y: number }) => (
    <Labeled label={label}>
      <DraftInput type="number" min={-MAX_OFFSET} max={MAX_OFFSET} value={String(value)} onCommit={(text) => onCommit(change(Number(text)))} />
    </Labeled>
  );
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        {input("Deslocamento X", x, (x) => ({ x, y }))}
        {input("Deslocamento Y", y, (y) => ({ x, y }))}
      </div>
      {hint && <p className="text-[11px] text-muted">{hint}</p>}
    </>
  );
}
