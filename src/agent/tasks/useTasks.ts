import { useCallback, useEffect, useRef, useState } from "react";
import { OPENING_FOLDER, projectPathOf } from "../../lib/tasks";
import { api } from "../../lib/tauri";
import type { ContextRef, StartChoice, Task, WorkspaceSnapshot } from "../../types";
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
  /** The same folder, read again after an opening that failed. */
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
  /** Why nothing else can start. */
  const working = useRef("");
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
  useEffect(() => setStarting(null), [project]);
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
   * Goes to the folder that `request` opens. Answers `""` when it did, why it did not, or `null`
   * when the person stayed or is in another project.
   */
  async function enter(id: string | null, request: () => ReturnType<typeof api.openTask>, started?: Task): Promise<string | null> {
    if (working.current) return working.current;
    working.current = OPENING_FOLDER;
    try {
      if (!await mayLeave()) return null;
      setOpening({ id });
      const { workspace: next, warning } = await request();
      // The description is what a task asks first. A started one shows its field even without it.
      const task = next.task && (started ?? tasks?.find((item) => item.id === id));
      const first = !!task && !task.requests.length && (!!started || !!task.description)
        // Already of the copy. Without an answer, nothing is written.
        && await api.listChatHistory("code").then((chats) => !chats.length, () => false);
      if (shown.current !== project) return null;
      live.current.onSwitch(next, warning);
      if (first && next.targetRepoPath) live.current.onDescribe(next.targetRepoPath, task.description, !!started);
      // Who started to write a draft meanwhile stays in it.
      setPanel((current) => current.view === "form" ? current : { view: "conversation" });
      return "";
    } catch (err) {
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
    if (id === openId) return setPanel({ view: "conversation" });
    if (opening) return;
    const problem = await enter(id, () => api.openTask(id));
    if (problem) notify(problem);
  }

  /** Answers why the task did not start, to be shown in the dialog. */
  async function start(task: Task, choice: StartChoice): Promise<string | null> {
    const problem = await enter(task.id, () => api.startTask(task.id, choice), task);
    if (problem === "") {
      setStarting(null);
      setPanel({ view: "conversation" });
      // Right before the list is read again.
      setRead((current) => current && {
        ...current, tasks: current.tasks.map((item) => (item.id === task.id ? { ...item, state: "active" } : item)),
      });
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
  };
}

export type TaskController = ReturnType<typeof useTasks>;
