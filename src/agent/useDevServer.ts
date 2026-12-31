import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, isTauriRuntime } from "../lib/tauri";
import {
  connectedVite,
  createServerLogs,
  isPreparing,
  keepUnchanged,
  parseVitePreference,
  rememberedViteId,
  resolveSelectedTarget,
  vitePreferenceKey,
  type ConflictAction,
  type DevServerSnapshot,
  type DevServerState,
  type DevServerTarget,
  type ServerLogs,
  type VitePreference,
} from "./devServer";
import { endSharing } from "./browser";
import { lastScript, plainError, rememberScript } from "./runProject";

const EMPTY_STATE: DevServerState = {
  repoPath: null,
  status: "stopped",
  external: false,
  activeTargetId: null,
  url: null,
  port: null,
  error: null,
  suggestInstall: false,
  installFinished: false,
  candidates: [],
  plan: null,
};

// How the latest reading of the project ended. Until it is "ready", not having a plan means nothing.
export type Discovery = "pending" | "ready" | "failed";

export interface DevServerController {
  snapshot: DevServerState;
  discovery: Discovery;
  // The reading still on its way, which may change what is known.
  reading: () => Promise<unknown> | null;
  // Read with `useSyncExternalStore`, only where the output is shown.
  logs: ServerLogs;
  selectedTarget: DevServerTarget | null;
  remembered: VitePreference | null;
  rememberedId: string | null;
  // A Vite found now is about to be connected on its own, or already is being.
  reconnecting: boolean;
  setReconnect: (enabled: boolean) => void;
  // The script that the person ran last in this folder.
  lastScript: string | null;
  selectTarget: (targetId: string) => void;
  pending: boolean;
  logsOpen: boolean;
  setLogsOpen: (open: boolean) => void;
  // Meanwhile not even a running app that fails opens the output.
  keepOutputClosed: (closed: boolean) => void;
  confirmTarget: DevServerTarget | null;
  confirmError: string;
  dismissConfirm: () => void;
  requestStart: (target?: DevServerTarget) => void;
  confirmAndStart: () => Promise<void>;
  resolveConflict: (id: string, action: ConflictAction) => Promise<void>;
  stop: () => Promise<void>;
  restart: () => Promise<void>;
  clearLogs: () => Promise<void>;
  refresh: () => Promise<DevServerSnapshot | null>;
  // One function for each visit: it also tells a request which visit it belongs to.
  hasLeft: () => boolean;
  // What is known now, before React renders it.
  current: () => DevServerState;
  runProject: (target: DevServerTarget, approve: boolean, forceInstall: boolean) => Promise<RunAnswer>;
  // Only starts the script, without approving or installing anything, and without counting as a
  // choice of the person.
  startQuietly: (target: DevServerTarget) => Promise<RunAnswer>;
  // Only with an approval that already exists. Never asks for one and never starts the server.
  installDependencies: (target: DevServerTarget) => Promise<RunAnswer>;
  // The answer of `installDependencies`, while there is none yet.
  pendingInstall: () => Promise<RunAnswer> | null;
  // The same for anything that nobody asked for: a request of the person continues after it.
  pendingUnasked: () => Promise<RunAnswer> | null;
  // Makes what is already being prepared a request of the person as well.
  follow: () => void;
  // How many times the person stopped the server in this visit, answered or not.
  stops: () => number;
  // How many times the person decided something about the server in this visit, stopping included.
  acts: number;
  // How many times the person confirmed a script that was not approved, which ends the sharing that
  // was remembered for the folder.
  approvals: number;
}

// Nothing means that the backend accepted. `busy` means that nothing was sent, because another
// request about the server has no answer yet.
export interface RunAnswer {
  busy?: boolean;
  refusal?: string;
}

// One stay in a project. Coming back to it later is another visit.
interface Visit {
  projectPath: string | null;
  repoPath: string | null;
  // Where the script and the sharing are remembered: the copy of a task uses the ones of its project.
  ownerPath: string | null;
  storageKey: string | null;
  logs: ServerLogs;
  // Last state sent to React, to tell news from repetition as soon as it arrives.
  known: DevServerState;
  stops: number;
  // Whether the person asked for what the server is doing now. If not, how it ends is only state.
  asked: boolean;
  // Something that the output still has to show, as soon as Code appears.
  unseen: boolean;
  outputClosed: boolean;
}

