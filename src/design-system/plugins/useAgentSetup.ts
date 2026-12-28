import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { plainError } from "../../agent/runProject";
import { api } from "../../lib/tauri";
import type { AcpHarnessConfig, AcpSessionInfo, AgentSetup, Delivery, SetupScope } from "../../types";

export const projectScope: SetupScope = { kind: "project" };

/** What the person can change, with the refusal of the last change beside what they used. */
export interface SetupChanges {
  /** Where they go. */
  scope: SetupScope;
  /** Which one is on its way. Empty when there is none. */
  pending: string;
  failure: { at: string; message: string } | null;
  /** Answers whether it was done. One at a time: another click meanwhile does nothing. */
  change: (at: string, task: () => Promise<AgentSetup>) => Promise<boolean>;
}

interface SetupOptions {
  /** The same object while it is the same place. */
  scope?: SetupScope;
  config: AcpHarnessConfig;
  busy: boolean;
  /** While it is not, another page can change the setup, so what was read is forgotten. */
  visible?: boolean;
  /** Another number when a default changed in another place, which no event of the backend tells. */
  revision: number;
  /** A change was saved, even if nobody is looking anymore. */
  onSaved?: () => void;
  /** The page is behind another one, where what is said beside an item is not seen. */
  covered?: boolean;
  /** A change was refused, and the person left without seeing it. */
  onLost?: (message: string) => void;
}

/** The setup of the open project, or of a default. The parent mounts it again for another project, profile or default. */
export function useAgentSetup({ scope = projectScope, config, busy, visible = true, revision, covered = false, onSaved, onLost }: SetupOptions) {
  const [setup, setSetup] = useState<AgentSetup>();
  const [loadError, setLoadError] = useState("");
  const [pending, setPending] = useState("");
  const [failure, setFailure] = useState<SetupChanges["failure"]>(null);
  const changing = useRef(false);
  const readAgain = useRef(false);
  // Only the last reading counts, and none of the ones that started before a change.
  const reading = useRef(0);

  const latest = useRef<AgentSetup>(undefined);
  const shown = useRef(visible);
  shown.current = visible;
  const told = useRef({ onSaved, onLost });
  told.current = { onSaved, onLost };
  const left = useRef(false);
  const isCovered = useRef(covered);
  const unseen = useRef("");
  useLayoutEffect(() => {
    isCovered.current = covered;
    if (!covered) unseen.current = "";
  }, [covered]);
  const show = useCallback((next: AgentSetup) => {
    if (!shown.current) return;
    latest.current = next;
    setSetup((current) => current && JSON.stringify(current) === JSON.stringify(next) ? current : next);
    setLoadError("");
  }, []);

  const read = useCallback(async () => {
    const mine = ++reading.current;
    try {
      const next = await api.getAgentSetup(scope);
      if (mine === reading.current) show(next);
    } catch (error) {
      if (mine === reading.current) setLoadError(plainError(error));
    }
  }, [scope, show]);

  const reload = useCallback(async () => {
    if (changing.current) readAgain.current = true;
    else await read();
  }, [read]);

  const change = useCallback<SetupChanges["change"]>(async (at, task) => {
    if (changing.current) return false;
    changing.current = true;
    readAgain.current = false;
    reading.current++;
    setPending(at);
    setFailure(null);
    let done = false;
    try {
      const next = await task();
      told.current.onSaved?.();
      show(next);
      done = true;
    } catch (error) {
      const message = plainError(error);
      if (left.current) told.current.onLost?.(message);
      else if (shown.current) setFailure({ at, message });
      if (isCovered.current) unseen.current = message;
      // What the person saw may be why it was refused.
      readAgain.current = true;
    }
    if (readAgain.current) await read();
    changing.current = false;
    setPending("");
    return done;
  }, [read, show]);

  // The agent, a `git pull` and the settings change what is on the screen too. Reading does not wait for the agent.
  useEffect(() => {
    if (visible) return void reload();
    reading.current++;
    setSetup(undefined);
    setFailure(null);
  }, [config, reload, visible, revision]);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (visible && wasBusy.current && !busy) void reload();
    wasBusy.current = busy;
  }, [busy, reload, visible]);
  useEffect(() => {
    if (!visible) return;
    const again = () => void reload();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [reload, visible]);
  // Together with what leaves the screen, so no refusal falls between the two.
  useLayoutEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      reading.current++;
      if (unseen.current) told.current.onLost?.(unseen.current);
    };
  }, []);

  const changes: SetupChanges = { scope, pending, failure, change };
  return { setup, loadError, reload, changes, latest, clearFailure: useCallback(() => setFailure(null), []) };
}

/** What the next session receives. Without a project there is nothing to ask. */
export function useDelivery(
  setup: AgentSetup | undefined,
  session: AcpSessionInfo,
  config: AcpHarnessConfig,
  hasRepo: boolean,
) {
  const [answer, setAnswer] = useState<{ of: string; delivery?: Delivery; error?: string }>();
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  // An answer about another session or another agent says nothing about this one.
  const of = JSON.stringify([
    session.connected, session.sessionId, session.sent, config.provider, config.binary, config.args, config.useMockAgent,
  ]);
  useEffect(() => {
    if (!hasRepo || !setup) return;
    let active = true;
    setLoading(true);
    void api.getAgentDelivery().then(
      (delivery) => { if (active) setAnswer({ of, delivery }); },
      (error) => { if (active) setAnswer({ of, error: plainError(error) }); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [setup, of, config, hasRepo, revision]);
  const current = answer?.of === of ? answer : undefined;
  return {
    delivery: current?.delivery,
    error: current?.error ?? "",
    loading,
    reload: useCallback(() => setRevision((value) => value + 1), []),
  };
}
