import { useEffect, useRef, useState } from "react";
import { fileIn } from "../../lib/tasks";
import { api } from "../../lib/tauri";
import type { ProjectGit, StartChoice, StartOffer, Task, WorkspaceSnapshot } from "../../types";
import { describe } from "../CodeHistory";
import { plainError } from "../runProject";

/** The backend offers at most this many local files. */
const LOCAL_FILES_LIMIT = 100;
const field = "mt-1 w-full rounded-lg border border-edge bg-panel px-2.5 py-2 text-[13px] text-ink";
const box = "braid-scroll mt-1 max-h-32 overflow-y-auto rounded-lg border border-line px-3 py-1.5 font-mono text-[11px] break-all";
const choices = [
  [true, "Levar para a tarefa. A pasta do projeto não muda."],
  [false, "Começar sem elas. A tarefa parte só do que está no Git."],
] as const;

/** What the project needs before the draft can start, in order: Git, unsaved `.fig` files, then the offer. */
export function StartTaskDialog({ task, workspace, onSave, onStart, onClose }: {
  task: Task;
  workspace: WorkspaceSnapshot;
  /** Saves one document as the person does. Answers `true` when it is on disk, and why it is not. */
  onSave: (docId: string) => Promise<true | string>;
  /** Answers why the task did not start. */
  onStart: (task: Task, choice: StartChoice) => Promise<string | null>;
  onClose: () => void;
}) {
  const [git, setGit] = useState<ProjectGit | null>(null);
  const [offer, setOffer] = useState<StartOffer | null>(null);
  const [carry, setCarry] = useState<boolean | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // With a task open, leaving it saves the files of its copy.
  const { targetRepoPath } = workspace;
  const unsaved = workspace.task || !targetRepoPath ? [] : workspace.documents.filter((doc) =>
    doc.filePath && fileIn(targetRepoPath, doc.filePath) && workspace.history?.[doc.id]?.dirty);
  const ready = git?.status === "ready" && !!git.identity;
  const identity = git && (git.status === "missing" || git.status === "ready") && !git.identity;
  const step = !git ? "reading" : !ready ? git.status : unsaved.length ? "save" : offer ? "offer" : "reading";
  // The backend refuses a first commit without files, or with only the `.gitignore` that it proposes.
  const empty = git?.status === "missing" && git.total <= git.files.filter((file) => git.lacksIgnore && file === ".gitignore").length;
  const title = step === "missing" ? "Iniciar Git" : step === "ready" ? "Nome e e-mail do Git"
    : step === "save" ? "Salvar os arquivos do design"
    : step === "inside" || step === "blocked" ? "Não é possível começar" : "Começar a tarefa";

  const readGit = () => api.projectGit().then(setGit, (err) => setProblem(plainError(err)));
  /** Keeps what the person chose, as far as it still exists. */
  const readOffer = () => api.taskStartOffer(task.id).then((next) => {
    setOffer(next);
    setChosen((current) => current.filter((file) => next.localFiles.includes(file)));
  }, (err) => setProblem((current) => current || plainError(err)));

  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.showModal();
    void readGit();
    // Leaving the page while open, the dialog does not return the focus on its own.
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus(); };
  }, []);
  // The offer is read after the files are saved, which changes its revision.
  const due = ready && !unsaved.length;
  useEffect(() => { if (due) void readOffer(); }, [due]);
  // The heading of each step is another element, so that it is read when it takes the focus.
  useEffect(() => heading.current?.focus(), [step]);
  // What had the focus may go away with an answer.
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, [busy, offer]);

  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch (err) {
      setProblem(plainError(err));
    }
    setBusy(false);
  }

  async function save() {
    for (const doc of unsaved) {
      const saved = await onSave(doc.id);
      if (saved !== true) return setProblem(`“${doc.name}” não foi salvo. A tarefa não começou. ${saved}`.trim());
    }
  }

  async function start(offer: StartOffer) {
    const why = await onStart(task, { carry: carry === true, localFiles: chosen, revision: offer.revision });
    if (!why) return;
    setProblem(why);
    // The folder may be another one than the person saw.
    await readOffer();
  }

  const undecided = step === "offer" && offer!.changes.length > 0 && carry === null;
  const action = empty ? null : step === "missing" ? ["Iniciar Git", "Iniciando…"]
    : step === "ready" ? ["Gravar e continuar", "Gravando…"]
    : step === "save" ? ["Salvar e continuar", "Salvando…"]
    : step === "offer" ? ["Começar", "Começando…"] : null;

  return (
    <dialog
      ref={dialog}
      className="braid-dialog"
      aria-labelledby="start-task-title"
      // Kept from closing while something runs: a second Escape would not ask `cancel`.
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (!busy) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      // Closed anyway, it comes back while something runs, and otherwise goes away for good.
      onClose={() => { if (busy) dialog.current?.showModal(); else onClose(); }}
    >
      <form className="flex min-h-0 flex-col" onSubmit={(event) => {
        event.preventDefault();
        if (!action) return;
        if (step === "missing" || step === "ready") void run(async () => setGit(await api.initProjectGit(name || null, email || null)));
        else if (step === "save") void run(save);
        else if (step === "offer" && !undecided) void run(() => start(offer!));
      }} noValidate>
        <header className="shrink-0 border-b border-line px-6 py-4">
          <h2 key={title} ref={heading} id="start-task-title" tabIndex={-1} className="text-base font-semibold text-ink outline-hidden">{title}</h2>
          <p className="truncate text-xs text-muted" title={task.title}>{task.title}</p>
        </header>
        <div className="braid-scroll min-h-0 flex-auto space-y-4 overflow-y-auto px-6 py-4 text-[13px] leading-relaxed text-body wrap-anywhere">
          {step === "reading" && !problem && <p role="status">Lendo o projeto…</p>}
          {git?.status === "inside" && <>
            <p>Esta pasta faz parte de outro repositório. Para usar tarefas, abra a raiz dele:</p>
            <p className="font-mono text-xs">{git.root}</p>
          </>}
          {git?.status === "blocked" && <p>{git.reason}</p>}
          {git?.status === "missing" && <>
            {empty
              ? <p>Não há arquivos para o primeiro commit. A pasta está vazia ou só tem arquivos que ficam fora do Git.</p>
              : <>
                <p>
                  O projeto ainda não tem um commit no Git. O Braid prepara o repositório e faz o primeiro commit com{" "}
                  {git.total === 1 ? "1 arquivo" : `${git.total} arquivos`}:
                </p>
                <ul className={box} aria-label="Arquivos do primeiro commit" tabIndex={0}>
                  {git.files.map((file) => <li key={file}>{file}</li>)}
                  {git.total > git.files.length && <li>E mais {git.total - git.files.length}.</li>}
                </ul>
              </>}
            {git.withheld.length > 0 && <div>
              <p>Ficam fora do Git:</p>
              <ul className={box} aria-label="Arquivos fora do Git" tabIndex={0}>{git.withheld.map((file) => <li key={file}>{file}</li>)}</ul>
            </div>}
            {git.lacksIgnore && !empty && <p>O Braid vai criar um .gitignore que deixa de fora dependências, builds e arquivos de ambiente.</p>}
          </>}
          {identity && !empty && <>
            <p>O Git precisa de um nome e um e-mail para os commits. O Braid grava os dois só neste repositório.</p>
            <label className="block text-xs font-medium">
              Nome
              <input className={field} value={name} readOnly={busy} autoComplete="name" onChange={(event) => setName(event.target.value)} />
            </label>
            <label className="block text-xs font-medium">
              E-mail
              <input className={field} type="email" value={email} readOnly={busy} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
            </label>
          </>}
          {step === "save" && <>
            <p>Salve antes de começar: o que não está no arquivo ficaria de fora da tarefa.</p>
            <ul className={box}>{unsaved.map((doc) => <li key={doc.id}>{doc.name}</li>)}</ul>
          </>}
          {step === "offer" && offer && <>
            <p>A tarefa parte da branch <strong>{offer.base}</strong>.</p>
            {offer.changes.length > 0 && <fieldset className="space-y-2" aria-disabled={busy}>
              <legend className="font-medium text-ink">Alterações sem commit na pasta</legend>
              <ul className={box} aria-label="Alterações sem commit" tabIndex={0}>
                {describe(offer.changes).map((line) => <li key={line}>{line}</li>)}
              </ul>
              {choices.map(([value, label]) => (
                <label key={label} className="flex gap-2">
                  <input type="radio" name="carry" checked={carry === value} onChange={() => { if (!busy) setCarry(value); }} />
                  {label}
                </label>
              ))}
            </fieldset>}
            {offer.localFiles.length > 0 && <fieldset aria-disabled={busy}>
              <legend className="font-medium text-ink">Arquivos locais para copiar</legend>
              <p>Ficam neste computador e nunca entram em commit.</p>
              {offer.localFiles.length >= LOCAL_FILES_LIMIT && <p>Podem existir outros: o Braid mostra até {LOCAL_FILES_LIMIT}.</p>}
              <div className={box}>
                {offer.localFiles.map((file) => (
                  <label key={file} className="flex gap-2">
                    <input type="checkbox" checked={chosen.includes(file)} onChange={(event) => {
                      if (!busy) setChosen(event.target.checked ? [...chosen, file] : chosen.filter((other) => other !== file));
                    }} />
                    {file}
                  </label>
                ))}
              </div>
            </fieldset>}
            {offer.withheld.length > 0 && <div>
              <p>Não vão como alteração da tarefa, porque o Braid nunca põe em commit:</p>
              <ul className={box} aria-label="Fora do commit" tabIndex={0}>{offer.withheld.map((file) => <li key={file}>{file}</li>)}</ul>
            </div>}
          </>}
        </div>
        <footer className="shrink-0 border-t border-line px-6 py-4 text-[13px] font-medium">
          {problem && <p role="alert" className="mb-2 text-xs wrap-anywhere text-danger">{problem}</p>}
          {undecided && <p id="start-task-reason" className="mb-2 text-xs text-muted">Escolha o que fazer com as alterações.</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="rounded-lg px-4 py-2 hover:bg-hover disabled:opacity-50" disabled={busy} onClick={onClose}>
              {action || step === "reading" ? "Cancelar" : "Fechar"}
            </button>
            {/* Not off while it runs, which would drop the focus. */}
            {action && (
              <button type="submit" className="rounded-lg bg-action px-4 py-2 text-white hover:bg-action-hover disabled:opacity-50 aria-disabled:opacity-50"
                disabled={undecided} aria-disabled={busy} aria-describedby={undecided ? "start-task-reason" : undefined}>
                {action[busy ? 1 : 0]}
              </button>
            )}
          </div>
        </footer>
      </form>
    </dialog>
  );
}
