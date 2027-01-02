import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { renderNodeToDataUrl } from "../../canvas/exporter";
import { fileSize } from "../../lib/projects";
import { conflictRequest, differentLayers, differentScreens, layersOf, screensOf, type DifferentScreen } from "../../lib/tasks";
import { api } from "../../lib/tauri";
import { EditorButton, type EditorLink } from "../../shell/EditorDialog";
import type { TaskConflict } from "../../types";
import { PreviewModal, type PreviewModalPayload } from "../PreviewModal";
import { plainError } from "../runProject";
import { Names, Problem, TaskDialog, useAction } from "./TaskDialog";
import { focusEntry, type ConflictSide, type TaskController, type UpdateAnswer } from "./useTasks";

type Side = Exclude<ConflictSide, "edited">;
const SIDES = ["task", "base"] as const;

const ONLY_NAMES = "só com nomes diferentes";
const amount = (n: number, one: string, many: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? one : many}`;

/** A side always has the name of the task or of the branch. */
const versionOf = (side: Side, base: string) => side === "task" ? "versão da tarefa" : `versão de ${base}`;
function choiceOf(side: Side, { kind, inTask, inBase }: TaskConflict, base: string): string {
  // Without a version in any of them, only moved text is still there.
  if (!inTask && !inBase) return kind === "text" ? "Apagar o arquivo" : "Deixar sem o arquivo";
  return (side === "task" ? inTask : inBase) ? `Manter a ${versionOf(side, base)}` : `Apagar, como ${side === "task" ? "na tarefa" : `em ${base}`}`;
}

/** What happened to the file, in the words of its row. */
function reasonOf({ kind, inTask, inBase }: TaskConflict, base: string): string {
  if (inTask && inBase) return "Mudou nos dois lados";
  if (!inTask && !inBase) return kind === "text" ? "Movido com as marcas de conflito" : "Apagado ou movido nos dois lados";
  const [gone, stays] = inTask ? [`em ${base}`, "na tarefa"] : ["na tarefa", `em ${base}`];
  return kind === "text" ? `Só existe ${stays}` : `Apagado ou movido ${gone}`;
}

interface Version {
  /** `null` when this version does not have the screen. */
  screen: { name: string; width: number; height: number; layers: number } | null;
  /** `null` when this version cannot be opened. */
  screens: number | null;
  size: number;
}

interface Versions extends Record<Side, Version> {
  /** `null` when one of the versions cannot be opened. */
  different: DifferentScreen[] | null;
  /** The one of them that the pictures show. */
  shown?: DifferentScreen;
  /** How many layers of the screen are not the same, when both versions have it. */
  layers: number | null;
  /** Of the larger one, so that both have the same scale. */
  width: number;
  height: number;
}

/** The first screen that does not look the same in the two versions of a `.fig`, one beside the other. */
function FigVersions({ path, base, wait, visible, reads, onOpen, choice }: {
  path: string;
  base: string;
  /** Why nothing can be chosen now. The agent may be writing the file. */
  wait: string;
  /** Behind the Designer, the file can become another one. */
  visible: "canvas" | "code" | null;
  /** Changes when the file may be another one. */
  reads: number;
  onOpen: (picture: PreviewModalPayload) => void;
  choice: (side: Side, off: boolean) => ReactNode;
}) {
  const [versions, setVersions] = useState<Versions | null>(null);
  /** Empty when the version could not be drawn. */
  const [pictures, setPictures] = useState<Partial<Record<Side, string>>>({});
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);

  // Again whenever something else had the file: what is on screen is what the choice keeps.
  useEffect(() => {
    if (wait || !visible) return;
    let active = true;
    setProblem("");
    setVersions(null);
    setPictures({});
    void (async () => {
      const read = await api.taskFigVersions(path);
      if (!active) return;
      const { task, base } = read;
      const found = { task: task && screensOf(task), base: base && screensOf(base) };
      const different = task && base && differentScreens(task, base);
      const shown = different?.find(({ looksSame }) => !looksSame) ?? different?.[0];
      const screenOf = (side: Side) => found[side]?.find((screen) => screen.id === shown?.id);
      const both = { task: screenOf("task"), base: screenOf("base") };
      const version = (side: Side): Version => {
        const screen = both[side];
        return {
          screen: screen ? { name: screen.name, width: screen.width, height: screen.height, layers: layersOf(screen).size } : null,
          screens: found[side]?.length ?? null,
          size: side === "task" ? read.taskSize : read.baseSize,
        };
      };
      const larger = (measure: "width" | "height") => Math.max(both.task?.[measure] ?? 1, both.base?.[measure] ?? 1);
      const [width, height] = [larger("width"), larger("height")];
      setVersions({
        task: version("task"), base: version("base"), width, height, different, shown,
        layers: both.task && both.base ? differentLayers(both.task, both.base) : null,
      });
      const images = { ...task?.images, ...base?.images };
      for (const side of SIDES) {
        const screen = both[side];
        if (!screen) continue;
        // The screen answers between one picture and the other.
        await new Promise((resolve) => setTimeout(resolve));
        if (!active) return;
        const drawn = await renderNodeToDataUrl(screen, images, Math.min(2, 1600 / width, 8000 / height)).catch(() => null);
        if (!active) return;
        setPictures((current) => ({ ...current, [side]: drawn?.dataUrl ?? "" }));
      }
    })().catch((err) => { if (active) setProblem(plainError(err)); });
    return () => { active = false; };
  }, [path, wait, visible, reads, attempt]);

  const { different, shown } = versions ?? {};
  const others = different?.filter((screen) => screen !== shown) ?? [];
  return <>
    {problem && <p role="alert" className="text-danger">
      Não foi possível mostrar as duas versões: {problem}{" "}
      <button type="button" disabled={!!wait} onClick={() => setAttempt(attempt + 1)}>Tentar de novo</button>
    </p>}
    {!versions && !problem && !wait && <p role="status">Lendo as duas versões…</p>}
    {versions && <p>
      {!different ? "As telas só podem ser comparadas quando as duas versões abrem."
        : !shown ? "As telas são iguais nas duas versões. A diferença está em outra parte do arquivo."
        : <>
          {different.length === 1 ? "1 tela é diferente: " : `${different.length.toLocaleString("pt-BR")} telas são diferentes. Aqui está `}
          “{shown.name}”, {shown.only ? `que só existe na ${versionOf(shown.only, base)}` : shown.looksSame ? ONLY_NAMES
            : `com ${amount(versions.layers!, "camada diferente", "camadas diferentes")}`}.
        </>}
    </p>}
    {others.length > 0 && <div>
      <p>As outras:</p>
      <Names label="Outras telas diferentes" names={others.map(({ name, only, looksSame }) =>
        `${name}${only ? `, só na ${versionOf(only, base)}` : looksSame ? `, ${ONLY_NAMES}` : ""}`)} />
    </div>}
    {/* A long screen scrolls with the other one, and the names and the choices stay. */}
    <div role="group" aria-label="Qual versão fica" tabIndex={0} className="braid-scroll grid max-h-[50vh] grid-cols-2 gap-x-2 overflow-y-auto rounded-lg border border-line px-2">
      {SIDES.map((side) => {
        const version = versions?.[side];
        const screen = version?.screen;
        const picture = pictures[side];
        const label = versionOf(side, base);
        const title = label[0].toUpperCase() + label.slice(1);
        return (
          <figure key={side} aria-label={title} className="flex min-w-0 flex-col">
            <figcaption className="sticky top-0 z-10 bg-panel pt-2 pb-1.5 wrap-anywhere">
              <span className="block font-semibold text-ink">{title}</span>
              {/* Without a picture, it is all there is to tell the versions apart. */}
              {version && !picture && `${path.split("/").at(-1)}, `}
              {version && [fileSize(version.size), version.screens !== null && amount(version.screens, "tela", "telas")].filter(Boolean).join(", ")}
            </figcaption>
            <div className="flex-1">
              {versions && screen && (picture
                ? <button type="button" className="block! p-0!" style={{ width: `${(screen.width / versions.width) * 100}%` }}
                    aria-label={`Ampliar ${screen.name} na ${label}`} title="Ampliar"
                    onClick={() => onOpen({ kind: "capture", title: `${screen.name} na ${label}`, png: picture, width: screen.width, height: screen.height })}>
                    <img src={picture} className="w-full bg-white shadow-sm outline outline-line"
                      alt={`${screen.name} na ${label}, ${Math.round(screen.width)} × ${Math.round(screen.height)}, com ${amount(screen.layers, "camada", "camadas")}`} />
                  </button>
                : <p>{picture === "" ? "Não foi possível desenhar esta tela." : "Desenhando…"}</p>)}
              {version?.screens === null && <p>Não foi possível abrir esta versão.</p>}
              {version && !screen && shown && <p>Esta versão não tem a tela “{shown.name}”.</p>}
            </div>
            <div className="sticky bottom-0 bg-panel py-2">{choice(side, !versions && !problem)}</div>
          </figure>
        );
      })}
    </div>
    <p>O arquivo inteiro fica como na versão que você escolher.</p>
  </>;
}

/** What a choice or the cancel would discard. */
interface Question {
  title: string;
  about: string;
  text: string;
  action: string;
  /** With the names that the person accepted to lose. */
  request: (discard: string[]) => Promise<UpdateAnswer>;
  path?: string;
}

/** In the place of the conversation: what is left to choose in the update of the open task. */
export function ConflictPanel({ controller, wait, visible, editorLink, start, onAsk }: {
  controller: TaskController;
  /** Why nothing can be chosen now. */
  wait: string;
  /** Not behind another view. */
  visible: "canvas" | "code" | null;
  editorLink: EditorLink;
  /** Comes first in the header. */
  start: ReactNode;
  /** Puts the text in the field of the conversation, for the person to send. */
  onAsk: (text: string) => void;
}) {
  const task = controller.current!;
  const base = task.base!.branch;
  const conflicts = controller.conflicts!;
  const texts = conflicts.filter(({ kind }) => kind === "text");
  const choices = conflicts.filter(({ kind }) => kind !== "text");
  const [open, setOpen] = useState(conflicts.length === 1 ? conflicts[0].path : null);
  const [question, setQuestion] = useState<Question & { lost: string[] } | null>(null);
  const [picture, setPicture] = useState<PreviewModalPayload | null>(null);
  const [reads, setReads] = useState(0);
  const { busy, problem, setProblem, run } = useAction();
  const heading = useRef<HTMLHeadingElement>(null);
  /** The file after the one that is resolved, or `""`. */
  const next = useRef<string | null>(null);
  const id = useId();
  useEffect(() => focusEntry(heading.current), []);
  useEffect(() => {
    if (busy || next.current === null) return;
    focusEntry(document.getElementById(`${id}-${next.current}`) ?? heading.current);
    next.current = null;
  }, [busy]);

  const attempt = (asked: Question, accepted: string[] = []) => run(async () => {
    const { problem, lost } = await asked.request(accepted);
    if (problem) return setProblem(problem);
    // Before it answered, it saved the open documents.
    if (lost.length) setReads((count) => count + 1);
    setQuestion(lost.length ? { ...asked, lost } : null);
    if (lost.length && accepted.length) setProblem("Nada foi descartado: a lista mudou. Confira os nomes de novo.");
    if (lost.length || !asked.path) return;
    const files = [...texts, ...choices].map(({ path }) => path);
    next.current = files[files.indexOf(asked.path) + 1] ?? "";
  });
  const choose = (conflict: TaskConflict, side: ConflictSide) => {
    const { path } = conflict;
    // What the person wrote is never lost with it, so this one asks nothing.
    const title = side === "edited" ? "Já resolvi" : choiceOf(side, conflict, base);
    const keeps = side === "task" ? conflict.inTask : conflict.inBase;
    const lacks = !conflict.inTask && !conflict.inBase ? "Nenhum dos dois lados tem" : `${side === "task" ? "A tarefa" : `“${base}”`} não tem`;
    return attempt({
      title, about: path, path,
      text: keeps ? "Este arquivo foi editado depois da atualização, e nenhuma das duas versões tem o que foi escrito. Essa edição se perde:"
        : `${lacks} este arquivo. Ele é apagado, com o que está nele:`,
      action: keeps ? `Descartar e ${title[0].toLowerCase()}${title.slice(1)}` : "Apagar o arquivo",
      request: (discard) => controller.resolve(path, side, discard),
    });
  };
  const cancel = () => attempt({
    title: "Cancelar a atualização", about: task.title, action: "Descartar e cancelar a atualização",
    text: "A tarefa volta ao que era antes da atualização. O que foi escrito depois dela nestes arquivos se perde:",
    request: controller.cancelUpdate,
  });

  // Not off while something runs, which would drop the focus.
  const button = (label: string, onClick: () => unknown, className = "border border-line", off = false) => (
    <button type="button" className={`${className} aria-disabled:opacity-50`} disabled={!!wait || off} aria-disabled={busy}
      title={wait || undefined} onClick={onClick}>
      {label}
    </button>
  );
  const sides = (conflict: TaskConflict) =>
    // Without a version in any of them, both do the same.
    (conflict.inTask || conflict.inBase ? SIDES : ["task"] as const).map((side) => <span key={side} className="contents">
      {button(choiceOf(side, conflict, base), () => choose(conflict, side))}
    </span>);
  const row = (conflict: TaskConflict) => {
    const { path, kind, inTask, inBase } = conflict;
    const expanded = open === path;
    return (
      <li key={path} className="rounded-lg border border-line">
        <button type="button" id={`${id}-${path}`} className="w-full justify-between! gap-2! text-left" aria-expanded={expanded}
          onClick={() => setOpen(expanded ? null : path)}>
          <span className="min-w-0 wrap-anywhere">
            <span className="block text-ink">{path}</span>{" "}
            <span className="block text-[11px] font-normal text-muted">{reasonOf(conflict, base)}</span>
          </span>
          <ChevronDown className={expanded ? "rotate-180" : ""} aria-hidden="true" />
        </button>
        {expanded && (
          <div className="space-y-2 px-2 pb-2 wrap-anywhere">
            {kind === "text" && <>
              <p>
                No arquivo, a versão da tarefa está entre <code>{"<<<<<<<"}</code> e <code>=======</code>, e a de {base},
                entre <code>=======</code> e <code>{">>>>>>>"}</code>. Junte as duas, apague as marcas e salve.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <EditorButton link={editorLink} target={{ path }} />
                {button("Já resolvi", () => choose(conflict, "edited"))}
              </div>
              <p>Um texto salvo sem as marcas conta como resolvido mesmo sem este botão, e a última escolha termina a atualização.</p>
              <p>
                {inTask && inBase ? "Ou fique com um lado inteiro:"
                  : !inTask && !inBase ? "Nenhum dos dois lados tem um arquivo com este nome: o texto foi movido com as marcas. Se ele não serve mais, apague o arquivo:"
                  : `Ou fique com a ${versionOf(inTask ? "task" : "base", base)} inteira, ou apague o arquivo, que ${inTask ? `“${base}”` : "a tarefa"} não tem:`}
              </p>
            </>}
            {kind === "fig"
              ? <FigVersions path={path} base={base} wait={wait} visible={visible} reads={reads} onOpen={setPicture} choice={(side, off) =>
                  button(choiceOf(side, conflict, base), () => choose(conflict, side), "w-full border border-line", off)} />
              : <>
                {kind === "choice" && <p>
                  {inTask === inBase ? (inTask ? "O Git não junta as duas versões deste arquivo. A que você não escolher sai da tarefa."
                    : "Nenhum dos dois lados tem mais este arquivo neste lugar.")
                    : inTask ? `“${base}” apagou ou moveu este arquivo, e a tarefa mudou o conteúdo dele.`
                    : `A tarefa apagou ou moveu este arquivo, e “${base}” mudou o conteúdo dele.`}
                </p>}
                <div role="group" aria-label="Qual versão fica" className="flex flex-wrap gap-1.5">{sides(conflict)}</div>
              </>}
          </div>
        )}
      </li>
    );
  };

  return <>
    <div className="agent-root agent-chat"
      // An answer changes what is under the pointer and the focus: the rest of the same gesture is not for it.
      onKeyDown={(event) => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}
      onClickCapture={(event) => {
        if (event.detail < 2) return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <header className="agent-header">
        {start}
        <h2 ref={heading} tabIndex={-1}>Resolver conflitos com “{base}”</h2>
      </header>
      <div className="braid-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-xs leading-relaxed text-body">
        <div>
          <p role="status" className="font-medium text-ink">
            {!conflicts.length ? "Não falta escolher nada." : conflicts.length === 1 ? "Falta 1 arquivo." : `Faltam ${conflicts.length} arquivos.`}
          </p>
          <p className="text-muted">
            {conflicts.length ? `A tarefa e “${base}” mudaram as mesmas coisas. Quando não faltar nenhum arquivo, a atualização termina.`
              : `Termine a atualização para a tarefa receber o que está em “${base}”.`}
          </p>
          {wait && <p role="status" className="mt-2">{wait}</p>}
        </div>
        {!conflicts.length && button("Terminar atualização", () => attempt({ title: "", about: "", text: "", action: "", request: controller.updateTask }), "primary")}
        {texts.length > 0 && (
          <section aria-label="Textos" className="space-y-2">
            <p>Em arquivos de texto, o agente pode juntar as duas versões. O pedido vai para o campo da conversa, e você envia.</p>
            {button("Pedir ao agente", () => { if (!busy) onAsk(conflictRequest(texts.map(({ path }) => path), base, task.branch ?? "")); }, "primary")}
            <ul className="space-y-1.5">{texts.map(row)}</ul>
          </section>
        )}
        {choices.length > 0 && (
          <section aria-label="Só você escolhe" className="space-y-2">
            <p>O agente não resolve arquivos .fig, binários ou apagados. Escolha você qual versão fica.</p>
            <ul className="space-y-1.5">{choices.map(row)}</ul>
          </section>
        )}
      </div>
      <footer className="border-t border-line px-4 py-2 text-xs">
        {problem && !question && <Problem text={problem} className="mb-1" />}
        {button("Cancelar atualização", cancel, "text-muted!")}
      </footer>
      {question && (
        <TaskDialog title={question.title} about={question.about} busy={busy} problem={problem} answers close="Voltar"
          action={{ label: question.action, running: "Descartando…", danger: true }}
          onSubmit={() => attempt(question, question.lost)} onClose={() => { setProblem(""); setQuestion(null); }}>
          <p>{question.text}</p>
          <Names label="O que se perde" names={question.lost} />
        </TaskDialog>
      )}
    </div>
    {/* Out of the panel, where a second click counts. */}
    <PreviewModal payload={picture} onClose={() => setPicture(null)} />
  </>;
}