function startVisit(projectPath: string | null, repoPath: string | null, ownerPath: string | null): Visit {
  return {
    projectPath,
    repoPath,
    ownerPath,
    storageKey: projectPath && repoPath && vitePreferenceKey(projectPath, repoPath),
    logs: createServerLogs(),
    known: EMPTY_STATE,
    stops: 0,
    asked: false,
    unseen: false,
    outputClosed: false,
  };
}

function readPreference({ storageKey }: Visit): VitePreference | null {
  try {
    return storageKey ? parseVitePreference(localStorage.getItem(storageKey)) : null;
  } catch {
    return null;
  }
}

/**
 * Local server of the open project, shared by Canvas and Code. `codeVisible` limits what
 * happens on its own: polling, reconnecting and opening the output.
 */
export function useDevServer(
  projectPath: string | null,
  repoPath: string | null,
  ownerPath: string | null,
  codeVisible: boolean,
  revisionKey: string,
  notify: (message: string) => void,
): DevServerController {
  const [snapshot, setSnapshot] = useState(EMPTY_STATE);
  const [discovery, setDiscovery] = useState<Discovery>("pending");
  const [pending, showPending] = useState(false);
  const [logsOpen, openLogs] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<DevServerTarget | null>(null);
  const [confirmError, setConfirmError] = useState("");
  const [visit, setVisit] = useState(() => startVisit(projectPath, repoPath, ownerPath));
  const [preference, setPreference] = useState(() => readPreference(visit));
  const [lastTarget, setLastTarget] = useState(() => ownerPath && lastScript(ownerPath));
  // Restore the workspace script before discovery, even if it isn't the recommended one.
  const [preferredTargetId, setPreferredTargetId] = useState(lastTarget ?? preference?.targetId ?? null);
  const [acts, setActs] = useState(0);
  const [approvals, setApprovals] = useState(0);
  // The state in which an automatic connection failed. A later reading may try again.
  const [unreachable, setUnreachable] = useState<DevServerState | null>(null);
  const refreshSeq = useRef(0);
  const reading = useRef<Promise<unknown> | null>(null);
  const connecting = useRef(false);
  const attempted = useRef<DevServerState | null>(null);
  // `pending` as of now, for requests that continue after an answer instead of after a render.
  const locked = useRef(false);
  const setPending = useCallback((value: boolean) => {
    locked.current = value;
    showPending(value);
  }, []);
  // What `prepare` asked for and has no answer yet. Stopping is what interrupts it.
  const running = useRef<object | null>(null);
  const unasked = useRef<{ answer: Promise<RunAnswer>; installs: boolean } | null>(null);

  // Start over during render, not in an effect: React discards this pass, so no frame
  // shows the new project with the state of the previous one.
  if (visit.projectPath !== projectPath || visit.repoPath !== repoPath) {
    const next = startVisit(projectPath, repoPath, ownerPath);
    const saved = readPreference(next);
    const last = ownerPath && lastScript(ownerPath);
    setVisit(next);
    setPreference(saved);
    setLastTarget(last);
    setPreferredTargetId(last ?? saved?.targetId ?? null);
    setActs(0);
    setApprovals(0);
    setUnreachable(null);
    setSnapshot(EMPTY_STATE);
    setDiscovery("pending");
    showPending(false);
    openLogs(false);
    setConfirmTarget(null);
    setConfirmError("");
  }

  // An answer that arrives late compares the visit it belongs to with this one.
  const currentVisit = useRef(visit);
  useLayoutEffect(() => {
    currentVisit.current = visit;
    reading.current = null;
    connecting.current = false;
    attempted.current = null;
    locked.current = false;
    running.current = null;
    unasked.current = null;
  }, [visit]);
  const hasLeft = useCallback(() => currentVisit.current !== visit, [visit]);
  const setLogsOpen = useCallback((open: boolean) => {
    if (!hasLeft()) openLogs(open);
  }, [hasLeft]);
  const keepOutputClosed = useCallback((closed: boolean) => {
    visit.outputClosed = closed;
  }, [visit]);
  const act = useCallback(() => setActs((count) => count + 1), []);
  const approveScript = useCallback((target: DevServerTarget) => {
    if (target.trusted || !visit.ownerPath) return;
    endSharing(visit.ownerPath, target.install.created);
    setApprovals((count) => count + 1);
  }, [visit]);
  const saveScript = useCallback((targetId: string | null) => {
    if (hasLeft() || !visit.ownerPath || !targetId) return;
    rememberScript(visit.ownerPath, targetId);
    setLastTarget(targetId);
  }, [visit, hasLeft]);

  // React skips a state it already has. `again` renders even a repeated one, so that effects
  // look at it once more.
  const show = useCallback((owner: Visit, { logs, ...next }: DevServerSnapshot, again = false) => {
    owner.logs.write(logs);
    const { status, error } = owner.known;
    const failed = !!next.error && next.error !== error;
    const offered = next.status === "available" && status !== "available";
    // Decided here because React may render only the last of several states. What nobody asked for
    // stays in the App page, and its choice is one click away in every view.
    if (owner.asked ? failed || offered : failed && status === "running" && !owner.outputClosed) owner.unseen = true;
    else if (!next.error && (offered || next.status !== "available")) owner.unseen = false;
    if (isPreparing(status) && !isPreparing(next.status)) owner.asked = false;
    const state = keepUnchanged(owner.known, next);
    owner.known = again ? { ...state } : state;
    setSnapshot(owner.known);
  }, []);

  const current = useCallback(() => visit.known, [visit]);

  const savePreference = useCallback((value: VitePreference | null) => {
    if (hasLeft()) return;
    setPreference(value);
    if (!visit.storageKey) return;
    try {
      if (value) localStorage.setItem(visit.storageKey, JSON.stringify(value));
      else localStorage.removeItem(visit.storageKey);
    } catch {
      notify("Não foi possível salvar a preferência do Vite neste dispositivo.");
    }
  }, [visit, hasLeft, notify]);

  const refresh = useCallback((): Promise<DevServerSnapshot | null> => {
    if (hasLeft() || !isTauriRuntime() || !visit.repoPath) return Promise.resolve(null);
    const seq = ++refreshSeq.current;
    const answer = api.devServerState(preferredTargetId).then((next) => {
      if (hasLeft() || seq !== refreshSeq.current) return null;
      if (next.repoPath !== visit.repoPath) {
        setDiscovery("failed");
        return null;
      }
      // An instance already tried, or known before entering Code, may be tried again now.
      show(visit, next, attempted.current === visit.known);
      setDiscovery("ready");
      return next;
    }, () => {
      if (!hasLeft() && seq === refreshSeq.current) setDiscovery("failed");
      return null;
    }).finally(() => {
      if (reading.current === answer) reading.current = null;
    });
    reading.current = answer;
    return answer;
  }, [visit, hasLeft, show, preferredTargetId]);

  const pendingRead = useCallback(() => (hasLeft() ? null : reading.current), [hasLeft]);

  // `refresh` changes with the project and the target. An empty revision only means that
  // the conversation was cleared, as when a project opens.
  const lastRead = useRef<{ refresh?: typeof refresh; revisionKey?: string; codeVisible?: boolean }>({});
  useEffect(() => {
    const last = lastRead.current;
    lastRead.current = { refresh, revisionKey, codeVisible };
    const entered = codeVisible && !last.codeVisible;
    // Reconnect only to an instance seen after entering Code: the known one may be long gone.
    if (entered) attempted.current = snapshot;
    if (entered || last.refresh !== refresh || (revisionKey && revisionKey !== last.revisionKey)) void refresh();
  }, [refresh, codeVisible, revisionKey]);

  // Subscribed once: listening again for each project would lose the updates in between.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const subscription = api.listenDevServerUpdates((next) => {
      const open = currentVisit.current;
      if (disposed || !next.repoPath || next.repoPath !== open.repoPath) return;
      // Opening a project announces it before reading its plan, and that can arrive after
      // the first discovery. A live server may also lose its plan, but it has other news.
      const opening = !next.plan && next.status === "stopped" && !next.error && !next.logs.length;
      if (opening && open.known.plan) return;
      show(open, next);
      // This also drops an answer still on its way, so it counts as one.
      if (opening) return;
      refreshSeq.current++;
      setDiscovery("ready");
    });
    return () => {
      disposed = true;
      void subscription.then((unlisten) => unlisten());
    };
  }, [show]);

  const selectedTarget = useMemo(
    () => resolveSelectedTarget(snapshot.plan, preferredTargetId, snapshot.activeTargetId),
    [snapshot.plan, preferredTargetId, snapshot.activeTargetId],
  );
  const remembered = selectedTarget?.trusted && selectedTarget.framework === "vite"
    && selectedTarget.id === preference?.targetId && (!preferredTargetId || preferredTargetId === selectedTarget.id)
    && snapshot.repoPath === visit.repoPath ? preference : null;
  const rememberedId = remembered && rememberedViteId(snapshot, remembered);
  const reconnectId = remembered?.enabled ? rememberedId : null;
  const setReconnect = useCallback((enabled: boolean) => {
    if (remembered) savePreference({ ...remembered, enabled });
  }, [remembered, savePreference]);

  const reconnecting = reconnectId !== null && unreachable !== snapshot;

  // Once shown, it does not open again. A Vite about to be connected leaves nothing to choose.
  useEffect(() => {
    if (!codeVisible || !visit.unseen || (snapshot.status === "available" && reconnectId)) return;
    visit.unseen = false;
    setLogsOpen(true);
  }, [snapshot, codeVisible, reconnectId, visit]);

  useEffect(() => {
    if (!codeVisible || pending || confirmTarget || !selectedTarget?.trusted || selectedTarget.framework !== "vite"
      || (snapshot.status !== "stopped" && snapshot.status !== "available")) return;
    let checking = false;
    const onFocus = async () => {
      if (checking || document.hidden || document.querySelector("dialog[open]")) return;
      checking = true;
      try {
        await refresh();
      } finally {
        checking = false;
      }
    };
    window.addEventListener("focus", onFocus);
    const timer = remembered?.enabled ? window.setInterval(onFocus, 5000) : undefined;
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [codeVisible, pending, confirmTarget, selectedTarget, snapshot.status, refresh, remembered]);

  const selectTarget = useCallback((targetId: string) => {
    if (hasLeft()) return;
    act();
    setPreferredTargetId(targetId);
  }, [hasLeft, act]);

  const dismissConfirm = useCallback(() => {
    if (hasLeft() || pending) return;
    setConfirmTarget(null);
    setConfirmError("");
  }, [hasLeft, pending]);

  // An answer that leaves nothing on its way ends what was asked for.
  const answered = useCallback(() => {
    if (!isPreparing(visit.known.status)) visit.asked = false;
  }, [visit]);

  const runStart = useCallback(
    async (target: DevServerTarget, trust: boolean) => {
      if (hasLeft() || pending) return;
      act();
      if (trust) approveScript(target);
      visit.asked = true;
      setPending(true);
      setConfirmError("");
      try {
        const next = await api.startDevServer(target.id, target.revision, trust);
        if (hasLeft()) return;
        if (next.status === "starting" || next.status === "running") {
          setReconnect(false);
          saveScript(target.id);
        }
        show(visit, next);
        setConfirmTarget(null);
      } catch (err) {
        const message = plainError(err);
        const updated = await refresh();
        if (hasLeft()) return;
        const refreshedTarget =
          updated?.plan?.targets.find((item) => item.id === target.id) ?? null;
        if (!trust && refreshedTarget && !refreshedTarget.trusted) {
          setConfirmTarget(refreshedTarget);
          setConfirmError(message);
        } else if (trust && refreshedTarget) {
          setConfirmTarget(refreshedTarget);
          setConfirmError(message);
        } else {
          setConfirmTarget(null);
          notify(message);
        }
      } finally {
        answered();
        if (!hasLeft()) setPending(false);
      }
    },
    [visit, pending, hasLeft, act, approveScript, answered, saveScript, show, refresh, notify, setReconnect],
  );

  // What every way of preparing the project shares. Only a request of the person has something to
  // do once it is `accepted`, before the answer is shown.
  const prepare = useCallback(async (
    ask: () => Promise<DevServerSnapshot>, accepted?: (next: DevServerSnapshot) => void,
  ): Promise<RunAnswer> => {
    if (hasLeft() || locked.current) return { busy: true };
    const call = {};
    running.current = call;
    visit.asked = Boolean(accepted);
    const seq = ++refreshSeq.current;
    setPending(true);
    try {
      const next = await ask();
      if (hasLeft()) return {};
      accepted?.(next);
      // An update or a stop that came meanwhile is newer than this answer.
      if (running.current === call && seq === refreshSeq.current) show(visit, next);
      return {};
    } catch (err) {
      const refusal = plainError(err);
      await refresh();
      return { refusal };
    } finally {
      // Otherwise the stop that interrupted it is still waiting for its own answer.
      if (running.current === call) {
        running.current = null;
        answered();
        setPending(false);
      }
    }
  }, [visit, hasLeft, answered, show, refresh, setPending]);

  const runProject = useCallback((target: DevServerTarget, approve: boolean, forceInstall: boolean) => prepare(
    () => {
      if (approve) approveScript(target);
      return api.runProject(target.id, target.revision, target.install.revision, approve, forceInstall);
    },
    (next) => {
      if (next.status === "available") return;
      setReconnect(false);
      saveScript(target.id);
    },
  ), [prepare, approveScript, setReconnect, saveScript]);

  const askUnasked = useCallback((ask: () => Promise<DevServerSnapshot>, installs: boolean) => {
    if (hasLeft() || locked.current) return Promise.resolve<RunAnswer>({ busy: true });
    // Whoever waits for it continues only after it is no longer pending.
    const answer: Promise<RunAnswer> = prepare(ask).finally(() => {
      if (unasked.current?.answer === answer) unasked.current = null;
    });
    unasked.current = { answer, installs };
    return answer;
  }, [hasLeft, prepare]);
  const installDependencies = useCallback(
    (target: DevServerTarget) => askUnasked(() => api.installDependencies(target.id), true), [askUnasked],
  );
  const startQuietly = useCallback(
    (target: DevServerTarget) => askUnasked(() => api.startDevServer(target.id, target.revision, false), false), [askUnasked],
  );
  const pendingUnasked = useCallback(() => (hasLeft() ? null : unasked.current?.answer ?? null), [hasLeft]);
  const pendingInstall = useCallback(
    () => (!hasLeft() && unasked.current?.installs ? unasked.current.answer : null), [hasLeft],
  );
  const follow = useCallback(() => {
    if (isPreparing(visit.known.status)) visit.asked = true;
  }, [visit]);
  const stops = useCallback(() => visit.stops, [visit]);

  const requestStart = useCallback(
    (target?: DevServerTarget) => {
      const chosen = target ?? selectedTarget;
      if (hasLeft() || !chosen || pending || snapshot.external) return;
      if (snapshot.status === "available" && snapshot.activeTargetId === chosen.id) {
        setLogsOpen(true);
        return;
      }
      if (chosen.trusted) {
        void runStart(chosen, false);
      } else {
        setConfirmError("");
        setConfirmTarget(chosen);
      }
    },
    [hasLeft, selectedTarget, pending, runStart, snapshot.status, snapshot.activeTargetId, snapshot.external],
  );

  const confirmAndStart = useCallback(async () => {
    if (!confirmTarget) return;
    await runStart(confirmTarget, true);
  }, [confirmTarget, runStart]);

  const resolveConflict = useCallback(async (id: string, action: ConflictAction, automatic = false) => {
    if (hasLeft() || pending || connecting.current || !snapshot.candidates.some((item) => item.id === id)) return;
    if (!automatic) act();
    visit.asked = !automatic;
    connecting.current = true;
    refreshSeq.current++;
    setPending(true);
    try {
      const next = await api.resolveDevServerConflict(id, action);
      if (hasLeft()) return;
      show(visit, next);
      if (next.external) {
        if (!automatic && next.repoPath === visit.repoPath) {
          savePreference(connectedVite(next));
          saveScript(next.activeTargetId);
        }
        setLogsOpen(false);
        if (automatic) notify(`Vite reconectado na porta ${next.port}.`);
      } else if (action === "restart") {
        setReconnect(false);
        saveScript(next.activeTargetId);
      }
    } catch (err) {
      // A stale ticket may have disappeared between discovery and attachment.
      // Wait for the next polling cycle instead of retrying in a tight loop.
      if (automatic) {
        if (!hasLeft()) setUnreachable(visit.known);
        return;
      }
      const updated = await refresh();
      if (hasLeft()) return;
      if (!updated?.error || updated.candidates.length) notify(plainError(err));
    } finally {
      answered();
      if (!hasLeft()) {
        connecting.current = false;
        setPending(false);
      }
    }
  }, [pending, snapshot.candidates, visit, hasLeft, act, answered, saveScript, show, refresh, notify, savePreference, setReconnect]);

  useEffect(() => {
    if (!reconnectId || pending || !codeVisible || confirmTarget || attempted.current === snapshot) return;
    attempted.current = snapshot;
    // Neither of these runs this again when it ends. The next reading does.
    if (document.hidden || document.querySelector("dialog[open]")) return;
    void resolveConflict(reconnectId, "connect", true);
  }, [snapshot, reconnectId, pending, codeVisible, confirmTarget, resolveConflict]);

  const stop = useCallback(async () => {
    if (hasLeft() || (pending && !running.current)) return;
    visit.stops++;
    visit.asked = false;
    act();
    running.current = null;
    unasked.current = null;
    setPending(true);
    try {
      const next = await api.stopDevServer();
      if (hasLeft()) return;
      setReconnect(false);
      show(visit, next);
    } catch (err) {
      if (!hasLeft()) notify(plainError(err));
    } finally {
      if (!hasLeft()) setPending(false);
    }
  }, [visit, pending, hasLeft, act, show, notify, setReconnect]);

  const restart = useCallback(async () => {
    if (hasLeft() || pending) return;
    act();
    visit.asked = true;
    setPending(true);
    try {
      const next = await api.restartDevServer();
      if (!hasLeft()) show(visit, next);
    } catch (err) {
      const message = plainError(err);
      const updated = await refresh();
      if (hasLeft()) return;
      const targetId = updated?.activeTargetId ?? selectedTarget?.id ?? null;
      const refreshedTarget =
        updated?.plan?.targets.find((item) => item.id === targetId) ?? null;
      if (refreshedTarget && !refreshedTarget.trusted) {
        setConfirmError(message);
        setConfirmTarget(refreshedTarget);
      } else {
        notify(message);
      }
    } finally {
      answered();
      if (!hasLeft()) setPending(false);
    }
  }, [visit, pending, hasLeft, act, answered, show, refresh, selectedTarget?.id, notify]);

  const clearLogs = useCallback(async () => {
    if (hasLeft()) return;
    try {
      const next = await api.clearDevServerLogs();
      if (!hasLeft()) show(visit, next);
    } catch (err) {
      if (!hasLeft()) notify(plainError(err));
    }
  }, [hasLeft, show, notify]);

  return {
    snapshot,
    discovery,
    reading: pendingRead,
    logs: visit.logs,
    selectedTarget,
    remembered,
    rememberedId,
    reconnecting,
    setReconnect,
    lastScript: lastTarget,
    selectTarget,
    pending,
    logsOpen,
    setLogsOpen,
    keepOutputClosed,
    confirmTarget,
    confirmError,
    dismissConfirm,
    requestStart,
    confirmAndStart,
    resolveConflict,
    stop,
    restart,
    clearLogs,
    refresh,
    hasLeft,
    current,
    runProject,
    startQuietly,
    installDependencies,
    pendingInstall,
    pendingUnasked,
    follow,
    stops,
    acts,
    approvals,
  };
}
