import { useCallback, useEffect, useRef, useState } from "react";
import { isCopyGone, OPENING_FOLDER, projectPathOf, UPDATING_TASK } from "../../lib/tasks";
import { api } from "../../lib/tauri";
import type { ContextRef, StartChoice, Task, TaskConflict, TaskReview, WorkspaceSnapshot } from "../../types";
import { plainError } from "../runProject";

/** `added`: the form of a new task that was saved without leaving it, which stays the same form. `carry`: the person
 * opened it to take the changes of the folder along. */
export type Panel = { view: "list" } | { view: "form"; id: string | null; added?: boolean; carry?: boolean } | { view: "conversation" } | { view: "conflicts" };

/** What the person writes in a draft. */
export interface TaskFields {
  title: string;
  description: string;
  context: ContextRef[];
}

const EMPTY: TaskFields = { title: "", description: "", context: [] };
const contentOf = ({ title, description, context }: TaskFields) => JSON.stringify([title, description, context]);

/** The rows of the list that are not a saved task. */
export const FREE = "free";
export const NEW = "new";
/** The row that the person left is not there any more. */
const GONE = "gone";

/** Where the keyboard goes when a view takes the place of another one, unless the person is elsewhere. */
export function focusEntry(element: HTMLElement | null) {
  if (element && document.activeElement === document.body) element.focus();
}

export type ConflictSide = Parameters<typeof api.resolveTaskConflict>[1];

/** `problem` is why it was not done, as in `enter`. With names in `lost`, nothing was done: they are work
 * that it would discard, and the person did not accept to lose all of them. */
export interface UpdateAnswer {
  problem: string | null;
  lost: string[];
}

interface Changed {
  conflicts?: TaskConflict[];
  lost?: string[];
  workspace: WorkspaceSnapshot;
  warning: string | null;
}

