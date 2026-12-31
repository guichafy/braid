import { useCallback, useEffect, useRef, useState } from "react";
import { OPENING_FOLDER, projectPathOf } from "../../lib/tasks";
import { api } from "../../lib/tauri";
import type { ContextRef, Task, WorkspaceSnapshot } from "../../types";
import { plainError } from "../runProject";

export type Panel = { view: "list" } | { view: "form"; id: string | null } | { view: "conversation" };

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

export function useTasks({ workspace, mayLeave, onSwitch, onRefresh, notify }: {
  workspace: WorkspaceSnapshot | null;
  /** Asks the person about what would be lost with a change of folder. */
  mayLeave: () => Promise<boolean>;
  /** The open folder is another one now. */
  onSwitch: (next: WorkspaceSnapshot, warning: string | null) => void;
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
  /** Why nothing else can start. */
  const working = useRef("");
  // An answer may arrive after another project was opened, or after the person chose another screen.
  const shown = useRef(project);
  shown.current = project;
  const live = useRef({ onSwitch, onRefresh });
  live.current = { onSwitch, onRefresh };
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
  const listed = panel.view === "list";
  useEffect(() => { if (listed) void refresh(); }, [refresh, listed]);

  const keyOf = (id: string | null) => JSON.stringify([project, id]);
  const fieldsOf = (id: string | null): TaskFields =>
    written[keyOf(id)] ?? tasks?.find((task) => task.id === id) ?? EMPTY;

  /** Answers why it was not saved. */
  async function save(id: string | null): Promise<string> {
    if (working.current) return working.current;
    working.current = "Aguarde o rascunho ser salvo.";
    const fields = fieldsOf(id);
    const sent = written[keyOf(id)];
    try {
      const task = await api.saveTask({ id, title: fields.title.trim(), description: fields.description, context: fields.context });
      setRead((current) => current?.project !== project ? current : {
        project, tasks: id ? current.tasks.map((item) => (item.id === id ? task : item)) : [task, ...current.tasks],
      });
      // Written after it: this text is not saved yet.
      if (latest.current[keyOf(id)] !== sent) return "";
      setWritten(({ [keyOf(id)]: saved, ...others }) => others);
      setLeft(task.id);
      setPanel((current) => current.view === "form" && current.id === id ? { view: "list" } : current);
      return "";
    } catch (err) {
      return plainError(err);
    } finally {
      working.current = "";
    }
  }

  /** `null` is the folder of the project. */
  async function open(id: string | null) {
    if (id === openId) return setPanel({ view: "conversation" });
    if (working.current) return opening ? undefined : notify(working.current);
    working.current = OPENING_FOLDER;
    try {
      if (!await mayLeave()) return;
      setOpening({ id });
      const { workspace: next, warning } = await api.openTask(id);
      if (shown.current !== project) return;
      live.current.onSwitch(next, warning);
      // Who started to write a draft meanwhile stays in it.
      setPanel((current) => current.view === "form" ? current : { view: "conversation" });
    } catch (err) {
      notify(plainError(err));
      // The backend may have seen that the documents are not as they are on disk.
      const next = await api.getWorkspaceState().catch(() => null);
      if (next && shown.current === project) live.current.onRefresh(next);
    } finally {
      working.current = "";
      setOpening(null);
    }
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
  };
}

export type TaskController = ReturnType<typeof useTasks>;
