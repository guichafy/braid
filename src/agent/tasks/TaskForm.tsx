import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { findLayer, findNodeWithParent } from "../../lib/layerTree";
import { fileIn, OPENING_FOLDER } from "../../lib/tasks";
import type { FigNode, WorkspaceSnapshot } from "../../types";
import { ContextPicker } from "../ContextPicker";
import { BackToTasks } from "./TaskHeader";
import { focusEntry, type TaskController, type TaskFields } from "./useTasks";

const CONTEXT_LIMIT = 20;
const field = "mt-1 w-full rounded-lg border border-edge bg-panel px-2.5 py-2 text-[13px] text-ink placeholder:text-muted";

/** A draft: only text and what it is about, without a branch or a copy. `id` is `null` for a new one. */
export function TaskForm({ id, controller, workspace, docId, frame, selection, wait, start }: {
  id: string | null;
  controller: TaskController;
  workspace: WorkspaceSnapshot;
  docId: string | null;
  frame: FigNode | null;
  selection: FigNode | null;
  /** Why another folder cannot be opened now. */
  wait: string;
  start: ReactNode;
}) {
  const { documents, targetRepoPath } = workspace;
  const fields = controller.fieldsOf(id);
  const { title, description, context } = fields;
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [problem, setProblem] = useState("");
  const first = useRef<HTMLInputElement>(null);
  const contextTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => focusEntry(first.current), []);
  const write = (change: Partial<TaskFields>) => {
    setProblem("");
    controller.write(id, { title, description, context, ...change });
  };

  function add(doc: string, nodeId: string) {
    const source = documents.find((item) => item.id === doc);
    const place = findLayer(documents, doc, nodeId);
    const page = source?.pages.find((item) => item.id === place?.pageId);
    const node = page && findNodeWithParent(page, nodeId)?.node;
    if (!source || !node) return;
    const file = targetRepoPath && source.filePath ? fileIn(targetRepoPath, source.filePath) : null;
    if (!file) return setProblem(`Salve “${source.name}” na pasta do projeto antes de usar uma tela dele.`);
    if (context.some((item) => item.file === file && item.nodeId === nodeId)) return;
    write({ context: [...context, { file, nodeId, name: node.name }] });
  }

  async function save(toStart = false) {
    setSaving(true);
    setProblem(await controller.save(id, toStart));
    setSaving(false);
  }

  async function discard(draft: string) {
    setDiscarding(true);
    setProblem(await controller.discardDraft(draft) ?? "");
    setDiscarding(false);
  }

  const full = context.length >= CONTEXT_LIMIT;
  const reason = title.trim() ? undefined : "Dê um título à tarefa.";
  const waiting = (controller.opening ? OPENING_FOLDER : wait) || undefined;
  const notNow = reason ?? waiting;
  return (
    <form className="agent-root agent-chat" aria-labelledby="task-form-title" onSubmit={(event) => {
      event.preventDefault();
      if (!reason && !saving) void save();
    }}>
      <header className="agent-header">
        {start}
        <BackToTasks onBack={controller.back} />
        <h2 id="task-form-title">{id ? "Editar rascunho" : "Nova tarefa"}</h2>
      </header>
      <div className="braid-scroll min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <label className="block text-xs font-medium text-body">
          Título
          <input ref={first} className={field} value={title} maxLength={120} readOnly={saving} autoComplete="off"
            placeholder="Ex.: Corrigir o login no celular" onChange={(event) => write({ title: event.target.value })} />
        </label>
        <label className="block text-xs font-medium text-body">
          Descrição
          <textarea className={`${field} braid-scroll resize-y`} rows={6} value={description} maxLength={20_000} readOnly={saving}
            placeholder="O que muda e como saber que ficou pronto" onChange={(event) => write({ description: event.target.value })} />
        </label>
        <div role="group" aria-labelledby="task-form-context">
          <h3 ref={contextTitle} id="task-form-context" tabIndex={-1} className="text-xs font-medium text-body">Contexto</h3>
          <p className="mt-1 text-[11px] text-muted">
            {full ? `A tarefa aceita até ${CONTEXT_LIMIT} itens.` : "Telas, camadas e componentes de que a tarefa trata."}
          </p>
          {context.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Contexto">
              {context.map((item) => (
                <li key={`${item.file}/${item.nodeId}`} className="task-context" title={`${item.name} · ${item.file}`}>
                  <span className="truncate">{item.name}</span>
                  <button type="button" disabled={saving} aria-label={`Remover ${item.name}`} title={`Remover ${item.name}`}
                    onClick={() => {
                      // The button goes away with the item.
                      contextTitle.current?.focus();
                      write({ context: context.filter((other) => other !== item) });
                    }}>
                    <X aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="agent-context mt-2">
            <ContextPicker label="Adicionar tela ou camada" documents={documents} sets={workspace.componentSets} docId={docId}
              frame={frame} selection={selection} disabled={full || saving} onSelect={add} />
          </div>
        </div>
      </div>
      <footer className="shrink-0 border-t border-line px-4 py-3">
        {problem && <p role="alert" className="mb-2 text-xs wrap-anywhere text-danger">{problem}</p>}
        {/* Not off while it saves, which would drop the focus. */}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="border border-line" disabled={!!reason} aria-disabled={saving} title={reason}>
            {saving ? "Salvando…" : "Salvar rascunho"}
          </button>
          <button type="button" className="primary" disabled={!!notNow} aria-disabled={saving} title={notNow}
            onClick={() => { if (!saving) void save(true); }}>
            Começar
          </button>
          {id && (
            <button type="button" className="ml-auto text-muted!" disabled={!!waiting} aria-disabled={saving || discarding} title={waiting}
              onClick={() => { if (!saving && !discarding) void discard(id); }}>
              Descartar
            </button>
          )}
        </div>
      </footer>
    </form>
  );
}
