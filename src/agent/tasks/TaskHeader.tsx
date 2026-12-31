import { useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import type { OpenTask } from "../../types";
import { stateLabels } from "./TaskList";
import { focusEntry } from "./useTasks";

export function BackToTasks({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" aria-label="Voltar às tarefas" title="Voltar às tarefas" onClick={onBack}>
      <ArrowLeft aria-hidden="true" />Tarefas
    </button>
  );
}

/** Above the conversation: whose it is, and the way back to the list. `null` is the free conversation. */
export function TaskHeader({ task, onBack }: { task: OpenTask | null; onBack: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => focusEntry(heading.current), []);
  const title = task?.title ?? "Conversa livre";
  return (
    <header className="agent-root agent-header bg-panel">
      <BackToTasks onBack={onBack} />
      <h2 ref={heading} tabIndex={-1} title={title}>{title}</h2>
      {task && <span className="shrink-0 px-2 text-[11px] text-muted">{stateLabels.active}</span>}
    </header>
  );
}
