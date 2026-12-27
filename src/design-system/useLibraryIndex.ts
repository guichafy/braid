import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../lib/tauri";
import { refreshIndex, sourceReader } from "../lib/registryIndex";
import type { DetectedShadcnConfig, LibraryState } from "../types";

export const emptyLibrary: LibraryState = { scope: "", installs: {}, choices: {}, configRevision: "", sources: [] };
const refreshSource = sourceReader(api.searchShadcnItems);

export function useLibraryIndex(repoPath: string | null, contextKey: string, revision: string, config: DetectedShadcnConfig | null,
  selectedKey: string | null) {
  const [library, setLibrary] = useState<LibraryState | null>(null);
  const [progress, setProgress] = useState<{ source: string; loaded: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const configKey = JSON.stringify(config);

  useLayoutEffect(() => {
    let current = true;
    setProgress(null);
    setFailed(false);
    setLibrary(null);
    if (repoPath) void api.libraryState().then(state => {
      if (current) setLibrary(state);
    }).catch(() => { if (current) setLibrary(emptyLibrary); });
    return () => {
      current = false;
      pending.current?.abort();
      pending.current = null;
    };
  }, [repoPath, contextKey, revision, configKey]);

  const previousKey = useRef(selectedKey);
  useLayoutEffect(() => {
    const previous = previousKey.current;
    previousKey.current = selectedKey;
    if (!previous?.startsWith("@") || selectedKey || !library?.scope) return;
    // Returning from a remote item may reveal new part names, conflicts or a verified local owner.
    // Preserve gallery focus and never let a late read replace a newer index or another profile.
    let current = true;
    void api.libraryState().then(next => {
      if (current && next.scope === library.scope) setLibrary(old => old === library ? next : old);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [selectedKey, contextKey, repoPath]);

  const sources = config && library?.configRevision ? [...new Set(["@shadcn", ...config.registries])] : [];
  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setProgress(null);
  }
  async function refresh() {
    if (!library || !sources.length || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setFailed(false);
    try {
      await refreshIndex(sources, controller.signal, (source, loaded) => setProgress({ source, loaded }),
        refreshSource, async (source, items) => {
          const state = await api.saveLibrarySource(library.scope, library.configRevision, source, items);
          if (!controller.signal.aborted) setLibrary(state);
        });
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (pending.current === controller) cancel();
    }
  }
  return { library, setLibrary, registry: { sources, progress, refresh, cancel, failed, index: library?.sources ?? [] } };
}