export function useTasks({ workspace, agentWorking, mayLeave, onSwitch, onDescribe, onRefresh, notify }: {
  workspace: WorkspaceSnapshot | null;
  /** An agent has the files of the open folder. What it did to an update is read when it ends. */
  agentWorking: boolean;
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
  /** The draft whose start is being confirmed. `carry`: as in its form. */
  const [starting, setStarting] = useState<{ task: Task; carry: boolean } | null>(null);
  /** The task of which the person is confirming the end, or the end of the cleanup. */
  const [ending, setEnding] = useState<{ task: Task; discard: boolean } | null>(null);
  /** The update of a task from its base that is open, with what is left to choose. */
  const [update, setUpdate] = useState<{ id: string; conflicts: TaskConflict[] } | null>(null);
  const [updating, setUpdating] = useState(false);
  /** The number of the last answer about an update that was asked for, and of the one in `update`. */
  const answers = useRef({ last: 0, shown: 0 });
  /** Why nothing else can start. */
  const working = useRef("");
  /** The copy of the open task was deleted, which only a refusal tells. Opening the task makes it again. */
  const copyGone = useRef(false);
  // An answer may arrive after another project was opened, or after the person chose another screen.
  const shown = useRef(project);
  shown.current = project;
  const shownTask = useRef(openId);
  shownTask.current = openId;
  const live = useRef({ onSwitch, onDescribe, onRefresh });
  live.current = { onSwitch, onDescribe, onRefresh };
  const latest = useRef(written);
  latest.current = written;

  const tasks = read?.project === project ? read.tasks : null;
  const current = tasks?.find((task) => task.id === openId) ?? null;
  const base = current?.base?.branch;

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

  const conflicts = update?.id === openId ? update.conflicts : null;
  /** `null`: the update of the task `id` is over, or there was none. */
  const showUpdate = useCallback((id: string, left: TaskConflict[] | null, answer: number) => {
    if (shownTask.current !== id) return;
    answers.current.shown = answer;
    setUpdate(left && { id, conflicts: left });
    if (!left) setPanel((current) => current.view === "conflicts" ? { view: "conversation" } : current);
  }, []);
  /** `undefined` when it could not be read, or something newer is known: what is on screen stays. */
  const readUpdate = useCallback(async () => {
    if (!openId) return undefined;
    const answer = ++answers.current.last;
    const left = await api.taskConflicts().catch(() => undefined);
    if (left === undefined || answer < answers.current.shown) return undefined;
    showUpdate(openId, left, answer);
    return left;
  }, [openId, showUpdate]);
  useEffect(() => {
    if (agentWorking) return;
    // A request may solve the text files, and the update ends with the last one.
    void readUpdate().then((left) => {
      if (conflicts && left === null && shownTask.current === openId) notify("Não há mais conflitos nesta tarefa.");
    });
  }, [readUpdate, agentWorking]);

  const listed = panel.view === "list";
  // An agent leaves another request in the open task, and its card looks for it.
  useEffect(() => { if (listed || !agentWorking) void refresh(); }, [refresh, listed, agentWorking]);

  // A task may have been finished or its window closed while this window was in the background.
  useEffect(() => {
    if (!listed) return;
    const reload = () => void refresh();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [listed, refresh]);

  async function openWindow(id: string) {
    try {
      await api.openTaskWindow(id);
    } catch (err) {
      if (shown.current === project) notify(plainError(err));
    }
    await refresh();
  }

  const keyOf = (id: string | null) => JSON.stringify([project, id]);
  const fieldsOf = (id: string | null): TaskFields =>
    written[keyOf(id)] ?? tasks?.find((task) => task.id === id) ?? EMPTY;
  const forget = (id: string | null) => setWritten(({ [keyOf(id)]: gone, ...others }) => others);
  /** The titles of the forms, of any project, with something that is not saved. */
  const unsaved = Object.entries(written).flatMap(([key, fields]) => {
    const [from, id] = JSON.parse(key) as [string | null, string | null];
    const saved = (from === project && tasks?.find((task) => task.id === id)) || EMPTY;
    return contentOf(fields) === contentOf(saved) ? [] : [fields.title.trim() || saved.title || "Nova tarefa"];
  });

  /** Answers why it was not saved. With `start`, the form stays and the dialog that starts the task opens. */
  async function save(id: string | null, start = false): Promise<string> {
    if (working.current) return working.current;
    working.current = "Aguarde o rascunho ser salvo.";
    const fields = fieldsOf(id);
    const sent = written[keyOf(id)];
    const carry = panel.view === "form" && !!panel.carry;
    try {
      const task = await api.saveTask({ id, title: fields.title.trim(), description: fields.description, context: fields.context });
      // Without a list yet, the form that stays still needs what it saved.
      setRead((current) => current?.project !== project ? (shown.current === project ? { project, tasks: [task] } : current) : {
        project, tasks: id ? current.tasks.map((item) => (item.id === id ? task : item)) : [task, ...current.tasks],
      });
      // Written after it: this text is not saved yet.
      if (latest.current[keyOf(id)] !== sent) return "";
      forget(id);
      setLeft(task.id);
      setPanel((current) => current.view !== "form" || current.id !== id ? current
        : start ? { ...current, id: task.id, added: current.added || !id } : { view: "list" });
      if (start && shown.current === project) setStarting({ task, carry });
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
    id: string | null, request: () => ReturnType<typeof api.openTask>,
    { started, again, wait = OPENING_FOLDER }: { started?: Task; again?: boolean; wait?: string } = {},
  ): Promise<string | null> {
    if (working.current) return working.current;
    working.current = wait;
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
      // The new copy may not have the update that the old one had.
      if (again) void readUpdate();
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
      forget(task.id);
      await refresh();
      // The row of a cleanup stays, without the button that had the focus.
      setLeft(over ? task.id : GONE);
      setEnding(null);
      // The answer to the discard of a draft may find the person in another form.
      setPanel((current) => task.state === "draft" && !(current.view === "form" && current.id === task.id) ? current : { view: "list" });
    } else if (problem && open && !discard) {
      const conflicts = await readUpdate();
      if (!conflicts || shownTask.current !== task.id) return problem;
      // The base came in and stopped halfway: the next step is to choose.
      setEnding(null);
      setPanel({ view: "conflicts" });
      notify(conflicts.length
        ? `A tarefa não foi concluída: há conflitos com “${task.base?.branch}”. Resolva os conflitos e conclua de novo.` : problem);
      return null;
    }
    return problem;
  }

  /** An action on the update of the open task. `said` is for when the update is over. */
  async function change<T extends Changed>(request: () => Promise<T>, said: (answer: T) => string): Promise<UpdateAnswer> {
    if (working.current || !openId) return { problem: working.current || null, lost: [] };
    let lost: string[] = [];
    setUpdating(true);
    const problem = await enter(openId, async () => {
      const answer = await request();
      const { workspace: next, warning, conflicts: left = [] } = answer;
      lost = answer.lost ?? [];
      if (lost.length) return answer;
      // Newer than any reading that is still on its way.
      showUpdate(openId, left.length ? left : null, ++answers.current.last);
      return { workspace: next, warning: left.length ? warning : [said(answer), warning].filter(Boolean).join(" ") };
    }, { wait: UPDATING_TASK });
    // The panel that shows it goes away with an update that ended and still failed.
    if (problem && await readUpdate() === null && conflicts) notify(problem);
    setUpdating(false);
    return { problem, lost };
  }
  /** Brings the base into the open task, or ends an update that has nothing left to choose. */
  const updateTask = () => change(async () => {
    const answer = await api.updateTask();
    // Who went elsewhere meanwhile stays there.
    if (answer.conflicts.length) setPanel((current) => current.view === "conversation" ? { view: "conflicts" } : current);
    return answer;
  }, ({ brought }) => brought ? `A tarefa recebeu o que estava em ${base}.` : `A tarefa já tem tudo o que está em ${base}.`);

  const resolve = (path: string, side: ConflictSide, discard: string[]) =>
    change(() => api.resolveTaskConflict(path, side, discard), () => `Conflitos resolvidos. A tarefa recebeu o que estava em ${base}.`);

  const cancelUpdate = (discard: string[]) =>
    change(() => api.cancelTaskUpdate(discard), () => "Atualização cancelada. A tarefa voltou ao que era antes dela.");

  /** The requests that leave with `id`, in order. Read again: the list on screen may be of before the last one. */
  async function requestsAfter(id: string): Promise<Task["requests"]> {
    const requests = (await api.listTasks()).find((task) => task.id === openId)?.requests ?? [];
    const at = requests.findIndex((request) => request.id === id);
    return at < 0 ? [] : requests.slice(at + 1).filter((request) => !request.undone);
  }
  /** The files of the open task go back to what they were before a request. Answers why they did not, as `enter`. */
  async function goBack(id: string, title: string): Promise<string | null> {
    const problem = await enter(openId, async () => {
      const { workspace: next, warning } = await api.goBackInTask(id);
      return { workspace: next, warning: [`A tarefa voltou ao que era antes de “${title}”.`, warning].filter(Boolean).join(" ") };
    }, { wait: "Aguarde a tarefa voltar ao que era antes do pedido." });
    // Also after a failure, which may be only of the reading of the files.
    await refresh();
    return problem;
  }

  /** Adds a layer to what the open task is about. Answers why it did not. */
  async function addContext(item: ContextRef): Promise<string> {
    if (working.current || !current) return working.current;
    working.current = "Aguarde o contexto ser salvo.";
    const { id, title, description, context } = current;
    try {
      const task = await api.saveTask({ id, title, description, context: [...context, item] });
      setRead((read) => read && { ...read, tasks: read.tasks.map((other) => (other.id === id ? task : other)) });
      return "";
    } catch (err) {
      return plainError(err);
    } finally {
      working.current = "";
    }
  }

  /** Without a review, since only the text is lost. Answers why it was not discarded. */
  async function discardDraft(id: string): Promise<string | null> {
    const task = tasks?.find((item) => item.id === id);
    if (!task || !await api.confirmCodeChange("Descartar o rascunho",
      `“${task.title}” sai da lista de tarefas ativas, e a descrição e o contexto não abrem mais. O projeto não muda.`, "Descartar")) return null;
    return end(task, true, null);
  }

  return {
    panel: panel.view === "conflicts" && !(conflicts && base) ? { view: "conversation" as const } : panel,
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
    current,
    opening,
    fieldsOf,
    unsaved,
    write: (id: string | null, fields: TaskFields) => setWritten((current) => ({ ...current, [keyOf(id)]: fields })),
    save,
    open,
    openWindow,
    starting: starting?.task.project === project ? starting : null,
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
    requestsAfter,
    goBack,
    addContext,
    /** What is left to choose. `null` without an update in progress. */
    conflicts,
    updating,
    updateTask,
    resolve,
    cancelUpdate,
  };
}

export type TaskController = ReturnType<typeof useTasks>;
