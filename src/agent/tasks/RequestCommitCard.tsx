import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GitCommitHorizontal, Undo2 } from "lucide-react";
import type { AgentResult } from "../../types";
import { describe } from "../CodeHistory";
import { Names, Problem, TaskDialog, useAction } from "./TaskDialog";
import type { TaskController } from "./useTasks";

/** The commit that a request left in the open task, and the way back to before it while it is there. */
export function RequestCommitCard({ commit: { request, title, files, withheld }, tasks, wait }: {
  commit: NonNullable<AgentResult["task"]>;
  tasks: TaskController;
  /** Why it cannot go back now. */
  wait: string;
}) {
  /** What leaves with this one, while the question is open. */
  const [later, setLater] = useState<string[] | null>(null);
  const { busy, problem, setProblem, run } = useAction();
  const gone = useRef<HTMLParagraphElement>(null);
  const wentBack = useRef(false);
  // The button that had the focus went away with the request.
  useEffect(() => {
    if (later || !wentBack.current) return;
    wentBack.current = false;
    gone.current?.focus();
  }, [later]);
  if (!request && !files.length) return null;

  const ask = (id: string) => run(async () => {
    const requests = await tasks.requestsAfter(id);
    // The other chat of the task has requests too.
    setLater(requests.map(({ area, title }) => `${area === "design" ? "Designer" : "Tarefas"} · ${title}`));
  });
  const goBack = (id: string) => run(async () => {
    const why = await tasks.goBack(id, title);
    if (why) setProblem(why);
    else {
      wentBack.current = true;
      setLater(null);
    }
  });
  const known = tasks.current?.requests.find(({ id }) => id === request);

  return (
    <div className="my-2 space-y-1.5 rounded-lg border border-line bg-surface p-2 text-xs">
      <div className="flex items-start gap-1.5 text-ink">
        <GitCommitHorizontal size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0">Commit · {title}</span>
      </div>
      <details>
        <summary>{files.length === 1 ? "1 arquivo alterado" : `${files.length} arquivos alterados`} neste pedido</summary>
        <ul className="braid-scroll max-h-40 overflow-auto" aria-label="Arquivos do pedido">
          {describe(files).map((label) => <li className="break-all py-1" key={label}>{label}</li>)}
        </ul>
      </details>
      {withheld.length > 0 && <div>
        Ficam fora do resultado da tarefa:
        <Names label="Fora do resultado da tarefa" names={withheld} />
      </div>}
      {known?.undone && <p ref={gone} tabIndex={-1} className="m-0! outline-hidden">Este pedido já saiu da tarefa</p>}
      {known && !known.undone && tasks.current?.state === "active" && (
        // Not off while it reads, which would drop the focus.
        <button type="button" disabled={!!wait} aria-disabled={busy} aria-label={`Voltar este pedido: ${title}`}
          title={wait || undefined} onClick={() => void ask(known.id)}>
          <Undo2 aria-hidden="true" /> Voltar este pedido
        </button>
      )}
      {problem && !later && <Problem text={problem} className="my-0!" />}
      {/* Out of the log of the chat, which reads aloud what enters it. */}
      {later && request && createPortal(
        <TaskDialog title="Voltar um pedido" about={title} busy={busy} problem={problem} answers close="Cancelar"
          action={{ label: "Voltar este pedido", running: "Voltando…" }}
          onSubmit={() => void goBack(request)} onClose={() => { setProblem(""); setLater(null); }}>
          <p>Voltar ao que havia antes deste pedido? {later.length > 0 && "Os pedidos seguintes também saem. "}Nada é apagado do histórico: o Braid cria um commit novo.</p>
          {later.length > 0 && <div>
            <p>Pedidos seguintes:</p>
            <Names label="Pedidos seguintes" names={later} />
          </div>}
          <p>O que você mudou à mão depois deste pedido também sai dos arquivos e fica no histórico.</p>
        </TaskDialog>,
        document.body,
      )}
    </div>
  );
}
