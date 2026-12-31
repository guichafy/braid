import { useId, useRef } from "react";
import { Plus } from "lucide-react";
import type { ContextRef } from "../../types";
import { Problem, useAction } from "./TaskDialog";

/** Layers that the agent suggests for the context of the open task. Each one enters only with a click. */
export function ContextSuggestions({ items, onAdd, onLast }: {
  items: ContextRef[];
  /** Answers why it was not added. */
  onAdd: (item: ContextRef) => Promise<string>;
  /** The last one was added, and nothing of this is left on screen. */
  onLast: () => void;
}) {
  const title = useRef<HTMLDivElement>(null);
  const id = useId();
  const { busy, problem, setProblem, run } = useAction();
  const add = (item: ContextRef) => run(async () => {
    const why = await onAdd(item);
    if (why) return setProblem(why);
    // The button goes away with the item.
    if (items.length > 1) title.current?.focus();
    else onLast();
  });

  return (
    <div role="group" aria-labelledby={id} className="my-2 space-y-1.5 rounded-lg border border-line bg-surface p-2 text-xs">
      <div ref={title} id={id} tabIndex={-1} className="outline-hidden">O agente sugere para o contexto da tarefa</div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <button key={`${item.file}/${item.nodeId}`} type="button" className="task-context" aria-disabled={busy}
            aria-label={`Adicionar ${item.name} ao contexto`} title={`Adicionar ao contexto · ${item.file}`} onClick={() => void add(item)}>
            <Plus aria-hidden="true" />
            <span className="truncate">{item.name}</span>
          </button>
        ))}
      </div>
      {problem && <Problem text={problem} className="my-0!" />}
    </div>
  );
}
