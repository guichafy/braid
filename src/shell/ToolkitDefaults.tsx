import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useState } from "react";
import { plainError } from "../agent/runProject";
import { ActionButton } from "../design-system/plugins/controls";
import { toInstall } from "../design-system/plugins/SetupDialog";
import { AddButton, SetupItems, SetupNotes, useAsked, Views } from "../design-system/plugins/SetupParts";
import { BuiltinNotice } from "../design-system/plugins/UpdateNotices";
import { useAgentSetup } from "../design-system/plugins/useAgentSetup";
import { usePackageUpdates } from "../design-system/plugins/usePackageUpdates";
import { ToolkitMarketplace } from "../design-system/ToolkitMarketplace";
import { defaultNames, type DefaultKey } from "../lib/agentSetup";
import { api } from "../lib/tauri";
import type { AcpHarnessConfig, SetupScope, ToolkitDefault } from "../types";

interface Props {
  /** Key of the default to start with. */
  first?: string;
  config: AcpHarnessConfig;
  /** An agent of any area is at work, and the backend refuses changes. */
  busy: boolean;
  /** Another number after each change, also one that ends after this page was closed. */
  revision: number;
  /** Another section is on the screen. */
  covered: boolean;
  /** A default or a source changed. */
  onChanged: () => void;
  /** The key of a server of a default was saved, replaced or removed. */
  onKey: (key: DefaultKey) => void;
  /** A change was refused, and the person left without seeing it. */
  onLost: (message: string) => void;
}

/** What each Design System gives to the projects of this computer. Every change is saved at once. */
export function ToolkitDefaults({ first, ...props }: Props) {
  const heading = useId();
  const [defaults, setDefaults] = useState<ToolkitDefault[]>();
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState(first);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => {
    let active = true;
    setError("");
    void api.listToolkitDefaults().then(
      (list) => { if (active) setDefaults(list); },
      (err) => { if (active) setError(plainError(err)); },
    );
    return () => { active = false; };
  }, []);
  useEffect(load, [load]);
  const names = useMemo(() => defaults && defaultNames(defaults), [defaults]);
  const key = defaults?.some((it) => it.key === chosen) ? chosen : defaults?.[0]?.key;
  return (
    <div className="flex flex-col gap-6 p-5 text-xs leading-relaxed text-body">
      <section aria-labelledby={heading} className="space-y-3">
        <h2 id={heading} className="text-sm font-semibold text-ink">Padrão do Design System</h2>
        {names && key !== undefined && (
          // Another one would leave the change on its way without a place for its answer.
          <select aria-label="Design System" value={key} disabled={saving} onChange={(event) => setChosen(event.target.value)}
            className="max-w-full rounded-lg border border-edge bg-panel px-2.5 py-1.5 font-medium text-ink">
            {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
        <p>
          Vale para os projetos deste computador que seguem o padrão. Cada mudança é salva na hora e chega ao agente na
          próxima conexão.
        </p>
      </section>
      {error && (
        <div role="alert" className="space-y-2 rounded-xl border border-line bg-panel p-4">
          <p className="font-semibold text-ink">Não foi possível ler os Design Systems.</p>
          <p className="text-danger wrap-anywhere">{error}</p>
          <ActionButton onClick={load}>Tentar novamente</ActionButton>
        </div>
      )}
      {key !== undefined && <DefaultItems key={key} defaultKey={key} onSaving={setSaving} {...props} />}
    </div>
  );
}

const pages = ["Instalados", "Explorar"] as const;

function DefaultItems({ defaultKey, config, busy, revision, covered, onChanged, onKey, onLost, onSaving }: Omit<Props, "first"> & {
  defaultKey: string;
  onSaving: (saving: boolean) => void;
}) {
  const scope = useMemo<SetupScope>(() => ({ kind: "default", key: defaultKey }), [defaultKey]);
  const reading = useAgentSetup({ scope, config, busy, revision, onSaved: onChanged, onLost });
  const { setup, reload, changes, clearFailure, seen } = reading;
  const updates = usePackageUpdates(setup, scope);
  const [page, setPage] = useState<(typeof pages)[number]>("Instalados");
  const [query, setQuery] = useState("");
  const [toSource, setToSource] = useState(false);
  function go(next: typeof page) {
    setPage(next);
    setQuery("");
    clearFailure();
  }
  const { root, ask, dialog, wanted } = useAsked(reading, busy, {
    toInstalled: () => go("Instalados"),
    toSource: () => {
      go("Explorar");
      setToSource(true);
    },
  });
  // The dialog can already be closed while React waits for its native close event.
  useLayoutEffect(() => {
    if (changes.failure && !covered && root.current?.closest("dialog")?.open) seen();
  }, [changes.failure, covered, root, seen]);
  const saving = !!changes.pending;
  const locked = busy || saving;
  useEffect(() => onSaving(saving), [saving, onSaving]);
  // The sources are the same in every project.
  const sourcesChanged = useCallback(async () => {
    onChanged();
    await reload();
  }, [onChanged, reload]);
  return (
    <div ref={root} tabIndex={-1} className="flex flex-col gap-6 outline-none">
      <Views label="Visões do padrão" pages={pages} page={page} onPage={go}>
        {setup && <AddButton setup={setup} onAsk={ask} />}
      </Views>
      <SetupNotes reading={reading} busy={busy} loading="Lendo este padrão…" failed="Não foi possível ler este padrão." />
      {setup && page === "Instalados" && (
        <>
          <BuiltinNotice setup={setup} locked={locked} changes={changes} />
          <SetupItems setup={setup} locked={locked} changes={changes} updates={updates} keys={{ ...wanted, onChanged: (server) => onKey({ default: defaultKey, server }) }} onAsk={ask} onExplore={(name) => {
            setQuery(name);
            setPage("Explorar");
          }} />
        </>
      )}
      {setup && page === "Explorar" && (
        <ToolkitMarketplace setup={setup} scope={scope} hasRepo={false} locked={locked} initialQuery={query} onChanged={sourcesChanged}
          toSource={toSource} onSource={() => setToSource(false)}
          onInstall={(offer) => ask(toInstall(setup, offer))} />
      )}
      {dialog}
    </div>
  );
}
