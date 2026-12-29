import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MonitorCog, Plus } from "lucide-react";
import { marketKey, waitingForKey } from "../../lib/agentSetup";
import { api } from "../../lib/tauri";
import type { AgentSetup, PackageReview, SetupPackage, ShownProject } from "../../types";
import { ActionButton, Foreign, Group, Refusal, Switch } from "./controls";
import { PackageList } from "./PackageList";
import type { Download } from "./PluginReview";
import { SetupDialog, type Asked } from "./SetupDialog";
import type { KeyPlace } from "./ServerKeys";
import type { SetupChanges, useAgentSetup } from "./useAgentSetup";
import type { Updates } from "./usePackageUpdates";

type Reading = ReturnType<typeof useAgentSetup>;

interface Ways {
  /** To **Instalados**, where the person sees what was added. */
  toInstalled: () => void;
  /** To the form of **Explorar** that adds a source. */
  toSource: () => void;
}

/** The dialog that confirms a change, and where the focus goes after a change. Give `root` to what scrolls. */
export function useAsked({ changes, latest, clearFailure }: Reading, busy: boolean, { toInstalled, toSource }: Ways) {
  const [asked, setAsked] = useState<Asked>();
  const root = useRef<HTMLDivElement>(null);
  const acted = useRef(false);
  const [wanted, setWanted] = useState("");

  // What had the focus can leave with the change, such as a package that was removed.
  useEffect(() => {
    if (asked || changes.pending) acted.current = true;
    else if (acted.current) {
      acted.current = false;
      if (document.activeElement === document.body) root.current?.focus();
    }
  }, [asked, changes.pending]);

  // A second download of the same plugin would end the first, whichever came last.
  const downloads = useRef(new Map<string, Promise<PackageReview>>());
  const { scope } = changes;
  const download = useCallback<Download>((wanted) => {
    const key = JSON.stringify([scope, wanted]);
    const known = downloads.current.get(key);
    if (known) return known;
    const answer = "source" in wanted ? api.reviewPackage(scope, wanted.source, wanted.name) : api.reviewCustom(scope, wanted);
    const review = answer.finally(() => downloads.current.delete(key));
    downloads.current.set(key, review);
    return review;
  }, [scope]);

  function close() {
    setAsked(undefined);
    clearFailure();
  }

  async function confirm(task: () => Promise<AgentSetup>, installed?: string) {
    if (await changes.change("dialog", task)) {
      const waiting = installed && latest.current && waitingForKey(latest.current, installed);
      close();
      if (waiting) setWanted(`${installed}/${waiting}`);
      if (waiting || asked?.kind === "add") toInstalled();
    } else setAsked((current) => current && latest.current ? { ...current, shown: latest.current } : current);
  }

  return {
    root,
    ask: setAsked,
    /** For the rows, which ask for the key of what was installed. */
    wanted: { wanted, onWanted: useCallback(() => setWanted(""), []) },
    dialog: asked && (
      <SetupDialog asked={asked} scope={scope} pending={changes.pending === "dialog"} locked={busy || !!changes.pending}
        confirm={confirm} download={download} clearError={clearFailure} onClose={close} onSource={() => {
          close();
          toSource();
        }} error={changes.failure?.at === "dialog" ? changes.failure.message : ""} />
    ),
  };
}

interface AddProps {
  setup: AgentSetup;
  /** Without a project there is nothing to add to, except in a default. */
  hasRepo?: boolean;
  onAsk: (asked: Asked) => void;
}

/** What is not in **Explorar**. A source can always be added, because it is of this computer. */
export function AddButton({ setup, hasRepo = true, onAsk }: AddProps) {
  const blocked = !hasRepo ? "Abra um projeto com repositório para adicionar plugins, skills e MCPs. Uma fonte você já pode adicionar."
    : !setup.connected ? `Use o padrão do ${setup.designSystem} para adicionar plugins, skills e MCPs. Uma fonte você já pode adicionar.` : "";
  return <ActionButton icon={<Plus className="size-3.5" aria-hidden="true" />} onClick={() => onAsk({ kind: "add", shown: setup, blocked })}>Adicionar</ActionButton>;
}

interface ViewsProps<T extends string> {
  label: string;
  pages: readonly T[];
  page: T;
  onPage: (page: T) => void;
  /** Beside them. */
  children?: ReactNode;
}

export function Views<T extends string>({ label, pages, page, onPage, children }: ViewsProps<T>) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-5 gap-y-2 border-b border-line">
      <div role="group" aria-label={label} className="flex flex-wrap gap-x-5 gap-y-1">
        {pages.map((name) => (
          <button key={name} type="button" aria-pressed={page === name}
            className="border-b-2 border-transparent pb-2 font-medium text-muted hover:text-ink aria-pressed:border-accent aria-pressed:text-ink"
            onClick={() => onPage(name)}>
            {name}
          </button>
        ))}
      </div>
      {children && <div className="pb-2">{children}</div>}
    </div>
  );
}

const Warning = ({ children }: { children: ReactNode }) => (
  <p role="note" className="rounded-xl border border-warning bg-panel p-4 text-ink">{children}</p>
);

