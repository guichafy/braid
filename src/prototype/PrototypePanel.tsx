import { useState } from "react";
import { ArrowRight, Copy, Play, Plus, Trash2 } from "lucide-react";
import { hasStateActions, reachableActions } from "../lib/prototypeState";
import { controlKind } from "./LiveControls";
import { ActionList, isMissing, type ActionContext } from "./ActionEditor";
import { ExportPrototype } from "./ExportPrototype";
import { DraftInput, Labeled, field, smallButton } from "./fields";
import { OverlaySettings, ScrollSettings } from "./ScreenSettings";
import { layerTrail, variantsFor } from "../lib/interactive";
import { BACK, CLOSE, DEFAULT_WAIT, SCREEN_ACTIONS, SCROLL_TO, SWAP, TEMPORARY, actionName, flowsOf, keyName, linkPlays, linkWarning, isEditable, keepsState, linkedLayers, newLink, overlayOpeners, screenOf, scrollTargets, targetsOf, triggersFor } from "../lib/prototype";
import { actionsOf, localCollections, localVariables, withActions } from "../lib/prototypeActions";
import type { EditorOp, FigNode, NodePatch, ParsedFigDocument, PrototypeLink } from "../types";

interface PrototypePanelProps {
  doc: ParsedFigDocument;
  node: FigNode;
  onDispatchOps: (label: string, ops: EditorOp[], coalesceKey?: string) => Promise<string | null>;
  onSelectNode: (nodeId: string) => void;
  onAddScreen: (duplicate: boolean) => void;
  onPlay: () => void;
}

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
  // Rust replaces the whole list, so an edit starts from the last list sent, even before its answer.
  // An answered edit leaves, accepted or not, and the panel shows what the document has.
  const [sent, setSent] = useState<{ key: string; links: PrototypeLink[] }[]>([]);
  const layerKey = `${doc.id}/${node.id}`;
  const links = sent.filter((edit) => edit.key === layerKey).at(-1)?.links ?? node.interactions ?? [];
  const inherited = links.some((link) => link.inherited);
  const layers = screen ? linkedLayers(screen) : [];
  const openers = screen?.id === node.id ? overlayOpeners(doc, node.id) : [];
  const variants = variantsFor(doc, node.id);
  // Swapping to the variant that is already there would do nothing.
  const inPlace = new Set((screen ? layerTrail(screen, node.id) : []).flatMap((item) => [item.id, item.instanceRef?.symbolId]));
  const otherVariants = variants.filter((item) => !inPlace.has(item.id));
  const context: ActionContext = { doc, targets, scroll, variants, inPlace, variables: localVariables(doc), collections: localCollections(doc) };
  const destinationOf = (layer: FigNode, link: PrototypeLink) => {
    if (link.action === BACK) return "Tela anterior";
    if (link.action === CLOSE || !isEditable(link) || hasStateActions(link)) return actionName(link.action);
    const options = link.action === SWAP ? variantsFor(doc, layer.id) : link.action === SCROLL_TO ? scroll : targets;
    return options.find((item) => item.id === link.destinationId)?.name ?? "Sem destino";
  };

  const patch = (label: string, change: NodePatch, key?: string) =>
    onDispatchOps(label, [{ op: "update_node", nodeId: node.id, patch: change }], key);
  // Rust turns inherited links into own links when the list changes.
  const save = async (label: string, next: PrototypeLink[], key?: string) => {
    const edit = { key: layerKey, links: next.map((link) => ({ ...link, inherited: false })) };
    setSent((list) => [...list, edit]);
    try {
      await patch(label, { interactions: edit.links }, key);
    } finally {
      setSent((list) => list.filter((other) => other !== edit));
    }
  };
  // A color picker reports every color on the way, and they are a single step to undo.
  const edit = (index: number, change: Partial<PrototypeLink>, live?: boolean) =>
    save("Editar ligação", links.map((link, i) => (i === index ? { ...link, ...change } : link)), live ? `link:${node.id}` : undefined);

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
          <LinkEditor key={`${layerKey}/${index}`} index={index} link={link} context={context}
            triggers={triggersFor(link.action, node, screen?.id === node.id)}
            warning={screen ? linkWarning(screen, node, link, doc) : ""}
            plays={!!screen && linkPlays(screen, node, link, doc)}
            onEdit={(change, live) => edit(index, change, live)}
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

function LinkEditor({ index, link, context, triggers, warning, plays, onEdit, onRemove }: {
  index: number;
  link: PrototypeLink;
  context: ActionContext;
  triggers: string[];
  warning: string;
  plays: boolean;
  onEdit: (change: Partial<PrototypeLink>, live?: boolean) => void;
  onRemove?: () => void;
}) {
  const editable = isEditable(link);
  // Hover and press go back by themselves, so they only work with variants.
  const save = (change: Partial<PrototypeLink>, live?: boolean) =>
    onEdit({ ...change, ...((change.action ?? SWAP) !== SWAP && TEMPORARY.includes(link.trigger) && { trigger: "ON_CLICK" }) }, live);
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
      {warning && !(editable && isMissing(context, link)) && (
        <p role="status" className="leading-relaxed text-body">{warning}</p>
      )}
      {editable && !keepsState(link) && reachableActions(link).some(({ action }) => [...SCREEN_ACTIONS, BACK, CLOSE].includes(action)) && (
        <div className="space-y-1.5">
          <p className="leading-relaxed text-body">Esta ligação usa a regra antiga do Figma: as telas não guardam onde a rolagem parou nem dividem o estado dos componentes.</p>
          <button type="button" className={smallButton} onClick={() => onEdit({ source: { ...(link.source as object), stateManagementVersion: 1 } })}>Usar a regra atual</button>
        </div>
      )}
      {editable && link.trigger === "AFTER_TIMEOUT" && (
        <Labeled label="Intervalo (ms)">
          <DraftInput type="number" min={0} max={60000} step={100} value={String(link.timeoutMs ?? DEFAULT_WAIT)}
            onCommit={(value) => onEdit({ timeoutMs: Math.min(60000, Math.max(0, Number(value) || 0)) })} />
        </Labeled>
      )}
      {editable && (
        <ActionList link={link} actions={actionsOf(link)} context={context}
          onChange={(actions, live) => save(withActions(link, actions), live)} onNavigate={hasStateActions(link) ? undefined : save}
          blocked={TEMPORARY.includes(link.trigger) ? "Este gatilho aceita só uma troca de variante." : ""} />
      )}
    </fieldset>
  );
}
