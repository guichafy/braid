import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, Play, Square, Terminal } from "lucide-react";
import { emptyLibrary, useLibraryIndex } from "./useLibraryIndex";
import { isLivePreviewRunning } from "../lib/componentWorkbench";
import { filterCards, installedTargets, libraryCards, localGroups, type LibraryCard } from "../lib/componentLibrary";
import type { ExampleNode } from "../lib/componentExample";
import { providerKey, readContext, resolveContext } from "../lib/previewContext";
import type {
  CodeConnectEntry, ComponentCatalog, DesignSystemProfile, DetectedShadcnConfig, ScannedComponent, ShadcnAddOutcome,
} from "../types";
import type { Part } from "./ComponentTemplates";
import { useWorkbenchPreview } from "./useWorkbenchPreview";
import { LibraryHost, LibraryPreview } from "./LibraryPreview";
import { ExampleContext, ExampleConsent } from "./RegistryExample";
import { RegistryPreview } from "./RegistryPreview";
import { LibraryGallery, control } from "./LibraryGallery";
import { LibraryDetail } from "./LibraryDetail";
import { LibraryManage } from "./LibraryManage";

export interface LibraryLocation {
  query: string;
  status: LibraryCard["status"] | null;
  source: string | null;
  selectedKey: string | null;
  partKey: string | null;
  scrollTop: number;
  focusKey: string | null;
}

export const initialLocation: LibraryLocation = {
  query: "", status: null, source: null, selectedKey: null, partKey: null, scrollTop: 0, focusKey: null,
};

export function linkedLocation(location: LibraryLocation, component: ScannedComponent, catalog: ComponentCatalog,
  profile: DesignSystemProfile | null, config: DetectedShadcnConfig | null): LibraryLocation {
  // Visibility choices do not change which root owns a linked export.
  const key = providerKey(component);
  const parent = localGroups(catalog, profile, config, {}).find(group => group.parts.some(part => providerKey(part) === key));
  return { ...location, selectedKey: parent?.key ?? key, partKey: parent ? key : null, focusKey: parent?.key ?? key };
}

export interface LibraryActions {
  links: CodeConnectEntry[];
  linkTarget: string | null;
  onLink: (component: ScannedComponent) => void;
  onOpenLink: (entryId: string) => void;
  onAddToTemplate: (part: Part) => void;
  onUseInAgent: (text: string) => void;
  onOpenComponentCode: (component: ScannedComponent) => void;
}

export interface LibraryView {
  location: LibraryLocation;
  onNavigate: (next: LibraryLocation) => void;
  controls: ReactNode;
  preview: (mode: "tile" | "detail", example: { tree: ExampleNode } | { issue: string }, name?: string, generation?: number) => ReactNode;
}

interface Props extends LibraryActions, Pick<LibraryView, "location" | "onNavigate"> {
  catalog: ComponentCatalog;
  activeDesignSystem: DesignSystemProfile | null;
  config: DetectedShadcnConfig | null;
  contextKey: string;
  repoPath: string | null;
  onSelectRepo: () => void;
  agentBusy: boolean;
  installRevision: number;
  onInstalled: (result: ShadcnAddOutcome) => boolean;
}

