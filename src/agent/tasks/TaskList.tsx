import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppWindow, ChevronDown, CodeXml, ListFilter, LoaderCircle, MessageSquare, PenTool, Plus, Presentation, Search, Trash2 } from "lucide-react";
import { OPENING_FOLDER, visibleTasks, type TaskNotice } from "../../lib/tasks";
import type { AgentMode, Task } from "../../types";
import { agentNames } from "../AgentAccess";
import { describe } from "../CodeHistory";
import { FREE, focusEntry, NEW, type TaskController } from "./useTasks";

export const stateLabels: Record<Task["state"], string> = {
  draft: "Rascunho", active: "Em andamento", done: "Concluída", discarded: "Descartada",
};

const noticeLabels = { working: "Agente trabalhando", waiting: "Aguardando você" };

const searchText = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const agentIcons = { code: CodeXml, design: PenTool, presentation: Presentation };

function Row({ title, area, state, notice = null, open = false, opening = false, reason, returned, expanded, onClick, onWindow, onDiscard, children }: {
  title: string;
  state: string;
  area?: AgentMode;
  notice?: TaskNotice;
  /** Its folder is the one that is open. */
  open?: boolean;
  opening?: boolean;
  /** Why it cannot be opened now. */
  reason?: string;
  /** The person comes back from here. */
  returned: boolean;
  /** Only for a row that opens in its place. */
  expanded?: boolean;
  onClick: () => void;
  /** `undefined` when it is not offered here. */
  onWindow?: () => void;
  onDiscard?: () => void;
  children?: ReactNode;
}) {
  const working = opening || notice === "working";
  const Icon = area ? agentIcons[area] : MessageSquare;
  const label = opening ? "Abrindo…" : notice ? noticeLabels[notice] : state;
  return (
    <div className={`chat-history-item${open ? " active" : ""}`}>
      <div className="flex items-center pr-1">
        <button type="button" className="chat-history-open flex! items-center gap-1.5! px-1.5! py-2!" ref={returned ? focusEntry : undefined}
          disabled={!!reason} title={reason} aria-expanded={expanded} onClick={onClick}>
          <span title={area ? agentNames[area] : "Conversa"} aria-hidden="true"
            className={area === "design" ? "text-violet-500" : area === "presentation" ? "text-accent" : "text-muted"}>
            <Icon />
          </span>
          <span className="min-w-0 flex-1 truncate font-medium text-ink" title={title}>{title}</span>
          <span className={`flex max-w-[45%] items-center gap-1 text-[11px] ${working ? "text-accent" : notice ? "text-warning" : "text-muted"}`} title={label}>
            {working && <LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" />}
            <span className={state === "Em andamento" && !notice && !opening ? "sr-only @[340px]:not-sr-only" : "truncate"}>{label}</span>
          </span>
          {open && <span className={notice ? "sr-only" : "text-[10px] font-semibold text-accent"}>Aberta</span>}
          {expanded !== undefined && <ChevronDown className={expanded ? "rotate-180" : ""} aria-hidden="true" />}
        </button>
        {onWindow && (
          <button type="button" className="chat-history-icon-btn shrink-0" aria-label={`Abrir ${title} em outra janela`}
            title="Abrir em outra janela" onClick={onWindow}>
            <AppWindow aria-hidden="true" />
          </button>
        )}
        {onDiscard && (
          <button type="button" className="chat-history-icon-btn shrink-0" aria-label={`Descartar ${title}`}
            disabled={!!reason} title={reason ?? "Descartar tarefa"} onClick={onDiscard}>
            <Trash2 aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded && children}
    </div>
  );
}

function Outcome({ task, reason, onClean }: {
  task: Task;
  /** Why the rest of it cannot be removed now. */
  reason: string;
  onClean: () => void;
}) {
  const files = describe(task.files);
  return (
    <div className="space-y-1 px-2.5 pb-2.5 text-[11px] text-body">
      {task.state === "discarded" && <p className="text-muted">As alterações desta tarefa não foram para o projeto.</p>}
      {task.copy && (
        <button type="button" className="border border-line" disabled={!!reason} title={reason || undefined} onClick={onClean}>
          Terminar a limpeza
        </button>
      )}
      {task.result && <p>Commit <code title={task.result}>{task.result.slice(0, 7)}</code>{task.base && ` em ${task.base.branch}`}</p>}
      {/* A task concluded before the list was kept has none, which does not mean that nothing changed. */}
      {files.length > 0 && <>
        <p>{files.length === 1 ? "1 arquivo" : `${files.length} arquivos`}</p>
        <ul className="braid-scroll max-h-40 overflow-auto" aria-label="Arquivos da tarefa">
          {files.map((file) => <li key={file} className="py-0.5 break-all">{file}</li>)}
        </ul>
      </>}
    </div>
  );
}

export function TaskList({ controller, openId, lastAgent, notice, wait, start }: {
  controller: TaskController;
  /** The task whose copy is open. `null` in the folder of the project. */
  openId: string | null;
  lastAgent?: AgentMode;
  /** What the agents of the open folder are doing. */
  notice: TaskNotice;
  /** Why another folder cannot be opened now. */
  wait: string;
  /** Comes first in the header. */
  start: ReactNode;
}) {
  const { tasks, error, opening, left } = controller;
  const [query, setQuery] = useState("");
  const [finished, setFinished] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // After the row that the person left, which is not always there. **Tentar de novo** goes away with the error.
  useEffect(() => focusEntry(heading.current), [error, left]);
  const over = visibleTasks(tasks ?? [], "finished");
  const active = visibleTasks(tasks ?? [], "active");
  const search = searchText(query.trim());
  const areaOf = (task: Task) => (task.id === openId ? lastAgent : undefined) ?? task.requests.at(-1)?.area;
  const rows = (finished ? over : active).filter(task => {
    const area = areaOf(task);
    return searchText([task.title, task.branch, area && agentNames[area]].join(" ")).includes(search);
  });
  const free = !finished && searchText("Conversa livre").includes(search);
  const reason = opening ? OPENING_FOLDER : wait;
  const canOpenWindow = (task: Task) => task.state === "active" && !task.inOtherWindow && task.id !== openId && !opening;
  /** Of a row that opens a folder. The one that is opening keeps the keyboard. */
  const folder = (id: string | null) => ({
    open: id === openId,
    opening: opening?.id === id,
    notice: id === openId ? notice : null,
    reason: opening?.id === id || (id === openId && !opening) ? undefined : reason || undefined,
    onClick: () => void controller.open(id),
  });

  return (
    <div className="agent-root agent-chat">
      <header className="agent-header">
        {start}
        <h2 ref={heading} tabIndex={-1}>Tarefas</h2>
        <button type="button" className="chat-new-btn" ref={left === NEW ? focusEntry : undefined}
          onClick={() => controller.show({ view: "form", id: null })}>
          <Plus aria-hidden="true" />Nova tarefa
        </button>
      </header>
      <label className="mx-3 mt-2 flex items-center gap-2 border-b border-line px-1 py-1.5 text-muted">
        <Search className="size-3.5 shrink-0" aria-hidden="true" />
        <input type="search" aria-label="Pesquisar tarefas" placeholder="Pesquisar tarefas" value={query}
          onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-xs text-ink" />
      </label>
      {/* What is inside a button is not announced when it changes. */}
      <p role="status" className="sr-only">
        {notice && `${controller.current?.title ?? "Conversa livre"}: ${noticeLabels[notice]}`}
      </p>
      {reason && <p role="status" className="border-b border-line px-4 py-2 text-xs text-muted">
        {reason}
        {notice && rows.some(canOpenWindow) && <>
          {" "}Para trabalhar em paralelo, use <AppWindow aria-hidden="true" className="inline size-3.5" /> na outra tarefa.
        </>}
      </p>}
      {(over.length > 0 || finished) && (
        <div className="px-3 pt-2">
          <button type="button" className="border border-line" aria-pressed={finished} onClick={() => setFinished(!finished)}>
            <ListFilter aria-hidden="true" />Concluídas e descartadas ({over.length})
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="px-4 pt-3 text-xs text-danger">
          {error} <button type="button" onClick={() => void controller.refresh()}>Tentar de novo</button>
        </p>
      )}
      {!tasks && !error && <p role="status" className="px-4 pt-3 text-xs text-muted">Lendo as tarefas…</p>}
      {tasks && !finished && !active.length && (
        <div className="px-4 pt-3 pb-1 text-xs">
          <p className="font-medium text-ink">{over.length ? "Nenhuma tarefa ativa" : "Nenhuma tarefa ainda"}</p>
          <p className="mt-1 leading-relaxed text-muted">Crie uma para guardar o que você quer mudar no projeto.</p>
        </div>
      )}
      {tasks && search && !rows.length && !free && <p role="status" className="px-4 pt-3 text-xs text-muted">Nenhuma tarefa encontrada.</p>}
      <ul className="braid-scroll min-h-0 flex-1 overflow-y-auto px-2 pt-2" aria-label="Tarefas">
        {rows.map((task) => (
          <li key={task.id}>
            <Row title={task.title} area={areaOf(task)} returned={left === task.id}
              state={task.inOtherWindow ? "Outra janela" : stateLabels[task.state] + (task.copy && task.state !== "active" ? " · a cópia continua no disco" : "")}
              onWindow={canOpenWindow(task) ? () => void controller.openWindow(task.id) : undefined}
              onDiscard={task.state === "active" && !task.inOtherWindow && task.id !== openId ? () => controller.askEnd(task, true) : undefined}
              {...(task.inOtherWindow ? { ...folder(task.id), reason: "Esta tarefa está aberta em outra janela." }
                : task.state === "active" ? folder(task.id)
                : task.state === "draft" ? { onClick: () => controller.show({ view: "form", id: task.id }) }
                : { expanded: expanded === task.id, onClick: () => setExpanded(expanded === task.id ? null : task.id) })}>
              <Outcome task={task} reason={reason} onClean={() => controller.askEnd(task, task.state === "discarded")} />
            </Row>
          </li>
        ))}
        {free && (
          <li className="sticky bottom-0 border-t border-line bg-panel pt-1 pb-2">
            <Row title="Conversa livre" state="Na pasta do projeto" returned={left === FREE} {...folder(null)} />
          </li>
        )}
      </ul>
    </div>
  );
}