interface NotesProps {
  reading: Reading;
  busy: boolean;
  /** Said while it is read, and when it cannot be. */
  loading: string;
  failed: string;
}

/** What comes before the items, in every view: what cannot be read or changed now. */
export function SetupNotes({ reading: { setup, loadError, reload }, busy, loading, failed }: NotesProps) {
  return (
    <>
      {loadError && (
        <div role="alert" className="space-y-2 rounded-xl border border-line bg-panel p-4">
          <p className="font-semibold text-ink">{failed}</p>
          <p className="text-danger wrap-anywhere">{loadError}</p>
          <ActionButton onClick={() => void reload()}>Tentar novamente</ActionButton>
        </div>
      )}
      {!setup && !loadError && <p role="status">{loading}</p>}
      {setup?.notice && <Warning><Foreign>{setup.notice}</Foreign></Warning>}
      {setup?.market.damaged && (
        <Warning>
          O arquivo com as suas fontes está danificado, e as que você adicionou não aparecem. Os itens instalados
          continuam. Ao atualizar ou mudar as fontes em Explorar, o Braid guarda esse arquivo com outro nome e recomeça.
        </Warning>
      )}
      {busy && <p>Aguarde o agente terminar para mudar os itens.</p>}
    </>
  );
}

interface ItemsProps {
  setup: AgentSetup;
  locked: boolean;
  changes: SetupChanges;
  updates: Updates;
  /** Why something that is on stays out, by `<package>/<item>`. */
  reasons?: Map<string, string>;
  /** Without a project there is nothing to turn on, except in a default. */
  hasRepo?: boolean;
  /** What is on the screen, except in a default. */
  shown?: ShownProject;
  keys: Omit<KeyPlace, "shown">;
  onExplore: (name: string) => void;
  onAsk: (asked: Asked) => void;
}

const nobodySaid = new Map<string, string>();

/** The plugins, and the skills and MCP servers apart from them, of a project or of a default. */
export function SetupItems({ setup, locked, changes, updates, reasons = nobodySaid, hasRepo = true, shown, keys, onExplore, onAsk }: ItemsProps) {
  const plugins = setup.packages.filter((pkg) => pkg.kind === "plugin");
  const loose = setup.packages.filter((pkg) => pkg.kind !== "plugin");
  const list = {
    all: setup.packages, connected: setup.connected, locked, changes, updates, reasons, onExplore, keys: { ...keys, shown: shown ?? null },
    isApprovable: (pkg: SetupPackage) => setup.connects.some(({ id }) => id.startsWith(`${pkg.key}/`)),
    isOffered: (pkg: SetupPackage) => setup.market.items.some((item) => marketKey(item) === pkg.key)
      || setup.market.plugins.some(({ name, blocked }) => !blocked && `plugin:${name}` === pkg.key),
    isEnabled: (source: string) => setup.market.sources.some(({ id, enabled }) => id === source && enabled),
    onPlugin: ({ source, entry }: SetupPackage) => entry !== null && onAsk({ kind: "plugin", shown: setup, source, name: entry }),
    onReview: (pkg: SetupPackage, ids?: string[]) => onAsk({ kind: "items", shown: setup, key: pkg.key, ids }),
    onRemove: (pkg: SetupPackage) => onAsk({ kind: "remove", shown: setup, pkg }),
  };
  return (
    <>
      <Group title="Plugins">
        {!!plugins.length && <PackageList packages={plugins} {...list} />}
        <BraidRow on={setup.braid} canTurn={hasRepo} locked={locked} changes={changes} />
      </Group>
      <Group title="Skills e MCPs avulsos" note={!loose.length && "Nenhum item. Procure em Explorar ou use Adicionar."}>
        {!!loose.length && <PackageList packages={loose} {...list} />}
      </Group>
    </>
  );
}

/** Braid's own server, which does not depend on the default. */
function BraidRow({ on, canTurn, locked, changes }: { on: boolean; canTurn: boolean; locked: boolean; changes: SetupChanges }) {
  const heading = useId();
  return (
    <article aria-labelledby={heading} className="space-y-2 rounded-xl border border-line bg-panel p-4">
      <div className="flex items-start gap-3">
        <MonitorCog className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 id={heading} className="text-sm font-semibold text-ink">Braid</h3>
          <p className="text-muted">MCP · Acompanha o Braid</p>
        </div>
        {canTurn && (
          <Switch label="Braid" checked={on} locked={locked} busy={changes.pending === "braid"}
            onChange={(enabled) => void changes.change("braid", () => api.setBraidMcp(changes.scope, enabled))} />
        )}
      </div>
      <div className="space-y-2 pl-7">
        <Refusal at="braid" failure={changes.failure} />
        <p>Em Desenvolvedor, o agente consulta as camadas, as imagens, os tokens e o Code Connect do projeto.</p>
        {changes.scope.kind === "default" && (
          <p>Aqui você escolhe como um projeto começa. Os que já foram conectados mantêm a própria escolha.</p>
        )}
      </div>
    </article>
  );
}
