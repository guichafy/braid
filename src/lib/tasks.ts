import type { Task, WorkspaceSnapshot } from "../types";

/** Agente trabalhando | Aguardando você. */
export type TaskNotice = "working" | "waiting" | null;

/** Why the repository cannot change while a task is open. */
export const IN_TASK = "Para trocar de repositório, abra a Conversa livre em Tarefas.";

/** Why nothing else starts while the folder changes. */
export const OPENING_FOLDER = "Aguarde a abertura terminar.";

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
