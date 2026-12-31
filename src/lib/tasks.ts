import type { ContextRef, FigNode, ParsedFigDocument, Task, WorkspaceSnapshot } from "../types";
import { lastBlock } from "./agentMarkdown.ts";
import { findNodeWithParent } from "./layerTree.ts";

/** Agente trabalhando | Aguardando você. */
export type TaskNotice = "working" | "waiting" | null;

/** Why the repository cannot change while a task is open. */
export const IN_TASK = "Para trocar de repositório, abra a Conversa livre em Tarefas.";

/** Why nothing else starts while the folder changes. */
export const OPENING_FOLDER = "Aguarde a abertura terminar.";

/** Why nothing else starts while an update changes the files of the open task. */
export const UPDATING_TASK = "Aguarde a atualização da tarefa.";

/** How `check_copy` in `src-tauri/src/workspace/task/switch.rs` starts, for the open task. */
export const COPY_GONE = "A cópia desta tarefa foi apagada.";

export const isCopyGone = (error: unknown) => String(error).includes(COPY_GONE);

type Folder = Pick<WorkspaceSnapshot, "targetRepoPath" | "task">;

const finished = ({ state }: Task) => state === "done" || state === "discarded";

export const visibleTasks = (tasks: Task[], filter: "active" | "finished"): Task[] =>
  tasks.filter((task) => finished(task) === (filter === "finished"));

/** Of the open task: the agents work only in the open folder. */
export function taskNotice(busy: boolean, questions: number): TaskNotice {
  if (questions) return "waiting";
  return busy ? "working" : null;
}

/** `updating`: an update of the task from its base is open, maybe with nothing left to choose. */
export function nextAction(task: Task, updating: boolean): "conclude" | "resolve" | null {
  if (task.state !== "active") return null;
  return updating ? "resolve" : "conclude";
}

/** For the agent, which receives all the text files at once. The person reads it before sending. */
export const conflictRequest = (files: string[], base: string, branch: string): string =>
  `Resolva os conflitos da atualização desta tarefa. O Braid trouxe a branch “${base}” para “${branch}”, e os dois lados mudaram os mesmos trechos destes arquivos:

${files.map((file) => `- ${file}`).join("\n")}

Entre <<<<<<< e ======= está a versão da tarefa. Entre ======= e >>>>>>> está a versão de “${base}”. Em cada arquivo, junte as duas mudanças sem perder o que cada lado queria e apague todas as marcas. Não mude outros arquivos em conflito nem execute git add ou git commit: o Braid confere as marcas e termina a atualização.`;

/** What each reading of the same file makes again. */
const READING = ["docId", "sourceDocId"];

/** `skip` is for the two themselves, and `inside` for everything in them. */
function same(a: unknown, b: unknown, skip = READING, inside = READING): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = (value: object) => Object.keys(value).filter((key) => !skip.includes(key));
  const own = keys(left);
  // The keys of a map come in any order.
  return own.length === keys(right).length && own.every((key) => key in right && same(left[key], right[key], inside, inside));
}

/** Where a screen is in its page does not change how it looks. */
const PLACE = [...READING, "x", "y"];

export const screensOf = (doc: ParsedFigDocument): FigNode[] => doc.pages.flatMap((page) => page.children);

export interface DifferentScreen {
  id: string;
  name: string;
  /** The only version that has it. */
  only: "task" | "base" | null;
  /** Only names changed, which no picture shows. */
  looksSame: boolean;
}

/** The screens that are not the same in both versions of a `.fig`, or are in only one. */
export function differentScreens(task: ParsedFigDocument, base: ParsedFigDocument): DifferentScreen[] {
  const [ours, theirs] = [task, base].map((doc) => new Map(screensOf(doc).map((screen) => [screen.id, screen])));
  return [...new Set([...ours.keys(), ...theirs.keys()])].flatMap((id) => {
    const [mine, other] = [ours.get(id), theirs.get(id)];
    if (same(mine, other, PLACE)) return [];
    const only = !other ? "task" : !mine ? "base" : null;
    return { id, name: (mine ?? other)!.name, only, looksSame: same(mine, other, [...PLACE, "name"], [...READING, "name"]) };
  });
}

