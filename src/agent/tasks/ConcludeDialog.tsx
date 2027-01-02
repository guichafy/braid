import { memo, useEffect, useState } from "react";
import { diffRuns, isCopyGone, type DiffRun } from "../../lib/tasks";
import type { Task, TaskBlocker, TaskReview } from "../../types";
import { describe } from "../CodeHistory";
import { plainError } from "../runProject";
import { box, Names, TaskDialog, useAction } from "./TaskDialog";

const colors: Record<DiffRun["kind"], string> = {
  file: "bg-surface font-semibold text-ink", place: "text-accent", added: "bg-success/10 text-success",
  removed: "bg-danger/10 text-danger", same: "",
};

/** More runs than this take long to draw, and the `+` and `-` still tell the lines apart. */
const COLORED_RUNS = 20_000;

/** Drawn once: a tick in the dialog must not go through a long diff again. */
const Diff = memo(function Diff({ text }: { text: string }) {
  const runs = diffRuns(text);
  const shown: DiffRun[] = runs.length > COLORED_RUNS ? [{ kind: "same", text }] : runs;
  return (
    <pre role="region" aria-label="Diferença" tabIndex={0}
      className="braid-scroll mt-1 max-h-72 overflow-auto rounded-lg border border-line py-1.5 font-mono text-[11px]">
      <code className="block w-max min-w-full">
        {shown.map(({ kind, text }, index) => (
          <span key={index} data-kind={kind} className={`block px-3 ${colors[kind]}`}>{text}</span>
        ))}
      </code>
    </pre>
  );
});

/** Why the task cannot be concluded now, and what to do. The same reasons as in `conclude.rs`. */
function Blocked({ blocker, base }: { blocker: TaskBlocker; base: string }) {
  switch (blocker.kind) {
    case "otherBranch":
      return <p>
        {blocker.current ? `A pasta do projeto está na branch “${blocker.current}”.` : "A pasta do projeto está fora de qualquer branch (HEAD solto)."}{" "}
        Volte para “{base}”, a base desta tarefa, e confira de novo.
      </p>;
    case "otherWorktree":
      return <>
        <p>“{base}”, a base desta tarefa, está aberta em outra pasta. Troque de branch lá e confira de novo:</p>
        <p className="font-mono text-xs">{blocker.path}</p>
      </>;
    case "unfinished":
      return <p>Há uma operação do Git pela metade na pasta do projeto. Termine ou cancele essa operação e confira de novo.</p>;
    case "folderChanges":
      return <>
        {blocker.files.length > 0 && <div>
          <p>
            A tarefa trocaria ou apagaria estes arquivos, e só a pasta do projeto tem a versão deles que está lá.
            Guarde ou desfaça essas alterações e confira de novo:
          </p>
          <Names label="Alterados na pasta do projeto" names={blocker.files} />
        </div>}
        {blocker.missing.length > 0 && <div>
          <p>
            A tarefa muda estes arquivos, e eles não estão mais na pasta do projeto. Traga cada um de volta com{" "}
            <code>git restore &lt;arquivo&gt;</code>, ou coloque o arquivo lá de novo, e confira de novo:
          </p>
          <Names label="Fora da pasta do projeto" names={blocker.missing} />
        </div>}
      </>;
    case "markers":
      return <div>
        <p>
          Estes arquivos da tarefa ainda têm marcas de conflito, e elas iriam para a branch “{base}”.
          Peça ao agente para resolver o conflito, ou resolva no editor, e confira de novo:
        </p>
        <Names label="Com marcas de conflito" names={blocker.files} />
      </div>;
    case "baseGone":
      return <p>
        A branch “{base}”, base desta tarefa, não existe mais no repositório ou não tem um commit em comum com a tarefa.
        Traga de volta a branch de onde a tarefa partiu e confira de novo, ou descarte a tarefa.
      </p>;
  }
}

/** What the review brought, for who does not see the dialog change. */
const news = { "": "", read: "As alterações da tarefa foram lidas.", same: "Nada mudou desde a última conferência." };

const nameOf = (path: string) => (path.endsWith("/") ? `${path} (pasta inteira)` : path);

/** What happens to a leftover, in the words of the row that chooses it. */
const fate = (replaces: boolean, kept: boolean) =>
  !kept ? `Será apagado.${replaces ? " Marcado, substitui o que a pasta do projeto tem no lugar." : ""}`
    : replaces ? "Substitui o que a pasta do projeto tem no lugar." : "Vai para a pasta do projeto.";

