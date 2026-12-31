import type { Task, WorkspaceSnapshot } from "../types";

/** Agente trabalhando | Aguardando você. */
export type TaskNotice = "working" | "waiting" | null;

/** Why the repository cannot change while a task is open. */
export const IN_TASK = "Para trocar de repositório, abra a Conversa livre em Tarefas.";

/** Why nothing else starts while the folder changes. */
export const OPENING_FOLDER = "Aguarde a abertura terminar.";

/** How `check_copy` in `src-tauri/src/workspace/task/switch.rs` starts, for the open task. */
export const COPY_GONE = "A cópia desta tarefa foi apagada.";

export const isCopyGone = (error: unknown) => String(error).includes(COPY_GONE);

type Folder = Pick<WorkspaceSnapshot, "targetRepoPath" | "task">;

const finished = ({ state }: Task) => state === "done" || state === "discarded";

export const visibleTasks = (tasks: Task[], filter: "active" | "finished"): Task[] =>
  tasks.filter((task) => finished(task) === (filter === "finished"));

/** The agents work only in the open folder, so no other task has a notice. */
export function taskNotice(open: boolean, busy: boolean, questions: number): TaskNotice {
  if (!open) return null;
  if (questions) return "waiting";
  return busy ? "working" : null;
}

export function nextAction(task: Task, conflicts: number): "start" | "conclude" | "resolve" | null {
  if (finished(task)) return null;
  if (task.state === "draft") return "start";
  return conflicts ? "resolve" : "conclude";
}

/** The folder that the person opened. With a task open, `targetRepoPath` is its copy. */
export const projectPathOf = ({ task, targetRepoPath }: Folder): string | null => task?.projectPath ?? targetRepoPath;

/** The path of `file` from `folder`, as a task keeps it. `null` when it is elsewhere. */
export function fileIn(folder: string, file: string): string | null {
  const rest = file.startsWith(folder) ? file.slice(folder.length) : "";
  return /^[\\/]/.test(rest) ? rest.slice(1).replaceAll("\\", "/") : null;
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
