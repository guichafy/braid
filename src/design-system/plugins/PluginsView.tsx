import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { MonitorCog } from "lucide-react";
import type { AgentController } from "../../agent/useAgent";
import { marketKey, setupStatus } from "../../lib/agentSetup";
import { api } from "../../lib/tauri";
import type { EditorLink } from "../../shell/EditorDialog";
import type { AcpHarnessConfig, AgentSetup, SetupPackage } from "../../types";
import { ToolkitMarketplace } from "../ToolkitMarketplace";
import { ChangeBar } from "./ChangeBar";
import { ActionButton, Foreign, Group, Refusal, Switch } from "./controls";
import { DefaultCard } from "./DefaultCard";
import { DeliveryView } from "./DeliveryView";
import { PackageList } from "./PackageList";
import { RepositoryList } from "./RepositoryList";
import { SetupDialog, type Asked } from "./SetupDialog";
import { projectScope, useAgentSetup, useDelivery, type SetupChanges } from "./useAgentSetup";

interface Props {
  hasRepo: boolean;
  config: AcpHarnessConfig;
  /** The one of Desenvolvedor, which is the only one that receives these items. */
  agent: AgentController;
  /** An agent of any area is at work, and the backend refuses changes. */
  busy: boolean;
  editorLink: EditorLink;
  page: PluginsPage;
  onPage: (page: PluginsPage) => void;
  /** The person asked for **Encontrados no repositório**, and not only for the page. */
  toRepository: boolean;
  onRepository: () => void;
  /** The switch of Braid's own server, which the chat shows too. */
  onBraid: (on: boolean) => void;
}

const pages = ["Instalados", "Explorar", "O que o agente recebe"] as const;
export type PluginsPage = (typeof pages)[number];

