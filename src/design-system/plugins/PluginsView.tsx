import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentController } from "../../agent/useAgent";
import { setupStatus } from "../../lib/agentSetup";
import { api } from "../../lib/tauri";
import type { EditorLink } from "../../shell/EditorDialog";
import type { AcpHarnessConfig } from "../../types";
import { ToolkitMarketplace } from "../ToolkitMarketplace";
import { ChangeBar } from "./ChangeBar";
import { ActionButton, Foreign, Group } from "./controls";
import { DefaultCard } from "./DefaultCard";
import { DeliveryView } from "./DeliveryView";
import { RepositoryList } from "./RepositoryList";
import { toInstall } from "./SetupDialog";
import { SetupItems, SetupNotes, useAsked, Views } from "./SetupParts";
import { BuiltinNotice, DefaultNotice } from "./UpdateNotices";
import { projectScope, useAgentSetup, useDelivery } from "./useAgentSetup";
import { usePackageUpdates } from "./usePackageUpdates";

interface Props {
  /** Folder of the project on the screen. */
  project: string | null;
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
  /** Another number when a default changed in Settings. */
  defaultsRevision: number;
  /** Opens the default with this key in Settings. */
  onDefault: (key: string) => void;
}

const pages = ["Instalados", "Explorar", "O que o agente recebe"] as const;
export type PluginsPage = (typeof pages)[number];

/** What Braid sends to the agent of this project. The parent mounts it again for another project or profile. */
export function PluginsView({
  project, config, agent, busy, editorLink, page, onPage, toRepository, onRepository, onBraid, defaultsRevision, onDefault,
}: Props) {
  const hasRepo = !!project;
  const reading = useAgentSetup({ config, busy, revision: defaultsRevision });
  const { setup, loadError, reload, changes, clearFailure } = reading;
  const delivery = useDelivery(setup, agent.session, config, hasRepo);
  const updates = usePackageUpdates(setup, projectScope, hasRepo);
  const [query, setQuery] = useState("");
  const { root, ask, dialog } = useAsked(reading, busy);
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

  const reasons = useMemo(() => new Map(delivery.delivery?.left.map(({ id, reason }) =>
    [id.replace(/@[^@]*$/, ""), reason ?? ""])), [delivery.delivery]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={root} tabIndex={-1} className="braid-scroll min-h-0 flex-1 overflow-y-auto text-xs text-body outline-none">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 p-5 leading-relaxed">
          <Views label="Visões de Plugins" pages={pages} page={page} onPage={(next) => {
            onPage(next);
            setQuery("");
            clearFailure();
          }} />
          <SetupNotes reading={reading} busy={busy} loading="Lendo os plugins do projeto…"
            failed="Não foi possível ler os plugins deste projeto." />
          {!hasRepo && <p>Abra um projeto com repositório para escolher o que o agente recebe. Você já pode ver o que existe em Explorar.</p>}

          {setup && page === "Instalados" && (
            <>
              {project && (
                <>
                  <BuiltinNotice setup={setup} locked={locked} changes={changes} />
                  {setup.defaultUpdate && (
                    <DefaultNotice setup={setup} digest={setup.defaultUpdate.digest} project={project} locked={locked} changes={changes} />
                  )}
                  <DefaultCard setup={setup} locked={locked} changes={changes}
                    onConnect={() => void changes.change("connect", () => api.connectToolkit(setup.connects))} />
                </>
              )}
              <SetupItems setup={setup} locked={locked} changes={changes} updates={updates} reasons={reasons} hasRepo={hasRepo} onAsk={ask}
                onExplore={(name) => {
                  setQuery(name);
                  onPage("Explorar");
                }} />
              {hasRepo && (
                <Group ref={repository} title="Encontrados no repositório"
                  note={setup.repository.length
                    ? "O agente só recebe o que você incluir."
                    : "Nenhuma skill, MCP, hook ou instrução neste repositório."}>
                  {!!setup.repository.length && (
                    <RepositoryList items={setup.repository} locked={locked} changes={changes} reasons={reasons} editorLink={editorLink}
                      onReview={(item) => ask({ kind: "repository", shown: setup, id: item.id })} />
                  )}
                </Group>
              )}
              <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                <p><Foreign>{hasRepo ? setupStatus(setup) : `Os plugins vêm do padrão do ${setup.designSystem}`}</Foreign></p>
                <div className="flex flex-wrap gap-2">
                  <ActionButton onClick={() => onDefault(setup.defaultKey)}>Ver padrão</ActionButton>
                  {project && setup.connected && setup.customized && (
                    <ActionButton locked={locked} onClick={() => ask({ kind: "return", shown: setup, project })}>Voltar ao padrão</ActionButton>
                  )}
                </div>
              </footer>
            </>
          )}
          {setup && page === "Explorar" && (
            <ToolkitMarketplace setup={setup} scope={projectScope} hasRepo={hasRepo} locked={locked} initialQuery={query} onChanged={reload}
              onInstall={(offer) => ask(toInstall(setup, offer))} />
          )}
          {hasRepo && page === "O que o agente recebe" && (
            <DeliveryView {...delivery} repository={setup?.repository ?? []} config={config} session={agent.session} onReload={delivery.reload} />
          )}
        </div>
      </div>
      {hasRepo && <ChangeBar agent={agent} delivery={delivery.delivery} locked={locked} />}
      {dialog}
    </div>
  );
}