/**
 * Ends a task after its review: one commit in the base, or with `discard` nothing at all. For a task
 * that is over, what is left of it: its copy.
 */
export function ConcludeDialog({ task, discard, unsent, onReview, onRecreate, onEnd, onClose }: {
  task: Task;
  discard: boolean;
  /** There is text in the chats of the task that was not sent. */
  unsent: boolean;
  onReview: (task: Task) => Promise<TaskReview>;
  /** Makes the deleted copy of the open task again. Answers why it did not, and else what was lost. */
  onRecreate: (task: Task) => Promise<{ problem: string | null; lost: string }>;
  /** Answers why the task did not end. */
  onEnd: (task: Task, discard: boolean, revision: string, keep: string[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const [review, setReview] = useState<TaskReview | null>(null);
  const [keep, setKeep] = useState<string[]>([]);
  const [brought, setBrought] = useState<keyof typeof news>("");
  const [gone, setGone] = useState(false);
  const [lostWithCopy, setLostWithCopy] = useState("");
  const { busy, problem, setProblem, run } = useAction();
  const over = task.state !== "active";
  const base = task.base?.branch ?? "";
  // The folder of the project does not matter to a task that is thrown away.
  const blocker = discard ? null : review?.blocker;
  const title = gone ? "A cópia foi apagada" : over ? "Terminar a limpeza" : discard ? "Descartar a tarefa"
    : blocker ? "Não é possível concluir agora" : "Concluir a tarefa";

  /** Keeps what the person chose, as far as it still exists and still does the same. */
  async function read() {
    setBrought("");
    try {
      const next = await onReview(task);
      const replaced = review?.leftovers.filter((left) => left.replaces).map((left) => left.path) ?? [];
      setReview(next);
      setKeep((current) => current.filter((path) =>
        next.leftovers.some((left) => left.path === path && (!left.replaces || replaced.includes(path)))));
      setBrought(again && next.revision === review?.revision ? "same" : "read");
      setGone(false);
    } catch (err) {
      if (!isCopyGone(err)) throw err;
      setGone(true);
      setReview(null);
      setProblem("");
    }
  }
  useEffect(() => { read().catch((err) => setProblem(plainError(err))); }, []);

  async function end({ revision }: TaskReview) {
    const why = await onEnd(task, discard, revision, keep);
    if (!why) return;
    setProblem(why);
    // The task or the folder may not be as the person saw. The reason above matters more than a failure here.
    await read().catch(() => {});
  }

  async function recreate() {
    const { problem, lost } = await onRecreate(task);
    if (problem) setProblem(problem);
    if (problem !== "") return;
    setLostWithCopy(lost);
    await read();
  }

  const again = !gone && (!!problem && !review || !!blocker);
  const action = gone ? { label: "Recriar a cópia", running: "Recriando…" }
    : again ? { label: "Conferir de novo", running: "Conferindo…" }
    : !review ? null
    : over ? { label: "Terminar a limpeza", running: "Limpando…", danger: discard }
    : discard ? { label: "Descartar", running: "Descartando…", danger: true }
    : { label: "Concluir", running: "Concluindo…" };

  const reading = !review && !problem && !gone;
  const leftovers = review?.leftovers ?? [];
  // Named once, by what happens to it.
  const withheld = review?.withheld.filter((path) => !leftovers.some((left) => left.path === path)) ?? [];
  const onlyInCopy = [...leftovers.map((left) => nameOf(left.path)), ...(review?.ofBraid ?? [])];
  const nothing = !!review && ![review.files, review.pending, review.withheld, onlyInCopy, review.generated].some((names) => names.length);
  const lost = leftovers.length - keep.length;
  const replaced = leftovers.filter((left) => left.replaces && keep.includes(left.path)).length;
  // Next to the button, since the list may be out of sight.
  const note = [
    lost > 0 && (lost === 1 ? "1 item sem marca será apagado." : `${lost} itens sem marca serão apagados.`),
    replaced > 0 && (replaced === 1 ? "1 item marcado substitui o que está na pasta do projeto."
      : `${replaced} itens marcados substituem o que está na pasta do projeto.`),
  ].filter(Boolean).join(" ");

  return (
    <TaskDialog title={title} about={task.title} busy={busy} problem={problem} action={action} onClose={onClose}
      note={review && !blocker && !discard && note || undefined} close={again || gone ? "Fechar" : "Cancelar"}
      onSubmit={() => void run(() => gone ? recreate() : again ? read() : end(review!))}>
      {/* Always there: a region that comes with its text is not read. */}
      <p role="status" className={reading || brought === "same" ? undefined : "sr-only"}>
        {reading ? "Lendo as alterações da tarefa…" : news[brought]}
      </p>
      {gone && <>
        <p>Sem ela, não dá para conferir a tarefa. O Braid pode recriar a cópia com o que está nos commits da tarefa e nos arquivos .fig abertos.</p>
        <p>Se isso não der certo, abra outro projeto, volte a este e descarte a tarefa na lista.</p>
      </>}
      {lostWithCopy && <p>{lostWithCopy}</p>}
      {blocker && <Blocked blocker={blocker} base={base} />}
      {review && !blocker && <>
        {over ? <p>A tarefa já foi {discard ? "descartada" : `concluída em “${base}”`}. Falta apagar a cópia do projeto que ela usava.</p>
          : discard ? <p>A cópia do projeto e a branch desta tarefa serão apagadas{nothing ? "" : ", com tudo o que está abaixo"}. A pasta do projeto não muda. A conversa da tarefa não abre mais, e não dá para desfazer.</p>
          : <>
            <p aria-label="Integração local" className="break-all rounded-md bg-surface px-3 py-2 font-mono text-xs text-ink">
              De {task.branch ?? task.title} → {base}
            </p>
            {review.files.length
              ? <p>O resultado vira um commit na branch <strong>{base}</strong>, na pasta do projeto.</p>
              : <p>A tarefa não muda nenhum arquivo do projeto, e nenhum commit será feito.</p>}
            <p>Depois, a cópia e a branch da tarefa são apagadas, e a conversa dela não abre mais.</p>
            {review.baseAdvanced && <p>A branch {base} mudou depois que a tarefa começou. As mudanças dela entram primeiro na tarefa.</p>}
          </>}
        {!over && unsent && <p>O texto ainda não enviado na conversa desta tarefa também se perde.</p>}
        {nothing && discard && <p>Nada para listar: a tarefa não mudou nada, ou a cópia e a branch dela não existem mais.</p>}
        {/* First, so that a long list of files does not hide what is lost. */}
        {discard && onlyInCopy.length > 0 && <div>
          <h3 className="font-medium text-ink">Arquivos que só estão na cópia</h3>
          <Names label="Arquivos que só estão na cópia" names={onlyInCopy} />
        </div>}
        {!discard && leftovers.length > 0 && <fieldset aria-disabled={busy}>
          <legend className="font-medium text-ink">Arquivos que só estão na cópia</legend>
          <p>Marque os que vão para a pasta do projeto. Os outros serão apagados.</p>
          {/* The choice of one file does not end the task. */}
          <div className={box} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}>
            {leftovers.map(({ path, replaces }) => {
              const kept = keep.includes(path);
              return (
                <label key={path} className="flex items-start gap-2 py-0.5">
                  <input type="checkbox" checked={kept} onChange={() => {
                    if (!busy) setKeep(kept ? keep.filter((other) => other !== path) : [...keep, path]);
                  }} />
                  <span>{nameOf(path)}{" "}<span className="block font-sans text-muted">{fate(replaces, kept)}</span></span>
                </label>
              );
            })}
          </div>
        </fieldset>}
        {review.generated.length > 0 &&
          <p>As pastas geradas também são apagadas: <span className="font-mono text-xs">{review.generated.join(", ")}</span>.</p>}
        {review.files.length > 0 && <div>
          <h3 className="font-medium text-ink">Arquivos da tarefa ({review.files.length})</h3>
          <Names label="Arquivos da tarefa" names={describe(review.files)} />
        </div>}
        {review.pending.length > 0 && <div>
          <h3 className="font-medium text-ink">Edições sem commit</h3>
          <p>{discard ? "Só existem na cópia." : "Ainda não estão em um commit da tarefa. Também entram no resultado."}</p>
          <Names label="Edições sem commit" names={describe(review.pending)} />
        </div>}
        {withheld.length > 0 && <div>
          <p>{discard ? "Também se perdem estas mudanças, que o Braid não põe em commit:"
            : "Estas mudanças ficam fora do resultado, porque o Braid não as põe em commit:"}</p>
          <Names label="Fora do resultado" names={withheld} />
        </div>}
        {!discard && review.diff && <div>
          <h3 className="font-medium text-ink">Diferença</h3>
          <p>
            {review.diffCut && "Cortada em 512 KB. "}
            O conteúdo de arquivos binários, de ambiente, chaves e credenciais não aparece aqui.
          </p>
          <Diff text={review.diff} />
        </div>}
      </>}
    </TaskDialog>
  );
}