/** What Braid sends to the agent of this project. The parent mounts it again for another project or profile. */
export function PluginsView({ hasRepo, config, agent, busy, editorLink, page, onPage, toRepository, onRepository, onBraid }: Props) {
  const { setup, loadError, reload, changes, latest, clearFailure } = useAgentSetup(config, busy);
  const delivery = useDelivery(setup, agent.session, config, hasRepo);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<Asked>();
  const root = useRef<HTMLDivElement>(null);
  const acted = useRef(false);
  const repository = useRef<HTMLElement>(null);
  const locked = busy || !!changes.pending;

  const braid = setup?.braid;
  useEffect(() => { if (braid !== undefined) onBraid(braid); }, [braid, onBraid]);

  // The request is of this visit: only the first reading, in the page that has the list, can answer it.
  const [seeking, setSeeking] = useState(false);
  useEffect(() => {
    if (!toRepository) return;
    setSeeking(true);
    onRepository();
  }, [toRepository]);
  useEffect(() => {
    if (!seeking || (!setup && !loadError && page === "Instalados")) return;
    setSeeking(false);
    repository.current?.scrollIntoView({ block: "start" });
    repository.current?.focus({ preventScroll: true });
  }, [seeking, setup, loadError, page]);

  // What had the focus can leave with the change, such as a package that was removed.
  useEffect(() => {
    if (dialog || changes.pending) acted.current = true;
    else if (acted.current) {
      acted.current = false;
      if (document.activeElement === document.body) root.current?.focus();
    }
  }, [dialog, changes.pending]);

  const reasons = useMemo(() => new Map(delivery.delivery?.left.map(({ id, reason }) =>
    [id.replace(/@[^@]*$/, ""), reason ?? ""])), [delivery.delivery]);

  function close() {
    setDialog(undefined);
    clearFailure();
  }

  async function confirm(task: () => Promise<AgentSetup>) {
    if (await changes.change("dialog", task)) close();
    else setDialog((current) => current && latest.current ? { ...current, shown: latest.current } : current);
  }

  const plugins = setup?.packages.filter((pkg) => pkg.kind === "plugin") ?? [];
  const loose = setup?.packages.filter((pkg) => pkg.kind !== "plugin") ?? [];
  const list = setup && {
    all: setup.packages, connected: setup.connected, locked, changes, reasons,
    isApprovable: (pkg: SetupPackage) => setup.connects.some(({ id }) => id.startsWith(`${pkg.key}/`)),
    isOffered: (pkg: SetupPackage) => setup.market.items.some((item) => marketKey(item) === pkg.key),
    onExplore: (name: string) => {
      setQuery(name);
      onPage("Explorar");
    },
    onReview: (pkg: SetupPackage, ids?: string[]) => setDialog({ kind: "items", shown: setup, key: pkg.key, ids }),
    onRemove: (pkg: SetupPackage) => setDialog({ kind: "remove", shown: setup, pkg }),
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={root} tabIndex={-1} className="braid-scroll min-h-0 flex-1 overflow-y-auto text-xs text-body outline-none">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 p-5 leading-relaxed">
          <div role="group" aria-label="Visões de Plugins" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line">
            {pages.map((label) => (
              <button key={label} type="button" aria-pressed={page === label}
                className="border-b-2 border-transparent pb-2 font-medium text-muted hover:text-ink aria-pressed:border-accent aria-pressed:text-ink"
                onClick={() => {
                  onPage(label);
                  setQuery("");
                  clearFailure();
                }}>
                {label}
              </button>
            ))}
          </div>

          {loadError && (
            <div role="alert" className="space-y-2 rounded-xl border border-line bg-panel p-4">
              <p className="font-semibold text-ink">Não foi possível ler os plugins deste projeto.</p>
              <p className="text-danger wrap-anywhere">{loadError}</p>
              <ActionButton onClick={() => void reload()}>Tentar novamente</ActionButton>
            </div>
          )}
          {!setup && !loadError && <p role="status">Lendo os plugins do projeto…</p>}
          {setup?.notice && <Warning><Foreign>{setup.notice}</Foreign></Warning>}
          {setup?.market.damaged && (
            <Warning>
              O arquivo com as suas fontes está danificado, e as que você adicionou não aparecem. Os itens instalados
              continuam. Ao atualizar ou mudar as fontes em Explorar, o Braid guarda esse arquivo com outro nome e recomeça.
            </Warning>
          )}
          {busy && <p>Aguarde o agente terminar para mudar os itens.</p>}
          {!hasRepo && <p>Abra um projeto com repositório para escolher o que o agente recebe. Você já pode ver o que existe em Explorar.</p>}

          {setup && list && page === "Instalados" && (
            <>
              {hasRepo && (
                <DefaultCard setup={setup} locked={locked} changes={changes}
                  onConnect={() => void changes.change("connect", () => api.connectToolkit(setup.connects))} />
              )}
              <Group title="Plugins">
                {!!plugins.length && <PackageList packages={plugins} {...list} />}
                <BraidRow on={setup.braid} hasRepo={hasRepo} locked={locked} changes={changes} />
              </Group>
              <Group title="Skills e MCPs avulsos" note={!loose.length && "Nenhum item. Procure em Explorar."}>
                {!!loose.length && <PackageList packages={loose} {...list} />}
              </Group>
              {hasRepo && (
                <Group ref={repository} title="Encontrados no repositório"
                  note={setup.repository.length
                    ? "O agente só recebe o que você incluir."
                    : "Nenhuma skill, MCP, hook ou instrução neste repositório."}>
                  {!!setup.repository.length && (
                    <RepositoryList items={setup.repository} locked={locked} changes={changes} reasons={reasons} editorLink={editorLink}
                      onReview={(item) => setDialog({ kind: "repository", shown: setup, id: item.id })} />
                  )}
                </Group>
              )}
              {hasRepo && setup.connected && (
                <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                  <p>{setupStatus(setup)}</p>
                  {setup.customized && (
                    <ActionButton locked={locked} onClick={() => setDialog({ kind: "return", shown: setup })}>Voltar ao padrão</ActionButton>
                  )}
                </footer>
              )}
            </>
          )}
          {setup && page === "Explorar" && (
            <ToolkitMarketplace setup={setup} hasRepo={hasRepo} locked={locked} initialQuery={query} onChanged={reload}
              onInstall={(item) => setDialog({ kind: "install", shown: setup, item })} />
          )}
          {hasRepo && page === "O que o agente recebe" && (
            <DeliveryView {...delivery} repository={setup?.repository ?? []} config={config} session={agent.session} onReload={delivery.reload} />
          )}
        </div>
      </div>
      {hasRepo && <ChangeBar agent={agent} delivery={delivery.delivery} locked={locked} />}

      {dialog && (
        <SetupDialog asked={dialog} pending={changes.pending === "dialog"} locked={locked} confirm={confirm} onClose={close}
          error={changes.failure?.at === "dialog" ? changes.failure.message : ""} />
      )}
    </div>
  );
}

const Warning = ({ children }: { children: ReactNode }) => (
  <p role="note" className="rounded-xl border border-warning bg-panel p-4 text-ink">{children}</p>
);

/** Braid's own server, which does not depend on the default. */
function BraidRow({ on, hasRepo, locked, changes }: { on: boolean; hasRepo: boolean; locked: boolean; changes: SetupChanges }) {
  const heading = useId();
  return (
    <article aria-labelledby={heading} className="space-y-2 rounded-xl border border-line bg-panel p-4">
      <div className="flex items-start gap-3">
        <MonitorCog className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 id={heading} className="text-sm font-semibold text-ink">Braid</h3>
          <p className="text-muted">MCP · Acompanha o Braid</p>
        </div>
        {hasRepo && (
          <Switch label="Braid" checked={on} locked={locked} busy={changes.pending === "braid"}
            onChange={(enabled) => void changes.change("braid", () => api.setBraidMcp(projectScope, enabled))} />
        )}
      </div>
      <div className="space-y-2 pl-7">
        <Refusal at="braid" failure={changes.failure} />
        <p>Em Desenvolvedor, o agente consulta as camadas, as imagens, os tokens e o Code Connect do projeto.</p>
      </div>
    </article>
  );
}
