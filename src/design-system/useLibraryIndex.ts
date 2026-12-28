import { useLayoutEffect, useRef, useState } from "react";
import { bundledExample } from "./RegistryExample";
import { api } from "../lib/tauri";
import { refreshIndex, sourceReader } from "../lib/registryIndex";
import type { DetectedShadcnConfig, ExampleOffer, LibraryState } from "../types";

export const emptyLibrary: LibraryState = { scope: "", installs: {}, choices: {}, configRevision: "", sources: [] };
const refreshSource = sourceReader(api.searchShadcnItems);

// The registry picker and the library mount in separate tabs. Only a successful
// addition schedules a lookup, never opening a project with existing registries.
const additions = new Map<string, Set<string>>();
export function queueRegistryIndex(contextKey: string, name: string) {
  const names = additions.get(contextKey) ?? new Set<string>();
  additions.set(contextKey, names.add(name));
}

export function useLibraryIndex(repoPath: string | null, contextKey: string, revision: string, config: DetectedShadcnConfig | null,
  selectedKey: string | null) {
  const [library, setLibrary] = useState<LibraryState | null>(null);
  const [progress, setProgress] = useState<{ source: string; loaded: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [offer, setOffer] = useState<ExampleOffer & { id: string; source: string }>();
  const [generating, setGenerating] = useState<string>();
  const [versions, setVersions] = useState<Record<string, number>>({});
  const pending = useRef<AbortController | null>(null);
  const configKey = JSON.stringify(config);

  useLayoutEffect(() => {
    let current = true;
    setProgress(null);
    setGenerating(undefined);
    setOffer(undefined);
    setVersions({});
    setFailed(false);
    setLibrary(null);
    if (repoPath) void api.libraryState().then(state => {
      if (!current) return;
      setLibrary(state);
      const added = additions.get(contextKey);
      if (added && state.configRevision && config) {
        additions.delete(contextKey);
        void update(state, config.registries.filter(source => added.has(source)));
      }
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
    setGenerating(undefined);
    setOffer(undefined);
  }
  function decide(allow: boolean) {
    if (!offer) return;
    const controller = pending.current;
    setOffer(undefined);
    void api.decideLibraryExamples(offer.id, offer.revision, allow).catch(() => {
      if (pending.current === controller) cancel();
    });
  }
  function refresh() {
    if (library) void update(library, sources);
  }
  async function update(index: LibraryState, names: string[]) {
    if (!names.length || pending.current) return;
    const batches = new Map<string, string[]>();
    const controller = new AbortController();
    pending.current = controller;
    setFailed(false);
    try {
      await refreshIndex(names, controller.signal, (source, loaded) => setProgress({ source, loaded }),
        refreshSource, async (source, items) => {
          const state = await api.saveLibrarySource(index.scope, index.configRevision, source, items);
          if (controller.signal.aborted) return;
          setLibrary(state);
          const missing = items?.map(item => item.id).filter(id => !bundledExample(id));
          if (missing?.length) batches.set(source, missing);
        });
      // Commit all source indexes first. A missing demo or Chrome must never
      // block another registry or mark a successful index as stale.
      for (const [source, ids] of batches) {
        if (controller.signal.aborted) break;
        setGenerating(source);
        const id = crypto.randomUUID();
        const stop = () => { void api.stopLibraryExamples(id).catch(() => {}); };
        controller.signal.addEventListener("abort", stop);
        try {
          await api.captureLibraryExamples(index.scope, index.configRevision, source, ids, id, item => {
            if (!controller.signal.aborted) setVersions(old => ({ ...old, [item]: (old[item] ?? 0) + 1 }));
          }, request => {
            if (!controller.signal.aborted) setOffer({ ...request, id, source });
          });
        } catch {
          // Existing captures stay available even when generation fails.
        } finally {
          if (!controller.signal.aborted) setOffer(undefined);
          controller.signal.removeEventListener("abort", stop);
        }
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (pending.current === controller) cancel();
    }
  }
  const examples = { scope: library?.scope ?? "", configRevision: library?.configRevision ?? "", generating, versions };
  return { library, setLibrary, registry: { offer, decide, examples, sources, progress, refresh, cancel, failed, index: library?.sources ?? [] } };
}
