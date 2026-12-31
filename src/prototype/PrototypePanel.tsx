import { ArrowRight, Copy, Play, Plus, Trash2 } from "lucide-react";
import { hasStateActions } from "../lib/prototypeState";
import { supportsEasing, usesSmartAnimate } from "./motion";
import { controlKind } from "./LiveControls";
import { ExportPrototype } from "./ExportPrototype";
import { DraftInput, Labeled, field, smallButton } from "./fields";
import { OverlaySettings, ScrollSettings } from "./ScreenSettings";
import { layerTrail, variantsFor } from "../lib/interactive";
import { BACK, CLOSE, DEFAULT_WAIT, NAVIGATE, OVERLAY, SCROLL_TO, SWAP, SWAP_OVERLAY, actionName, flowsOf, keyName, linkPlays, linkWarning, isEditable, linkedLayers, newLink, optionsOf, overlayOpeners, screenOf, scrollTargets, targetsOf, triggersFor, withOptions } from "../lib/prototype";
import type { EditorOp, FigNode, NodePatch, ParsedFigDocument, PrototypeLink } from "../types";

interface PrototypePanelProps {
  doc: ParsedFigDocument;
  node: FigNode;
  onDispatchOps: (label: string, ops: EditorOp[], coalesceKey?: string) => Promise<string | null>;
  onSelectNode: (nodeId: string) => void;
  onAddScreen: (duplicate: boolean) => void;
  onPlay: () => void;
}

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
const TRIGGERS: Record<string, string> = {
  ON_CLICK: "Ao clicar",
  ON_HOVER: "Ao passar o mouse",
  ON_PRESS: "Ao pressionar",
  MOUSE_IN: "Ao entrar com o mouse",
  MOUSE_ENTER: "Ao entrar com o mouse",
  MOUSE_OUT: "Ao sair com o mouse",
  MOUSE_LEAVE: "Ao sair com o mouse",
  MOUSE_DOWN: "Ao apertar o botão do mouse",
  MOUSE_UP: "Ao soltar o botão do mouse",
  DRAG: "Ao arrastar",
  AFTER_TIMEOUT: "Após um intervalo",
  ON_KEY_DOWN: "Ao pressionar uma tecla",
};