export function ComponentExplorer({ catalog, activeDesignSystem, config, contextKey, repoPath, location, onNavigate,
  onSelectRepo, agentBusy, installRevision, onInstalled, ...actions }: Props) {
  const [managing, setManaging] = useState(false);
  const [receipt, setReceipt] = useState<{ item: string; choice: string; summary: string; warning: boolean }>();
  const revision = useMemo(() => JSON.stringify(catalog.localComponents.map(c => [c.id, providerKey(c)])), [catalog]);
  const { library, setLibrary, registry } = useLibraryIndex(repoPath, contextKey, revision + ":" + installRevision,
    activeDesignSystem?.spec === "shadcn-registry" ? config : null, location.selectedKey);
  const { installs, choices, sources } = library ?? emptyLibrary;
  const groups = useMemo(() => localGroups(catalog, activeDesignSystem, config, choices),
    [catalog, activeDesignSystem, config, choices]);
  const cards = useMemo(() => libraryCards(groups, sources.flatMap(s => s.items), installs), [groups, installs, sources]);
  const selected = groups.find(group => group.key === location.selectedKey);
  const card = cards.find(c => c.key === location.selectedKey) ??
    (selected && libraryCards([{ ...selected, visible: true }], [], installs)[0]);
  const targets = receipt && !receipt.warning ? installedTargets(receipt.item, groups, installs) : [];
  const choosing = receipt && receipt.item === location.selectedKey && targets.length > 0;
  const chosen = targets.find(group => group.key === receipt?.choice) ?? (!receipt?.choice && targets.length === 1 ? targets[0] : null);
  function openTarget(key: string) {
    onNavigate({ ...location, selectedKey: key, focusKey: key, partKey: null });
  }
  useLayoutEffect(() => {
    if (choosing && chosen) openTarget(chosen.key);
  }, [choosing, chosen?.key]);
  const showInstalled = !location.selectedKey && targets.length > 0 &&
    !filterCards(cards, location.query, location.status, location.source).some(c => installs[c.key] === receipt?.item);
  const context = useMemo(() => {
    try { return resolveContext(readContext(contextKey), catalog.localComponents); }
    catch { return null; }
  }, [contextKey, catalog]);
  const { livePreview, liveBusy, requestStartLivePreview, handleStopLivePreview, errorMsg,
    logsOpen, setLogsOpen, trustDialog, manifestNonce } = useWorkbenchPreview(!!repoPath, revision);
  const session = isLivePreviewRunning(livePreview) && livePreview.repoPath === repoPath ? livePreview : null;
  const plan = livePreview?.plan?.repoPath === repoPath ? livePreview?.plan : null;
  const start = (name?: string) => plan && !session ? <button disabled={liveBusy} onClick={requestStartLivePreview}
    aria-label={name ? `Iniciar prévia do projeto para ver ${name}` : undefined}
    className={control + " border-accent/35 bg-selected text-accent"}>
    <Play size={14} />{liveBusy ? "Aguarde…" : "Iniciar prévia"}
  </button> : null;
  const controls = <>
    {session ? <button className={control} disabled={liveBusy} onClick={handleStopLivePreview}>
      <Square className="text-success" size={12} />Parar prévia
    </button> : start()}
    {!!livePreview?.logs.length && <button className={control} aria-expanded={logsOpen} onClick={() => setLogsOpen(!logsOpen)}>
      <Terminal size={14} />Saída
    </button>}
  </>;
  const preview: LibraryView["preview"] = (mode, example, name) => {
    if (!session) {
      if (plan && !plan.dependenciesInstalled) return "Instale as dependências do projeto.";
      if (plan) return mode === "detail" ? "Inicie a prévia para interagir com o componente." : start(name);
      return livePreview?.unsupportedReason ?? "Prévia Vite indisponível";
    }
    if (!context) return "Revise os providers em Vínculos → Analisar todos.";
    if ("issue" in example) return example.issue;
    return <LibraryPreview mode={mode} tree={example.tree} session={session} context={context} revision={String(manifestNonce)} />;
  };
  const view = { location, onNavigate, controls, preview };
  const back = <button onClick={() => onNavigate({ ...location, selectedKey: null, partKey: null })}
    className="inline-flex items-center gap-2 py-1 font-medium text-accent hover:underline">
    <ArrowLeft size={15} />Voltar à galeria
  </button>;

  return <section aria-label="Componentes React" className="@container flex min-w-0 flex-1 flex-col overflow-hidden bg-workspace text-xs text-body">
    {errorMsg && <p role="alert" className="px-5 pt-3 text-danger">{errorMsg}</p>}
    {livePreview?.status === "error" && <p role="alert" className="px-5 pt-3 text-danger">Falha ao iniciar a prévia. Confira a saída do Vite e tente novamente.</p>}
    {logsOpen && livePreview && <pre role="region" aria-label="Saída da prévia real"
      className="braid-scroll max-h-28 shrink-0 overflow-auto bg-panel px-5 py-3 text-[11px]">
      {livePreview.logs.filter(line => line.stream === "system").map(line => line.text).join("\n") || "Nenhum evento registrado."}
    </pre>}
    {library && !library.scope && <p role="alert" className="px-5 pt-3 text-warning">Não foi possível ler as escolhas da biblioteca. Exibindo a detecção automática.</p>}
    {receipt && (showInstalled || location.selectedKey === receipt.item || (location.selectedKey && installs[location.selectedKey] === receipt.item)) &&
      <div role={receipt.warning ? "alert" : "status"} className="flex flex-wrap items-center gap-2 break-words px-5 pt-3">
        {receipt.summary}
        {showInstalled && <button className={control} onClick={() => {
          onNavigate({ ...initialLocation, status: "installed", focusKey: targets[0].key });
          setReceipt(undefined);
        }}>Ver instalados</button>}
      </div>}
    <ExampleContext.Provider value={registry.examples}>
      <LibraryHost session={session}>
        {/* The local export is already known during an index refresh. Keep its edits and active tab mounted. */}
        {repoPath && !library && !selected ? <p className="p-5">Abrindo biblioteca…</p> :
          !location.selectedKey ? <LibraryGallery {...view} registry={registry} cards={cards} links={actions.links}
            projectName={repoPath?.split(/[\\/]/).pop()} partial={catalog.discovery?.partial}
            onManage={library?.scope && !registry.progress ? () => setManaging(true) : undefined} onSelectRepo={onSelectRepo} /> :
          choosing ? <div className="space-y-3 overflow-auto p-5">
            {back}
            <h1 className="text-base font-semibold text-ink">Escolha o componente instalado</h1>
            {targets.map(group => <button key={group.key} className={control + " mr-2"} onClick={() => openTarget(group.key)}>
              {group.root.name} · {group.root.importPath}
            </button>)}
          </div> :
          card?.status === "available" && card.item ? (
            <RegistryPreview key={JSON.stringify([contextKey, library?.configRevision, card.key])}
              agentBusy={agentBusy} stylesheet={config?.tailwindCss} onInstalled={(result, summary, choice, current) => {
                if (!onInstalled(result) || !current) return;
                setReceipt({ item: card.key, summary, choice, warning: result.partial || !!result.warning });
              }}
              card={card} scope={library?.scope ?? ""} location={location} onNavigate={onNavigate} back={back} />
          ) : card && selected && (!location.partKey || selected.parts.some(p => providerKey(p) === location.partKey))
            ? <LibraryDetail key={card.key} {...view} actions={actions} card={card} group={selected} back={back}
                installation={card.status === "installed" ? {
                  item: installs[card.key], busy: agentBusy, stylesheet: config?.tailwindCss,
                  onInstalled(result, summary, current) {
                    if (!onInstalled(result) || !current) return;
                    setReceipt({ item: installs[card.key], summary, choice: card.key, warning: result.partial || !!result.warning });
                  },
                } : undefined} />
            : <div className="p-5">{back}<p className="mt-5">Este componente ou parte não está mais na biblioteca. Confira o arquivo e o export do projeto.</p></div>}
      </LibraryHost>
    </ExampleContext.Provider>
    {registry.offer && <ExampleConsent offer={registry.offer} decide={registry.decide} />}
    {managing && library && <LibraryManage groups={groups} library={library} onChange={setLibrary} onClose={() => setManaging(false)} />}
    {trustDialog}
  </section>;
}