/** A screen and everything in it, by id. */
export function layersOf(screen: FigNode, found = new Map<string, FigNode>()): Map<string, FigNode> {
  found.set(screen.id, screen);
  screen.children.forEach((child) => layersOf(child, found));
  return found;
}

/** How many layers are not the same in the two versions of a screen, or are in only one. */
export function differentLayers(task: FigNode, base: FigNode): number {
  const [ours, theirs] = [layersOf(task), layersOf(base)];
  return [...new Set([...ours.keys(), ...theirs.keys()])].filter((id) =>
    !same(ours.get(id), theirs.get(id), [...(id === task.id ? PLACE : READING), "children"])).length;
}

/** The folder that the person opened. With a task open, `targetRepoPath` is its copy. */
export const projectPathOf = ({ task, targetRepoPath }: Folder): string | null => task?.projectPath ?? targetRepoPath;

/** The path of `file` from `folder`, as a task keeps it. `null` when it is elsewhere. */
export function fileIn(folder: string, file: string): string | null {
  const rest = file.startsWith(folder) ? file.slice(folder.length) : "";
  return /^[\\/]/.test(rest) ? rest.slice(1).replaceAll("\\", "/") : null;
}

const SUGGESTIONS_LIMIT = 5;

/** The layers of the last `braid-context` block of an answer that are in the `documents` of `folder` and not in
 * `chosen`. The answer is not trusted: it only points to a layer, whose name comes from the design. */
export function contextSuggestions(answer: string, documents: ParsedFigDocument[], chosen: ContextRef[], folder: string): ContextRef[] {
  let items: unknown;
  try {
    items = JSON.parse(lastBlock(answer, "braid-context")?.text ?? "[]");
  } catch {
    return [];
  }
  const found: ContextRef[] = [];
  const isIn = (list: ContextRef[], file: string, nodeId: string) => list.some((other) => other.file === file && other.nodeId === nodeId);
  // Each item goes through a whole document, and the list can have any length.
  for (const item of Array.isArray(items) ? items.slice(0, 50) : []) {
    const { file, nodeId } = (item ?? {}) as Record<string, unknown>;
    if (typeof file !== "string" || typeof nodeId !== "string") continue;
    if (isIn(found, file, nodeId)) continue;
    const doc = documents.find(({ filePath }) => filePath && fileIn(folder, filePath) === file);
    const node = doc && screensOf(doc).map((screen) => findNodeWithParent(screen, nodeId)?.node).find(Boolean);
    if (node && found.push({ file, nodeId, name: node.name.trim() || nodeId }) === SUGGESTIONS_LIMIT) break;
  }
  // After the limit: no other one takes the place of the one that was added.
  return found.filter(({ file, nodeId }) => !isIn(chosen, file, nodeId));
}

/** What this computer remembers about a file is of the project, and not of the copy of a task. */
export function fileInProject({ task, targetRepoPath }: Folder, file: string): string {
  return task && targetRepoPath && fileIn(targetRepoPath, file) !== null
    ? task.projectPath + file.slice(targetRepoPath.length) : file;
}

export interface DiffRun {
  /** `file`: what comes before the first change of a file. `place`: where the next lines are. */
  kind: "file" | "place" | "added" | "removed" | "same";
  text: string;
}

/** The lines of a diff joined by kind, since an element for each one would make a long diff slow. */
export function diffRuns(diff: string): DiffRun[] {
  const runs: DiffRun[] = [];
  let inFile = false;
  for (const line of diff.match(/.*\n|.+$/g) ?? []) {
    const place = line.startsWith("@@");
    // `---` and `+++` name the file here. Further on, they are lines that start with `--` or `++`.
    inFile = line.startsWith("diff --git ") || (inFile && !place);
    const kind = inFile ? "file" : place ? "place" : line[0] === "+" ? "added" : line[0] === "-" ? "removed" : "same";
    const last = runs.at(-1);
    if (last?.kind === kind) last.text += line;
    else runs.push({ kind, text: line });
  }
  return runs;
}
