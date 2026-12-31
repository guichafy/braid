import { useCallback, useEffect, useRef, useState } from "react";
import { isCopyGone, OPENING_FOLDER, projectPathOf } from "../../lib/tasks";
import { api } from "../../lib/tauri";
import type { ContextRef, StartChoice, Task, TaskReview, WorkspaceSnapshot } from "../../types";
import { plainError } from "../runProject";

/** `added`: the form of a new task that was saved without leaving it, which stays the same form. */
export type Panel = { view: "list" } | { view: "form"; id: string | null; added?: boolean } | { view: "conversation" };

/** What the person writes in a draft. */
export interface TaskFields {
  title: string;
  description: string;
  context: ContextRef[];
}

const EMPTY: TaskFields = { title: "", description: "", context: [] };

/** The rows of the list that are not a saved task. */
export const FREE = "free";
export const NEW = "new";
/** The row that the person left is not there any more. */
const GONE = "gone";

/** Where the keyboard goes when a view takes the place of another one, unless the person is elsewhere. */
export function focusEntry(element: HTMLElement | null) {
  if (element && document.activeElement === document.body) element.focus();
}

export function useTasks({ workspace, mayLeave, onSwitch, onDescribe, onRefresh, notify }: {
  workspace: WorkspaceSnapshot | null;
  /** Asks the person about what would be lost with a change of folder. */
  mayLeave: () => Promise<boolean>;
  /** The open folder is another one now. */
  onSwitch: (next: WorkspaceSnapshot, warning: string | null) => void;
  /** After `onSwitch`, for the copy of a task that has no request and no conversation yet. */
  onDescribe: (folder: string, description: string, started: boolean) => void;
  /** The same folder, read again: after a failure, or when its files or its `.fig` may be others. */
  onRefresh: (next: WorkspaceSnapshot) => void;
  notify: (text: string) => void;
}) {
  const project = workspace && projectPathOf(workspace);
  const openId = workspace?.task?.id ?? null;
  const [panel, setPanel] = useState<Panel>({ view: "list" });
  /** The row that the person left, to go back to. */
  const [left, setLeft] = useState("");
  const [read, setRead] = useState<{ project: string | null; tasks: Task[] } | null>(null);
  const [error, setError] = useState("");
  // Kept until they are saved, by project and task: a prepared request can take the place of the form.
  const [written, setWritten] = useState<Record<string, TaskFields>>({});
  const [opening, setOpening] = useState<{ id: string | null } | null>(null);
  /** The draft whose start is being confirmed. */
  const [starting, setStarting] = useState<Task | null>(null);
  /** The task of which the person is confirming the end, or the end of the cleanup. */
  const [ending, setEnding] = useState<{ task: Task; discard: boolean } | null>(null);
  /** Why nothing else can start. */
  const working = useRef("");
  /** The copy of the open task was deleted, which only a refusal tells. Opening the task makes it again. */
  const copyGone = useRef(false);
  // An answer may arrive after another project was opened, or after the person chose another screen.
  const shown = useRef(project);
  shown.current = project;
  const live = useRef({ onSwitch, onDescribe, onRefresh });
  live.current = { onSwitch, onDescribe, onRefresh };
  const latest = useRef(written);
  latest.current = written;

  const tasks = read?.project === project ? read.tasks : null;

  const refresh = useCallback(async () => {
    if (!project) return;
    try {
      const next = await api.listTasks();
      if (shown.current !== project) return;
      setRead({ project, tasks: next });
      setError("");
    } catch (err) {
      if (shown.current === project) setError(plainError(err));
    }
  }, [project]);
  // A dialog of another project never comes back by itself.
  useEffect(() => {
    setStarting(null);
    setEnding(null);
    copyGone.current = false;
  }, [project]);
  const listed = panel.view === "list";
  useEffect(() => { if (listed) void refresh(); }, [refresh, listed]);

  const keyOf = (id: string | null) => JSON.stringify([project, id]);
  const fieldsOf = (id: string | null): TaskFields =>
    written[keyOf(id)] ?? tasks?.find((task) => task.id === id) ?? EMPTY;

  /** Answers why it was not saved. With `start`, the form stays and the dialog that starts the task opens. */
  async function save(id: string | null, start = false): Promise<string> {
    if (working.current) return working.current;
    working.current = "Aguarde o rascunho ser salvo.";
    const fields = fieldsOf(id);
    const sent = written[keyOf(id)];
    try {
      const task = await api.saveTask({ id, title: fields.title.trim(), description: fields.description, context: fields.context });
      // Without a list yet, the form that stays still needs what it saved.
      setRead((current) => current?.project !== project ? (shown.current === project ? { project, tasks: [task] } : current) : {
        project, tasks: id ? current.tasks.map((item) => (item.id === id ? task : item)) : [task, ...current.tasks],
      });
      // Written after it: this text is not saved yet.
      if (latest.current[keyOf(id)] !== sent) return "";
      setWritten(({ [keyOf(id)]: saved, ...others }) => others);
      setLeft(task.id);
      setPanel((current) => current.view !== "form" || current.id !== id ? current
        : start ? { view: "form", id: task.id, added: current.added || !id } : { view: "list" });
      if (start && shown.current === project) setStarting(task);
      return "";
    } catch (err) {
      return plainError(err);
    } finally {
      working.current = "";
    }
  }

  /**
   * Goes to the folder that `request` opens: the one of the task `id`, which may be where it already
   * is. With `again`, its files are read again there. Answers `""` when it did, why it did not, or
   * `null` when the person stayed or is in another project.
   */
  async function enter(
    id: string | null, request: () => ReturnType<typeof api.openTask>, { started, again }: { started?: Task; again?: boolean } = {},
  ): Promise<string | null> {
    if (working.current) return working.current;
    working.current = OPENING_FOLDER;
    try {
      if (id !== openId && !await mayLeave()) return null;
      if (id !== openId || again) setOpening({ id });
      const { workspace: next, warning } = await request();
      if (again) copyGone.current = false;
      // Also when a task ended and its copy could not be left.
      if (!again && shown.current === project && (next.task?.id ?? null) === openId) {
        live.current.onRefresh(next);
        if (warning) notify(warning);
        return "";
      }
      // The description is what a task asks first. A started one shows its field even without it.
      const task = next.task && (started ?? tasks?.find((item) => item.id === id));
      const first = !!task && !task.requests.length && (!!started || !!task.description)
        // Already of the copy. Without an answer, nothing is written.
        && await api.listChatHistory("code").then((chats) => !chats.length, () => false);
      if (shown.current !== project) return null;
      live.current.onSwitch(next, warning);
      if (first && next.targetRepoPath) live.current.onDescribe(next.targetRepoPath, task.description, !!started);
      return "";
    } catch (err) {
      copyGone.current ||= isCopyGone(err);
      // The backend may have seen that the documents are not as they are on disk.
      const next = await api.getWorkspaceState().catch(() => null);
      if (next && shown.current === project) live.current.onRefresh(next);
      return plainError(err);
    } finally {
      working.current = "";
      setOpening(null);
    }
  }

  /** `null` is the folder of the project. */
  async function open(id: string | null) {
    const again = id === openId && copyGone.current;
    if (id === openId && !again) return setPanel({ view: "conversation" });
    if (opening) return;
    const problem = await enter(id, () => api.openTask(id), { again });
    if (problem) notify(problem);
    // Who started to write a draft meanwhile stays in it.
    if (problem === "") setPanel((current) => current.view === "form" ? current : { view: "conversation" });
  }

  /** Answers why the task did not start, to be shown in the dialog. `base` is the branch it starts from. */
  async function start(task: Task, choice: StartChoice, base: string): Promise<string | null> {
    let copy: string | null = null;
    const problem = await enter(task.id, async () => {
      const opened = await api.startTask(task.id, choice);
      copy = opened.workspace.targetRepoPath;
      return opened;
    }, { started: task });
    if (problem === "") {
      setStarting(null);
      setPanel({ view: "conversation" });
      // What the list and the end of the task need, also when the list cannot be read again.
      setRead((current) => current && {
        ...current, tasks: current.tasks.map((item) =>
          (item.id === task.id ? { ...item, state: "active", copy, base: { branch: base, commit: "" } } : item)),
      });
      void refresh();
    } else if (problem) {
      // The copy may exist with the opening failed: then the task is no longer a draft to start.
      const next = await api.listTasks().catch(() => null);
      if (shown.current === project && next?.some((item) => item.id === task.id && item.state !== "draft")) {
        setStarting(null);
        setPanel({ view: "list" });
        notify(problem);
      }
    }
    return problem;
  }

  async function review(task: Task): Promise<TaskReview> {
    try {
      return await api.reviewTask(task.id);
    } catch (err) {
      copyGone.current ||= isCopyGone(err);
      throw err;
    } finally {
      // It saves the `.fig` files of the open copy, also when it fails later.
      const next = task.id === openId ? await api.getWorkspaceState().catch(() => null) : null;
      if (next && shown.current === project) live.current.onRefresh(next);
    }
  }

  /** Makes the deleted copy of the open task again. Answers why it did not, and else what was lost. */
  async function recreate(task: Task) {
    let lost = "";
    const problem = await enter(task.id, async () => {
      const opened = await api.openTask(task.id);
      lost = opened.warning ?? "";
      // Said in the dialog, which is over the notices.
      return { ...opened, warning: null };
    }, { again: true });
    return { problem, lost };
  }

  /** Also removes what is left of a task that is over. Answers why it did not, as `enter`. */
  async function end(task: Task, discard: boolean, revision: string | null, keep: string[] = []): Promise<string | null> {
    const open = task.id === openId;
    const over = task.state === "done" || task.state === "discarded";
    const said = task.state === "draft" ? "Rascunho descartado." : discard ? "Tarefa descartada."
      : `Tarefa concluída em ${task.base?.branch}.`;
    const problem = await enter(open ? null : openId, async () => {
      const { workspace: next, warning } = await (discard
        ? api.discardTask(task.id, revision) : api.concludeTask(task.id, revision ?? "", keep));
      return { workspace: next, warning: over ? warning ?? "A limpeza terminou." : [said, warning].filter(Boolean).join(" ") };
    });
    if (problem === "") {
      await refresh();
      // The row of a cleanup stays, without the button that had the focus.
      setLeft(over ? task.id : GONE);
      setEnding(null);
      // The answer to the discard of a draft may find the person in another form.
      setPanel((current) => task.state === "draft" && !(current.view === "form" && current.id === task.id) ? current : { view: "list" });
    } else if (problem && open && !discard) {
      // The base came in and stopped halfway: the next step is in the conversation.
      const conflicts = await api.taskConflicts().catch(() => []);
      if (conflicts.length && shown.current === project) {
        const names = conflicts.slice(0, 20).map(({ path }) => path).join(", ");
        const more = conflicts.length > 20 ? ` e mais ${conflicts.length - 20}` : "";
        setEnding(null);
        setPanel({ view: "conversation" });
        notify(`A tarefa não foi concluída. Estes arquivos estão em conflito com “${task.base?.branch}”: ${names}${more}. Resolva os conflitos e conclua de novo.`);
        return null;
      }
    }
    return problem;
  }

  /** Without a review, since only the text is lost. Answers why it was not discarded. */
  async function discardDraft(id: string): Promise<string | null> {
    const task = tasks?.find((item) => item.id === id);
    if (!task || !await api.confirmCodeChange("Descartar o rascunho",
      `“${task.title}” sai da lista de tarefas ativas, e a descrição e o contexto não abrem mais. O projeto não muda.`, "Descartar")) return null;
    return end(task, true, null);
  }

  return {
    panel,
    show: setPanel,
    left,
    back: () => {
      setLeft(panel.view === "form" ? panel.id ?? NEW : openId ?? FREE);
      setPanel({ view: "list" });
    },
    /** `null` until the first answer. */
    tasks,
    error,
    refresh,
    current: tasks?.find((task) => task.id === openId) ?? null,
    opening,
    fieldsOf,
    write: (id: string | null, fields: TaskFields) => setWritten((current) => ({ ...current, [keyOf(id)]: fields })),
    save,
    open,
    starting: starting?.project === project ? starting : null,
    start,
    cancelStart: () => setStarting(null),
    ending,
    /** Opens the dialog that shows what happens, for `end`. */
    askEnd: (task: Task, discard: boolean) => {
      setLeft("");
      setEnding({ task, discard });
    },
    cancelEnd: () => setEnding(null),
    review,
    recreate,
    end,
    discardDraft,
  };
}

export type TaskController = ReturnType<typeof useTasks>;
