import { useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import { nextAction, OPENING_FOLDER } from "../../lib/tasks";
import type { OpenTask } from "../../types";
import { stateLabels } from "./TaskList";
import { focusEntry, type TaskController } from "./useTasks";

export function BackToTasks({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" aria-label="Voltar às tarefas" title="Voltar às tarefas" onClick={onBack}>
      <ArrowLeft aria-hidden="true" />Tarefas
    </button>
  );
}

/** Above the conversation: whose it is, the way back to the list and how it ends. `null` is the free conversation. */
export function TaskHeader({ task, controller, wait }: {
  task: OpenTask | null;
  controller: TaskController;
  /** Why the task cannot end now. */
  wait: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => focusEntry(heading.current), []);
  const title = task?.title ?? "Conversa livre";
  const { current } = controller;
  const reason = (controller.opening ? OPENING_FOLDER : wait) || undefined;
  return (
    <header className="agent-root shrink-0 flex-col border-b border-line bg-panel">
      <div className="agent-header border-b-0!">
        <BackToTasks onBack={controller.back} />
        <h2 ref={heading} tabIndex={-1} title={title}>{title}</h2>
      </div>
      {task && (
        <div className="flex items-center gap-1.5 px-4 pb-2 text-[11px] text-muted">
          <span className="flex-1">{stateLabels[current?.state ?? "active"]}</span>
          {/* Right after a start, its record is still being read. */}
          {current?.copy && nextAction(current, 0) === "conclude" && <>
            <button type="button" className="text-muted!" disabled={!!reason} title={reason} onClick={() => controller.askEnd(current, true)}>Descartar</button>
            <button type="button" className="primary" disabled={!!reason} title={reason} onClick={() => controller.askEnd(current, false)}>Concluir</button>
          </>}
        </div>
      )}
    </header>
  );
}