export function PrototypePanel({ doc, node, onDispatchOps, onSelectNode, onAddScreen, onPlay }: PrototypePanelProps) {
  const screen = screenOf(doc, node.id);
  const targets = screen ? targetsOf(doc, screen.id) : [];
  const scroll = screen ? scrollTargets(screen) : [];
  const links = node.interactions ?? [];
  const inherited = links.some((link) => link.inherited);
  const layers = screen ? linkedLayers(screen) : [];
  const openers = screen?.id === node.id ? overlayOpeners(doc, node.id) : [];
  const variants = variantsFor(doc, node.id);
  // Swapping to the variant that is already there would do nothing.
  const inPlace = new Set((screen ? layerTrail(screen, node.id) : []).flatMap((item) => [item.id, item.instanceRef?.symbolId]));
  const otherVariants = variants.filter((item) => !inPlace.has(item.id));
  const destinationOf = (layer: FigNode, link: PrototypeLink) => {
    if (link.action === BACK) return "Tela anterior";
    if (link.action === CLOSE || !isEditable(link)) return actionName(link.action);
    const options = link.action === SWAP ? variantsFor(doc, layer.id) : link.action === SCROLL_TO ? scroll : targets;
    return options.find((item) => item.id === link.destinationId)?.name ?? "Sem destino";
  };

  const patch = (label: string, change: NodePatch, key?: string) =>
    void onDispatchOps(label, [{ op: "update_node", nodeId: node.id, patch: change }], key);
  // Rust turns inherited links into own links when the list changes.
  const save = (label: string, next: PrototypeLink[]) => patch(label, {
    interactions: next.map((link) => ({ ...link, inherited: false })),
  });
  const edit = (index: number, change: Partial<PrototypeLink>) =>
    save("Editar ligação", links.map((link, i) => (i === index ? { ...link, ...change } : link)));

  return (
    <div className="divide-y divide-line text-xs">
      <section className="space-y-2 p-3.5">
        <button type="button" onClick={onPlay}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-action px-3 py-2 font-medium text-white hover:bg-action-hover">
          <Play size={14} aria-hidden="true" /> Reproduzir
        </button>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" disabled={!screen} onClick={() => onAddScreen(false)} className={smallButton}>
            <Plus size={13} aria-hidden="true" /> Nova tela
          </button>
          <button type="button" disabled={!screen} onClick={() => onAddScreen(true)} className={smallButton}>
            <Copy size={13} aria-hidden="true" /> Duplicar tela
          </button>
        </div>
        <ExportPrototype doc={doc} node={node} />
      </section>

      {controlKind(node) && (
        <section className="space-y-2 p-3.5">
          <label className="flex items-center gap-2 font-medium text-body">
            <input type="checkbox" checked={!!node.liveControl}
              onChange={(e) => patch("Alternar controle interativo", { liveControl: e.target.checked })} />
            Controle interativo
          </label>
          <p className="text-[11px] text-muted">O valor existe durante a reprodução e volta ao inicial quando você reinicia o fluxo.</p>
          {controlKind(node) === "select" && <p className="text-[11px] text-muted">Separe as opções no texto da instância. Exemplo “Cidade | Recife | Curitiba”.</p>}
        </section>
      )}

      {screen?.id === node.id && (
        <section className="space-y-2 p-3.5" aria-label="Fluxo">
          <h3 className="text-[11px] font-semibold text-body">Fluxo</h3>
          {node.flowStart ? (
            <>
              <DraftInput aria-label="Nome do fluxo" value={node.flowStart.name}
                onCommit={(name) => patch("Renomear fluxo", { flowStart: { ...node.flowStart!, name } })} />
              <button type="button" className={smallButton} onClick={() => patch("Remover fluxo", { clearFlowStart: true })}>
                Remover fluxo
              </button>
            </>
          ) : (
            <button type="button" className={smallButton}
              onClick={() => patch("Iniciar fluxo", { flowStart: { name: `Fluxo ${flowsOf(doc).length + 1}` } })}>
              Iniciar fluxo aqui
            </button>
          )}
        </section>
      )}

      {openers.length > 0 && (
        <OverlaySettings node={node} openers={openers} onSelectNode={onSelectNode}
          onEdit={(change, key) => patch("Editar overlay", change, key)} />
      )}

      {screen && <ScrollSettings node={node} screen={screen} onEdit={(change) => patch("Editar rolagem", change)} />}

      <section className="space-y-2.5 p-3.5" aria-label="Ligações da camada">
        <h3 className="text-[11px] font-semibold text-body">Ligações desta camada</h3>
        {inherited && (
          <p className="leading-relaxed text-muted">
            Ligações herdadas do componente. Ao editar, esta instância passa a ter ligações próprias.
          </p>
        )}
        {links.map((link, index) => (
          <LinkEditor key={link.id || index} index={index} link={link} targets={targets} scroll={scroll}
            variants={variants.filter((item) => !inPlace.has(item.id) || item.id === link.destinationId)}
            triggers={triggersFor(link.action, node, screen?.id === node.id)}
            warning={screen ? linkWarning(screen, node, link, doc) : ""}
            plays={!!screen && linkPlays(screen, node, link, doc)}
            onEdit={(change) => edit(index, change)}
            onRemove={inherited ? undefined : () => save("Remover ligação", links.filter((_, i) => i !== index))} />
        ))}
        <button type="button" disabled={!screen || !(targets.length || otherVariants.length || scroll.length)} className={`${smallButton} w-full`}
          onClick={() => save("Adicionar ligação", [...links, targets.length
            ? newLink(targets[0].id) : otherVariants.length ? { ...newLink(otherVariants[0].id), action: SWAP }
              : { ...newLink(scroll[0].id), action: SCROLL_TO }])}>
          <Plus size={13} aria-hidden="true" /> Adicionar ligação
        </button>
        {!targets.length && !otherVariants.length && !scroll.length && (
          <p className="leading-relaxed text-muted">Crie outra tela nesta página para ter um destino.</p>
        )}
      </section>

      {layers.length > 0 && (
        <section className="p-3.5" aria-label="Ligações desta tela">
          <h3 className="mb-1.5 text-[11px] font-semibold text-body">Camadas com ligação nesta tela</h3>
          <ul>
            {layers.map((layer) => {
              const link = layer.interactions![0];
              return (
                <li key={layer.id}>
                  <button type="button" onClick={() => onSelectNode(layer.id)} aria-current={layer.id === node.id || undefined}
                    className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-body hover:bg-hover aria-[current=true]:text-accent">
                    <span className="min-w-0 flex-1 truncate">{layer.name}</span>
                    <ArrowRight size={12} className="shrink-0 text-muted" aria-hidden="true" />
                    <span className="max-w-[50%] truncate text-muted">
                      {destinationOf(layer, link)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function LinkEditor({ index, link, targets, scroll, variants, triggers, warning, plays, onEdit, onRemove }: {
  index: number;
  link: PrototypeLink;
  targets: FigNode[];
  scroll: FigNode[];
  variants: FigNode[];
  triggers: string[];
  warning: string;
  plays: boolean;
  onEdit: (change: Partial<PrototypeLink>) => void;
  onRemove?: () => void;
}) {
  const editable = isEditable(link);
  const swaps = link.action === SWAP;
  const scrolls = link.action === SCROLL_TO;
  const destinationsFor = (action: string) => {
    if (action === BACK || action === CLOSE) return [];
    return action === SWAP ? variants : action === SCROLL_TO ? scroll : targets;
  };
  const destinations = destinationsFor(link.action);
  const missing = !!link.destinationId && !destinations.some((item) => item.id === link.destinationId);
  const transitionsFor = (action: string) => action === SWAP ? TRANSITIONS.slice(0, 3) :
    action === NAVIGATE ? TRANSITIONS : TRANSITIONS.filter(([id]) => id !== "SMART_ANIMATE");
  const transitions = transitionsFor(link.action);
  const changeAction = (action: string) => {
    const options = destinationsFor(action);
    const first = options.find((item) => item.id === link.destinationId) ?? options[0];
    const incompatible = !transitionsFor(action).some(([id]) => id === link.transition);
    onEdit({
      action, destinationId: first?.id ?? null,
      ...(incompatible && { transition: "INSTANT_TRANSITION" }),
      // Hover and press go back by themselves, so they only work with variants.
      ...(action !== SWAP && !isEditable({ ...link, action }) && { trigger: "ON_CLICK" }),
    });
  };
  const options = optionsOf(link);
  const known = transitions.some(([id]) => id === link.transition);
  const knownEasing = EASINGS.some(([id]) => id === link.easing);
  return (
    <fieldset aria-label={`Ligação ${index + 1}`} className="space-y-2 rounded-lg border border-line p-2.5">
      <div className="flex items-start justify-between gap-2">
        {editable ? (
          <Labeled label="Gatilho">
            <select className={field} value={link.trigger} onChange={(event) => onEdit({
              trigger: event.target.value, timeoutMs: event.target.value === "AFTER_TIMEOUT" ? link.timeoutMs ?? DEFAULT_WAIT : null,
            })}>
              {[...new Set([...triggers, link.trigger])].map((id) => <option key={id} value={id}>{TRIGGERS[id]}</option>)}
            </select>
          </Labeled>
        ) : (
          <p className="leading-relaxed text-body">
            {link.trigger === "ON_KEY_DOWN" && keyName(link) ? `Ao pressionar ${keyName(link)}` : TRIGGERS[link.trigger] ?? "Outro gatilho"}: <strong className="font-semibold">{actionName(link.action)}</strong>
            <br />
            <span className="text-muted">{hasStateActions(link) ? "Usa o estado local da reprodução. O arquivo original fica preservado."
              : plays ? "Criada no Figma. Funciona na reprodução e fica preservada no arquivo." : "Criada no Figma. Fica preservada no arquivo."}</span>
          </p>
        )}
        {onRemove && (
          <button type="button" onClick={onRemove} aria-label="Remover ligação" title="Remover ligação"
            className="shrink-0 rounded p-1.5 text-muted hover:bg-hover hover:text-danger">
            <Trash2 size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      {warning && !(editable && missing) && (
        <p role="status" className="leading-relaxed text-body">{warning}</p>
      )}
      {editable && link.trigger === "AFTER_TIMEOUT" && (
        <Labeled label="Intervalo (ms)">
          <DraftInput type="number" min={0} max={60000} step={100} value={String(link.timeoutMs ?? DEFAULT_WAIT)}
            onCommit={(value) => onEdit({ timeoutMs: Math.min(60000, Math.max(0, Number(value) || 0)) })} />
        </Labeled>
      )}
      {editable && (
        <Labeled label="Ação">
          <select className={field} value={link.action} onChange={(event) => changeAction(event.target.value)}>
            {[NAVIGATE, BACK, OVERLAY, SWAP_OVERLAY, CLOSE, SCROLL_TO, SWAP].map((action) =>
              (action === link.action || action === BACK || action === CLOSE || destinationsFor(action).length > 0)
                && <option key={action} value={action}>{actionName(action)}</option>)}
          </select>
        </Labeled>
      )}
      {editable && link.action !== BACK && link.action !== CLOSE && (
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
      {editable && link.action === NAVIGATE && (
        <Labeled label="Rolagem da tela que abre">
          <select className={field} onChange={(event) => onEdit(withOptions(link, {
            transitionPreserveScroll: event.target.value === "keep", transitionResetScrollPosition: event.target.value === "reset",
          }))} value={options.transitionResetScrollPosition ? "reset" : options.transitionPreserveScroll ? "keep" : "top"}>
            <option value="top">Começar no topo</option>
            <option value="reset">Começar no topo, também ao voltar</option>
            <option value="keep">Manter a posição desta tela</option>
          </select>
        </Labeled>
      )}
      {editable && scrolls && (
        <OffsetInput value={options.extraScrollOffset} onCommit={(extraScrollOffset) => onEdit(withOptions(link, { extraScrollOffset }))} />
      )}
      {editable && (link.action === OVERLAY || link.action === SWAP_OVERLAY)
        && targets.find((item) => item.id === link.destinationId)?.overlayPositionType === "MANUAL" && (
        <OffsetInput value={options.overlayRelativePosition} hint="A partir da camada que abre o overlay."
          onCommit={(overlayRelativePosition) => onEdit(withOptions(link, { overlayRelativePosition }))} />
      )}
      {editable && link.action !== BACK && !scrolls && (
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
    </fieldset>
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
