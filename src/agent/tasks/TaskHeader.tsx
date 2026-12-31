import { useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import { nextAction, OPENING_FOLDER, UPDATING_TASK } from "../../lib/tasks";
import type { OpenTask } from "../../types";
import { useAction } from "./TaskDialog";
import { stateLabels } from "./TaskList";
import { focusEntry, type TaskController } from "./useTasks";

export function BackToTasks({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" aria-label="Voltar às tarefas" title="Voltar às tarefas" onClick={onBack}>
      <ArrowLeft aria-hidden="true" />Tarefas
    </button>
  );
}

/** Above the conversation, or the conflicts that take its place: whose it is, the way back to the list and what comes
 * next. `null` is the free conversation. */
export function TaskHeader({ task, controller, wait }: {
  task: OpenTask | null;
  controller: TaskController;
  /** What has to finish before the task can change. */
  wait: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { current, conflicts, updating, updateTask, show } = controller;
  const { problem, setProblem, run } = useAction();
  const resolving = controller.panel.view === "conflicts";
  // The conflicts have a heading of their own.
  useEffect(() => { if (!resolving) focusEntry(heading.current); }, [resolving]);
  const title = task?.title ?? "Conversa livre";
  const next = current && nextAction(current, conflicts !== null);
  const reason = (goal: string) =>
    (controller.opening ? OPENING_FOLDER : updating ? UPDATING_TASK : wait && `${wait} para ${goal} a tarefa.`) || undefined;
  const ending = { disabled: !!reason("terminar"), title: reason("terminar") };
  // Each button in the place of another one is a new element, so that it never gets the second half of a double click.
  return (
    <header className="agent-root shrink-0 flex-col border-b border-line bg-panel">
      <div className="agent-header border-b-0!">
        <BackToTasks onBack={controller.back} />
        <h2 ref={heading} tabIndex={-1} title={title}>{title}</h2>
      </div>
      {task && (
        <div className="flex items-center gap-0.5 pr-2 pb-2 pl-4 text-[11px] whitespace-nowrap text-muted">
          <span className="min-w-0 flex-1 truncate">{stateLabels[current?.state ?? "active"]}</span>
          {(next === "conclude" || next === "resolve") && (
            <button type="button" className="px-1! text-muted!" {...ending} onClick={() => controller.askEnd(current!, true)}>Descartar</button>
          )}
          {next === "conclude" && <>
            <button key="update" type="button" className="px-1! text-muted! aria-disabled:opacity-50" disabled={!updating && !!reason("atualizar")}
              aria-disabled={updating} title={reason("atualizar")} onClick={() => void run(async () => {
                setProblem((await updateTask()).problem ?? "");
              })}>
              {updating ? "Atualizando…" : "Atualizar tarefa"}
            </button>
            <button key="conclude" type="button" className="primary" {...ending} onClick={() => controller.askEnd(current!, false)}>Concluir</button>
          </>}
          {next === "resolve" && (resolving
            ? <button key="chat" type="button" onClick={(event) => { if (event.detail < 2) show({ view: "conversation" }); }}>Ver conversa</button>
            : <button key="resolve" type="button" className="primary" onClick={(event) => { if (event.detail < 2) show({ view: "conflicts" }); }}>
                Resolver conflito
              </button>)}
        </div>
      )}
      {problem && !resolving && <p role="alert" className="px-4 pb-2 text-xs wrap-anywhere text-danger">{problem}</p>}
    </header>
  );
}
