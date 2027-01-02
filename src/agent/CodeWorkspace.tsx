import { useEffect, useState, type ReactNode } from "react";
import { projectPathOf } from "../lib/tasks";
import type { FigNode, VisualIssue, WorkspaceSnapshot } from "../types";
import type { InspectedElement } from "./browser";
import type { AgentController } from "./useAgent";
import { CodeBrowser } from "./CodeBrowser";
import { CodeExperiment } from "./CodeHistory";
import {
  DevServerOutputPanel,
  DevServerTrustDialog,
} from "./DevServerControl";
import { FastRefresh } from "./FastRefresh";
import type { CodeConnectViewMode } from "../design-system/CodeConnectView";
import { MissingImports } from "./MissingImports";
import { RepositoryFiles, type RequestedRepositoryFile } from "./RepositoryFiles";
import type { EditorLink } from "../shell/EditorDialog";
import type { DevServerController } from "./useDevServer";
import type { RunController } from "./useRunProject";

export type CodePage = "browser" | "components" | "files";

interface Props {
  workspace: WorkspaceSnapshot;
  agent: AgentController;
  devServer: DevServerController;
  runner: RunController;
  /** Braid created this project in the opening that is on screen. */
  created: boolean;
  /** A task, or the folder of the project again, opened since the project was entered. */
  folderChanged: boolean;
  docId: string | null;
  selection: FigNode | null;
  attached: boolean;
  /** Sends a request to the conversation without passing through its field. */
  onSendRequest: (request: string) => void;
  visible: boolean;
  busyElsewhere: boolean;
  page: CodePage;
  /** Which part of Code Connect is on screen: the links in Designer, the components in Developer. */
  connectView: CodeConnectViewMode | null;
  shared: boolean;
  onShared: (shared: boolean) => void;
  onPage: (page: CodePage) => void;
  onPrepare: (request: string) => void;
  onSelectRepo: () => void;
  onSwitchRepository: (snap: WorkspaceSnapshot, warning: string | null) => void;
  /** The open folder is the copy of an experiment. */
  onExperiment: () => void;
  onCapture: (result: { workspace: WorkspaceSnapshot; docId: string; frameId: string; truncated: boolean }) => void;
  onInspectSite: (element?: InspectedElement | null) => void;
  inspectRequestNonce?: number;
  onReportIssue: (issue: VisualIssue) => void;
  colorRevision: number;
  externalTree?: boolean;
  onAttachFile: (path: string) => void;
  onOpenFig: (path: string) => void;
  requestedFile?: RequestedRepositoryFile | null;
  editorLink: EditorLink;
  children: ReactNode;
}

export function CodeWorkspace({
  contentKey,
  ...props
}: Props & { contentKey: string }) {
  return (
    <section
      aria-label={props.visible ? "Tarefas" : "Vínculos"}
      className="min-h-0 min-w-0 flex-1 flex-col"
      // Designer borrows this section for Code Connect alone, which stays one instance.
      style={{ display: props.visible || props.connectView ? "flex" : "none" }}
    >
      <CodeContent key={contentKey} {...props} />
    </section>
  );
}

function CodeContent({
  workspace,
  agent,
  devServer,
  runner,
  created,
  folderChanged,
  docId,
  selection,
  attached,
  onSendRequest,
  visible,
  busyElsewhere,
  page,
  connectView,
  onShared,
  onPage,
  onPrepare,
  onSelectRepo,
  onCapture,
  onSwitchRepository,
  onExperiment,
  onInspectSite,
  inspectRequestNonce,
  onReportIssue,
  externalTree,
  onAttachFile,
  onOpenFig,
  requestedFile,
  colorRevision,
  editorLink,
  children,
}: Props) {
  const { turns, busy, session } = agent;
  const images = workspace.documents.find((d) => d.id === docId)?.images;
  const [filesVisited, setFilesVisited] = useState(false);
  const [configRevision, setConfigRevision] = useState(0);
  const lastTurn = turns.filter((turn) => turn.result || turn.error).at(-1)?.id ?? "";
  const profile = workspace.designSystems.find((ds) => ds.id === workspace.activeDesignSystemId);
  const locked = busy || busyElsewhere;

  useEffect(() => {
    const refresh = () => setConfigRevision((n) => n + 1);
    window.addEventListener("braid:code-restored", refresh);
    return () => window.removeEventListener("braid:code-restored", refresh);
  }, []);

  useEffect(() => {
    if (visible && page === "files") setFilesVisited(true);
  }, [visible, page]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Also mounted in Vínculos, so that a dismissed warning does not come back after a visit. */}
      {(visible || connectView === "figma") && workspace.targetRepoPath && (
        <FastRefresh
          repoPath={workspace.targetRepoPath}
          visible={visible && (page === "files" || page === "browser")}
          busy={locked}
          canRestartServer={
            (devServer.snapshot.status === "running" && !devServer.snapshot.external) ||
            devServer.snapshot.status === "starting" ||
            devServer.snapshot.status === "error"
          }
          restartingServer={devServer.pending || devServer.snapshot.status === "stopping"}
          onRestartServer={() => void devServer.restart()}
          onConfigured={() => {
            setConfigRevision((n) => n + 1);
            void devServer.refresh();
          }}
        />
      )}
      {visible && workspace.targetRepoPath && (
        <DevServerTrustDialog controller={devServer} repoPath={workspace.targetRepoPath} />
      )}
      {children}
      {workspace.targetRepoPath && (
        <CodeExperiment active={visible && (page === "files" || page === "browser")} busy={locked || devServer.pending} onSwitch={onSwitchRepository} onActive={onExperiment} />
      )}
      <div className={!visible || page !== "files" && page !== "browser" ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
        <div className="flex min-h-0 min-w-0 flex-1">
          {filesVisited && (
            <div className={page === "files" ? "flex min-w-0 flex-1" : "hidden"}>
              <RepositoryFiles
                repoPath={workspace.targetRepoPath}
                onSelectRepo={onSelectRepo}
                busy={locked}
                revision={lastTurn + "/" + configRevision + "/" + colorRevision}
                externalTree={externalTree}
                onAttachFile={onAttachFile}
                onOpenFig={onOpenFig}
                requestedFile={requestedFile}
                editorLink={editorLink}
                onAsk={(path) =>
                  onPrepare(`Revise o arquivo ${JSON.stringify(path)} no repositório selecionado. `)
                }
              />
            </div>
          )}
          <CodeBrowser
            active={visible && page === "browser"}
            projectPath={projectPathOf(workspace)}
            created={created}
            folderChanged={folderChanged}
            config={workspace.acpConfig}
            session={session}
            busy={locked}
            canvasBusy={busyElsewhere}
            devServer={devServer}
            runner={runner}
            node={selection}
            attached={attached}
            docId={docId}
            images={images}
            onShared={onShared}
            inspectRequestNonce={inspectRequestNonce}
            routesRevision={`${lastTurn}/${configRevision}`}
            onSendDiagnostics={onSendRequest}
            onCapture={onCapture}
            onInspect={onInspectSite}
            onIssue={onReportIssue}
            editorLink={editorLink}
          />
        </div>
      </div>
      <div className={visible ? "contents" : "hidden"}>
        <DevServerOutputPanel
          controller={devServer}
          onOpenBrowser={page === "browser" ? undefined : () => onPage("browser")}
        >
          {profile && workspace.targetRepoPath && (
            <MissingImports profile={profile} revision={`${lastTurn}/${devServer.snapshot.status}`} />
          )}
        </DevServerOutputPanel>
      </div>
    </div>
  );
}
