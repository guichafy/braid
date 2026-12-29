import { useCallback, useEffect, useState } from "react";
import { plainError } from "../../agent/runProject";
import { api } from "../../lib/tauri";
import type { AgentSetup, PackageUpdates, SetupScope } from "../../types";

export type Updates = ReturnType<typeof usePackageUpdates>;

/** Asks the sources once for what is installed, and again only when that changes or the person asks. It does not hold
 *  the screen. Call it above the pages, so that going from one to another asks nothing. */
export function usePackageUpdates(setup: AgentSetup | undefined, scope: SetupScope, hasRepo = true) {
  const [answer, setAnswer] = useState<{ of: string; updates: PackageUpdates }>();
  const [attempt, setAttempt] = useState(0);
  const plugins = setup?.connected && hasRepo ? setup.packages.filter(({ entry, known }) => entry !== null && known) : [];
  const isEnabled = (id: string) => setup?.market.sources.some((source) => source.id === id && source.enabled);
  const of = plugins.length ? JSON.stringify([attempt, ...plugins.map(({ key, digest, source }) => [key, digest, isEnabled(source)])]) : "";
  useEffect(() => {
    if (!of) return;
    let active = true;
    void api.checkPackageUpdates(scope).then(
      (updates) => { if (active) setAnswer({ of, updates }); },
      (error) => {
        const unchecked = plugins.map(({ key }) => ({ key, reason: plainError(error) }));
        if (active) setAnswer({ of, updates: { updates: [], unchecked } });
      },
    );
    return () => { active = false; };
  }, [of, scope]);
  // An answer about another version says nothing about this one.
  const current = answer?.of === of ? answer.updates : undefined;
  return {
    /** Nothing for a plugin that is the current one. */
    of: useCallback((key: string) => ({
      version: current?.updates.find((it) => it.key === key)?.version,
      unchecked: current?.unchecked.find((it) => it.key === key)?.reason,
    }), [current]),
    checking: !!of && !current,
    again: useCallback(() => setAttempt((value) => value + 1), []),
  };
}
