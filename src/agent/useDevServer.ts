import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, isTauriRuntime } from "../lib/tauri";
import {
  connectedVite,
  createServerLogs,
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
  // Meanwhile a failure or a Vite found is only state, and does not open the output later either.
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
  // Without approving or installing anything, and without counting as a choice of the person.
  runQuietly: (target: DevServerTarget) => Promise<RunAnswer>;
  // Only with an approval that already exists. Never asks for one and never starts the server.
  installDependencies: (target: DevServerTarget) => Promise<RunAnswer>;
  // The answer of `installDependencies`, while there is none yet.
  pendingInstall: () => Promise<RunAnswer> | null;
  // The same for anything that nobody asked for: a request of the person continues after it.
  pendingUnasked: () => Promise<RunAnswer> | null;
  // How many times the person stopped the server in this visit, answered or not.
  stops: () => number;
  // How many times the person decided something about the server in this visit, stopping included.
  acts: number;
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
  storageKey: string | null;
  logs: ServerLogs;
  // Last state sent to React, to tell news from repetition as soon as it arrives.
  known: DevServerState;
  stops: number;
}

function startVisit(projectPath: string | null, repoPath: string | null): Visit {
  return {
    projectPath,
    repoPath,
    storageKey: projectPath && repoPath && vitePreferenceKey(projectPath, repoPath),
    logs: createServerLogs(),
    known: EMPTY_STATE,
    stops: 0,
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
  const [visit, setVisit] = useState(() => startVisit(projectPath, repoPath));
  const [preference, setPreference] = useState(() => readPreference(visit));
  const [lastTarget, setLastTarget] = useState(() => repoPath && lastScript(repoPath));
  // Restore the workspace script before discovery, even if it isn't the recommended one.
  const [preferredTargetId, setPreferredTargetId] = useState(lastTarget ?? preference?.targetId ?? null);
  const [acts, setActs] = useState(0);
  // The state in which an automatic connection failed. A later reading may try again.
  const [unreachable, setUnreachable] = useState<DevServerState | null>(null);
  const shownError = useRef<string | null>(null);
  const shownOffer = useRef(false);
  const quiet = useRef(false);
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
  // The `run_project` or `install_dependencies` without an answer. Stopping is what interrupts it.
  const running = useRef<object | null>(null);
  const unasked = useRef<{ answer: Promise<RunAnswer>; installs: boolean } | null>(null);

  // Start over during render, not in an effect: React discards this pass, so no frame
  // shows the new project with the state of the previous one.
  if (visit.projectPath !== projectPath || visit.repoPath !== repoPath) {
    const next = startVisit(projectPath, repoPath);
    const saved = readPreference(next);
    const last = repoPath && lastScript(repoPath);
    setVisit(next);
    setPreference(saved);
    setLastTarget(last);
    setPreferredTargetId(last ?? saved?.targetId ?? null);
    setActs(0);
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
    shownError.current = null;
    shownOffer.current = false;
    quiet.current = false;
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
    if (!hasLeft()) quiet.current = closed;
  }, [hasLeft]);
  const act = useCallback(() => setActs((count) => count + 1), []);
  const saveScript = useCallback((targetId: string | null) => {
    if (hasLeft() || !visit.repoPath || !targetId) return;
    rememberScript(visit.repoPath, targetId);
    setLastTarget(targetId);
  }, [visit, hasLeft]);

  // React skips a state it already has. `again` renders even a repeated one, so that effects
  // look at it once more.
  const show = useCallback((owner: Visit, { logs, ...next }: DevServerSnapshot, again = false) => {
    owner.logs.write(logs);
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

  // In Canvas, a new error waits for Code. One already shown in Code does not open again.
  useEffect(() => {
    if (snapshot.error && !codeVisible && !quiet.current) return;
    if (snapshot.error && snapshot.error !== shownError.current && !quiet.current) setLogsOpen(true);
    shownError.current = snapshot.error;
  }, [snapshot.error, codeVisible, visit]);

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

  const offering = snapshot.status === "available" && !reconnectId;
  useEffect(() => {
    if (offering && !codeVisible && !quiet.current) return;
    if (offering && !shownOffer.current && !quiet.current) setLogsOpen(true);
    shownOffer.current = offering;
  }, [offering, codeVisible, visit]);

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

  const runStart = useCallback(
    async (target: DevServerTarget, trust: boolean) => {
      if (hasLeft() || pending) return;
      act();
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
        if (!hasLeft()) setPending(false);
      }
    },
    [pending, hasLeft, act, saveScript, show, refresh, notify, setReconnect],
  );

  // What both ways of preparing the project share. `accepted` runs before the answer is shown.
  const prepare = useCallback(async (
    ask: () => Promise<DevServerSnapshot>, accepted?: (next: DevServerSnapshot) => void,
  ): Promise<RunAnswer> => {
    if (hasLeft() || locked.current) return { busy: true };
    const call = {};
    running.current = call;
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
        setPending(false);
      }
    }
  }, [visit, hasLeft, show, refresh, setPending]);

  const runProject = useCallback((target: DevServerTarget, approve: boolean, forceInstall: boolean) => prepare(
    () => api.runProject(target.id, target.revision, target.install.revision, approve, forceInstall),
    (next) => {
      if (next.status === "available") return;
      setReconnect(false);
      saveScript(target.id);
    },
  ), [prepare, setReconnect, saveScript]);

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
  const runQuietly = useCallback((target: DevServerTarget) => askUnasked(
    () => api.runProject(target.id, target.revision, target.install.revision, false, false), false,
  ), [askUnasked]);
  const pendingUnasked = useCallback(() => (hasLeft() ? null : unasked.current?.answer ?? null), [hasLeft]);
  const pendingInstall = useCallback(
    () => (!hasLeft() && unasked.current?.installs ? unasked.current.answer : null), [hasLeft],
  );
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
      if (!hasLeft()) {
        connecting.current = false;
        setPending(false);
      }
    }
  }, [pending, snapshot.candidates, visit, hasLeft, act, saveScript, show, refresh, notify, savePreference, setReconnect]);

  useEffect(() => {
    if (!reconnectId || pending || !codeVisible || confirmTarget || document.hidden
      || document.querySelector("dialog[open]") || attempted.current === snapshot) return;
    attempted.current = snapshot;
    void resolveConflict(reconnectId, "connect", true);
  }, [snapshot, reconnectId, pending, codeVisible, confirmTarget, resolveConflict]);

  const stop = useCallback(async () => {
    if (hasLeft() || (pending && !running.current)) return;
    visit.stops++;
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
      if (!hasLeft()) setPending(false);
    }
  }, [pending, hasLeft, act, show, refresh, selectedTarget?.id, notify]);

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
    runQuietly,
    installDependencies,
    pendingInstall,
    pendingUnasked,
    stops,
    acts,
  };
}
