import { createPortal } from "react-dom";
import { CommandPalette } from "./shell/CommandPalette";
import { defaultKeyOf, type DefaultKey } from "./lib/agentSetup";
import type { CommandHandlers } from "./lib/commands";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AgentPanel, type AgentPrefillOptions } from "./agent/AgentPanel";
import { AgentAccess, agentNames } from "./agent/AgentAccess";
import { RequestRecovery } from "./agent/RequestRecovery";
import { Slides, isPresentation, presentationName } from "./agent/Slides";
import { ProjectTree } from "./agent/ProjectTree";
import type { ContextSource } from "./agent/requestContext";
import { CodeSidebar } from "./agent/CodeSidebar";
import { CodeWorkspace, type CodePage } from "./agent/CodeWorkspace";
import type { RequestedRepositoryFile } from "./agent/RepositoryFiles";
import { agentDisplayName, canShareCodeBrowser } from "./agent/providers";
import { ScreenQueueBar } from "./agent/ScreenQueueBar";
import { useAgent } from "./agent/useAgent";
import { useScreenQueue } from "./agent/useScreenQueue";
import { TaskForm } from "./agent/tasks/TaskForm";
import { ConflictPanel } from "./agent/tasks/ConflictPanel";
import { TaskHeader } from "./agent/tasks/TaskHeader";
import { ConcludeDialog } from "./agent/tasks/ConcludeDialog";
import { StartTaskDialog } from "./agent/tasks/StartTaskDialog";
import { TaskList } from "./agent/tasks/TaskList";
import { useTasks } from "./agent/tasks/useTasks";
import { buildInspectPrompt, forgetSharing, opensShared, savedSharing, type InspectedElement } from "./agent/browser";
import { forgetScript, plainError } from "./agent/runProject";
import { useDevServer } from "./agent/useDevServer";
import { colorReviewRequest } from "./agent/turn";
import { useRunProject } from "./agent/useRunProject";
import { selectionSize } from "./agent/visualReview";
import { exportNodeToSvg, renderNodeToDataUrl } from "./canvas/exporter";
import { initialLocation, type LibraryLocation } from "./design-system/ComponentExplorer";
import { CodeConnectView, type CodeConnectViewMode } from "./design-system/CodeConnectView";
import { DesignSystemsDialog, type ProfileSwitch } from "./design-system/DesignSystemsDialog";
import { PluginsView, type PluginsPage } from "./design-system/plugins/PluginsView";
import { useBraidSwitch } from "./design-system/plugins/useBraidSwitch";
import { ShadcnRegistries } from "./design-system/ShadcnRegistries";
import { catalogSections, ComponentCatalogView, pluginsSection, projectSection } from "./design-system/ComponentCatalogView";
import type { Part } from "./design-system/ComponentTemplates";
import { ShadcnThemeDialog } from "./design-system/ShadcnThemeDialog";
import { TokensView, type FigmaVariableEditInput } from "./design-system/TokensView";
import { CanvasViewport } from "./editor/CanvasViewport";
import { embedImages, layersWithoutImage } from "./lib/figImages";
import { fontsOfPages, isFontMissing, textBatches } from "./lib/fonts";
import { listenToTypography, registerTypography, typographyRevision } from "./lib/textLayout";
import { findCodeConnectEntry, findFigmaNodeForPreview } from "./lib/figmaGeometry";
import { readImageFile, type ImportImages } from "./editor/ImagePicker";
import { CanvasToolbar } from "./editor/CanvasToolbar";
import { useDesignChanges } from "./editor/DesignChanges";
import { InspectorPanel } from "./editor/InspectorPanel";
import { FileImagesNotice, PastedImagesNotice } from "./editor/MissingImagesNotice";
import { LayerTree, type CanvasSidebarTab } from "./editor/LayerTree";
import { clipboardError, clipboardSource, figmaSelection, hasMissingImages, missingImageCount, unlinkedImageCount } from "./lib/figmaClipboard";
import { findNodeWithParent, resolveSelection } from "./lib/layerTree";
import { noticeDuration } from "./lib/notice";
import { hideImageNotice, isImageNoticeHidden, pathName, unsavedDocuments } from "./lib/projects";
import { nextScreenX, screenOf, screenParent, startingScreen } from "./lib/prototype";
import { canAttachLibrary, libraryNotice } from "./lib/shadcnAssets";
import { libraryThemeNotice } from "./lib/shadcnTheme";
import { lastScreen, pickInitialSelection, rememberScreen, startFrame } from "./lib/startScreen";
import { fileIn, fileInProject, IN_TASK, OPENING_FOLDER, projectPathOf, taskNotice, UPDATING_TASK } from "./lib/tasks";
import { DesignStart } from "./projects/DesignStart";
import { ProjectHome } from "./projects/ProjectHome";
import { PrototypePanel } from "./prototype/PrototypePanel";
import { PrototypePlayer } from "./prototype/PrototypePlayer";
import { ClipboardDialog } from "./shell/ClipboardDialog";
import { DeveloperNav } from "./shell/DeveloperNav";
import { RunProject } from "./shell/RunProject";
import { SettingsDialog, type SettingsSection } from "./shell/SettingsDialog";
import { ToolkitDefaults } from "./shell/ToolkitDefaults";
import { useCodeEditor } from "./shell/EditorDialog";
import { useReplaceFile } from "./shell/ReplaceFile";
import { useProfileSwitch } from "./shell/SwitchProfile";
import { ThemeSwitch } from "./shell/ThemeSwitch";
import { BraidBrand, TopBar } from "./shell/TopBar";
import { useLanding, type ProjectEntry } from "./shell/useLanding";
import { initialView, rememberView, savedView, type ProjectOrigin, type ProjectView } from "./lib/views";
import {
  api,
  isTauriRuntime,
  pickDirectoryDialog,
  pickExportAssetDialog,
  pickFigFileDialog,
  pickSaveFigDialog,
} from "./lib/tauri";
import { suggestTokenMappings } from "./lib/tokenConfig";
import type {
  AcpHarnessConfig,
  AgentMode,
  AgentTaskKind,
  CanvasPage,
  CodeConnectEntry,
  DesignIRDocument,
  DesignPlan,
  EditorOp,
  FigNode,
  ParsedFigDocument,
  ScannedComponent,
  StudioTab,
  TokenExportBundle,
  TokenMappingEntry,
  UpdateDsTokenConfigInput,
  VisualIssue,
  WorkspaceSnapshot,
  ShadcnAddOutcome,
} from "./types";

function findRootFrameForNode(doc: ParsedFigDocument, nodeId: string): FigNode | null {
  for (const page of doc.pages) {
    for (const frame of page.children) {
      if (findNodeWithParent(frame, nodeId)) {
        return frame;
      }
    }
  }
  return null;
}

/** The screen of the last time, which this computer remembers by its place in the project. */
const lastSelection = (snap: WorkspaceSnapshot) => pickInitialSelection(
  snap.documents.map((doc) => doc.filePath ? { ...doc, filePath: fileInProject(snap, doc.filePath) } : doc),
  lastScreen(projectPathOf(snap)),
);

interface ComponentState {
  key: string;
  installRevision: number;
  location: LibraryLocation;
  section: string | null;
  pluginsPage: PluginsPage;
  /** Where to go in **Instalados** as soon as it is there. */
  toRepository: boolean;
  templateName: string;
  parts: Part[];
  unsavedLink: CodeConnectEntry | null;
}

const freshComponentState = (key: string): ComponentState =>
  ({ key, installRevision: 0, location: initialLocation, section: null, pluginsPage: "Instalados", toRepository: false, templateName: "", parts: [], unsavedLink: null });

export interface ProjectStart {
  created: boolean;
  origin: ProjectOrigin;
  /** A new project with a design that came from a `.fig`. */
  imported: boolean;
  /** A request waiting in the Code chat, for the person to review and send. */
  draft?: string;
}

const viewTabs: Record<ProjectView, StudioTab> = { designer: "canvas", developer: "code" };

export default function App() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [showProjects, setShowProjects] = useState(true);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [designStart, setDesignStart] = useState<{ path: string | null; plan: DesignPlan; mappings: TokenMappingEntry[] } | null>(null);
  const [activeTab, setActiveTab] = useState<StudioTab>("canvas");
  // The open project, for what runs after an `await` and must not act on the project of then.
  const shownProject = useRef<string | null>(null);
  const [canvasPage, setCanvasPage] = useState<CanvasPage>("canvas");
  const [canvasSidebarTab, setCanvasSidebarTab] = useState<CanvasSidebarTab>("chat");
  const [inspectorOpen, setInspectorOpen] = useState({ canvas: true, prototype: true });
  const [codePage, setCodePage] = useState<CodePage>("browser");
  // Once visited, Code Connect stays mounted for that repository and profile: its preview, instance
  // and undo wait, inactive, while the person is elsewhere.
  const [connectVisited, setConnectVisited] = useState("");
  const [projectRevision, setProjectRevision] = useState(0);
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ id: string } | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  /** The layer that the person picked, as `docId/nodeId`: a selection that the app made by itself is not here. */
  const [pickedLayer, setPickedLayer] = useState<string | null>(null);
  const pick = useCallback((docId: string | null, nodeId: string) => setPickedLayer(docId && `${docId}/${nodeId}`), []);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [irResult, setIrResult] = useState<{ docId: string; ir: DesignIRDocument } | null>(null);
  const frameIr = irResult?.docId === selectedDocId && irResult.ir.frameId === selectedFrameId ? irResult.ir : null;
  const [startupError, setStartupError] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const tokenRequest = useRef(0);
  const [tokensBundle, setTokensBundle] = useState<TokenExportBundle | null>(null);
  const [draftCodeConnect, setDraftCodeConnect] = useState<CodeConnectEntry | null>(null);
  const [selectedCodeConnectId, setSelectedCodeConnectId] = useState<string | null>(null);
  const [agentPrefillPrompt, setAgentPrefillPrompt] = useState<string | null>(null);
  const [agentPrefillOptions, setAgentPrefillOptions] = useState<AgentPrefillOptions | null>(null);
  const [codeScreenAttached, setCodeScreenAttached] = useState(false);
  const [codeScreenTicked, setCodeScreenTicked] = useState(false);
  const reportCodeScreen = useCallback((attached: boolean, ticked: boolean) => {
    setCodeScreenAttached(attached);
    setCodeScreenTicked(ticked);
  }, []);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [canvasPrefill, setCanvasPrefill] = useState<{ text: string; options: AgentPrefillOptions } | null>(null);
  const [codeBrowserShared, setCodeBrowserShared] = useState(false);
  const [inspectRequestNonce, setInspectRequestNonce] = useState(0);
  const [tokensChatOpen, setTokensChatOpen] = useState(false);
  const [lastTokenEditedDocId, setLastTokenEditedDocId] = useState<string | null>(null);
  const [tokensPendingCodeSync, setTokensPendingCodeSync] = useState(false);
  const [colorRevision, setColorRevision] = useState(0);
  const [requestedCodeFile, setRequestedCodeFile] = useState<RequestedRepositoryFile | null>(null);
  const [designSystemsOpen, setDesignSystemsOpen] = useState(false);
  const [themeScope, setThemeScope] = useState<string>();
  const themeCloseState = useRef<"editing" | "applying" | null>(null);
  /** Closed without it. `defaultKey` is the default to start with. */
  const [settings, setSettings] = useState<{ section: SettingsSection; defaultKey?: string } | null>(null);
  const openSettings = () => setSettings({
    section: "Agente",
    defaultKey: workspace?.targetRepoPath && activeDesignSystem ? defaultKeyOf(activeDesignSystem) : undefined,
  });
  // No event tells that a default changed. Only the interface changes it, and who shows it reads it again.
  const [defaultsRevision, setDefaultsRevision] = useState(0);
  const defaultsChanged = useCallback(() => setDefaultsRevision((revision) => revision + 1), []);
  const [defaultKeys, setDefaultKeys] = useState<(DefaultKey & { session: string })[]>([]);
  const defaultKeysSeen = useCallback(() => setDefaultKeys([]), []);
  const [clipboardOpen, setClipboardOpen] = useState(false);
  const [playback, setPlayback] = useState<{
    session: number; docId: string; startId: string; selectedId: string | null; pinned: boolean;
  } | null>(null);
  const [clipboardSourcePath, setClipboardSourcePath] = useState<string | null>(null);
  const [readingSource, setReadingSource] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimer = useRef<number>(undefined);
  const notify = useCallback((msg: string) => {
    // The same text can come again, so the time of the previous notice must not end this one.
    clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = window.setTimeout(() => setToast(null), noticeDuration(msg));
  }, []);

  const catalogKey = JSON.stringify([workspace?.targetRepoPath, workspace?.activeDesignSystemId]);
  // The project of the open folder, for what this computer remembers: the copy of a task goes away.
  const ownerPath = workspace && projectPathOf(workspace);
  const memoryKey = JSON.stringify([ownerPath, workspace?.activeDesignSystemId]);
  // Code Connect and Componentes share this, and each repository and profile starts over.
  const [componentState, setComponentState] = useState(() => freshComponentState(""));
  const components = componentState.key === catalogKey ? componentState : freshComponentState(catalogKey);
  const patchComponents = (patch: (current: ComponentState) => Partial<ComponentState>) =>
    setComponentState((previous) => {
      const current = previous.key === catalogKey ? previous : freshComponentState(catalogKey);
      return { ...current, ...patch(current) };
    });
  const projectScope = JSON.stringify([projectRevision, projectPath, workspace?.targetRepoPath]);
  // As `shownProject`, also for another folder of the same project.
  const shownScope = useRef(projectScope);
  shownScope.current = projectScope;
  useEffect(() => { setThemeScope(undefined); }, [projectScope]);
  const sessionScope = JSON.stringify([
    workspace?.acpConfig.provider,
    workspace?.acpConfig.binary,
    workspace?.acpConfig.args,
    workspace?.acpConfig.useMockAgent,
  ]);
  const handleAcpConfigChange = useCallback((updated: AcpHarnessConfig) => {
    setWorkspace((prev) => (prev ? { ...prev, acpConfig: updated } : prev));
  }, []);
  const scope = JSON.stringify([projectScope, workspace?.activeDesignSystemId, sessionScope]);
  const agentParams = [projectScope, sessionScope, workspace?.targetRepoPath ?? null, notify, handleAcpConfigChange, !!workspace?.task, projectPath] as const;
  const canvas = useAgent("design", ...agentParams);
  const presentation = useAgent("presentation", ...agentParams);
  const code = useAgent("code", ...agentParams);
  const agents = [canvas, presentation, code];
  const drawing = canvas.busy || presentation.busy;
  const agentBusy = drawing || code.busy;
  const interrupted = agents.find(agent => agent.needsVerification);
  const verification = interrupted
    ? `Verifique a execução anterior com ${agentNames[interrupted.mode]}.`
    : "";
  const [accessMode, setAccessMode] = useState<AgentMode | null>(null);
  const [pickedAgent, setPickedAgent] = useState<AgentMode | null>(null);
  // Move the same composer between the Canvas and task sidebars without remounting
  // its attachments, editor selection, or scroll position.
  const [chatHost] = useState(() => {
    const host = document.createElement("div");
    host.className = "flex min-h-0 min-w-0 flex-1 flex-col";
    return host;
  });
  const placeChat = useCallback((element: HTMLDivElement | null) => {
    if (element) element.append(chatHost);
  }, [chatHost]);
  const [treeOpen, setTreeOpen] = useState(false);
  const [attachment, setAttachment] = useState<ContextSource | null>(null);
  useEffect(() => {
    setPickedAgent(null);
    setAccessMode(null);
    setTreeOpen(false);
    setAttachment(null);
  }, [projectScope]);
  const [braidMcp, setBraidMcp] = useBraidSwitch(catalogKey, !!workspace?.targetRepoPath, defaultsRevision);
  const inTokens = activeTab === "canvas" && canvasPage === "tokens";
  const editorPage = canvasPage === "canvas" || canvasPage === "prototype" ? canvasPage : null;
  const inCanvasEditor = activeTab === "canvas" && editorPage !== null;
  const showInspector = editorPage !== null && inspectorOpen[editorPage];
  const mode = inTokens ? "design" : pickedAgent ?? (activeTab === "code" ? "code" : "design");
  const activeAgent = agents.find(agent => agent.mode === mode)!;
  // Only the display combines agents. Session histories stay separate.
  const taskTurns = useMemo(
    () => [...canvas.turns, ...presentation.turns, ...code.turns].sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0)),
    [canvas.turns, presentation.turns, code.turns],
  );
  const lastCodeTurn = code.turns.filter((turn) => turn.result || turn.error).at(-1)?.id ?? "";
  const devServer = useDevServer(projectPath, workspace?.targetRepoPath ?? null, ownerPath, activeTab === "code", lastCodeTurn, notify);
  const [entry, setEntry] = useState<ProjectEntry | null>(null);
  /** Since the project was entered. */
  const [folderChanged, setFolderChanged] = useState(false);
  const runner = useRunProject(devServer, code, notify, (page) => {
    showView("developer", { codePage: page });
  }, entry, activeTab === "code");
  const installing = devServer.snapshot.status === "installing" || (devServer.pending && !!devServer.pendingInstall());
  const createdHere = Boolean(entry?.created) && entry?.path === ownerPath;
  // A request typed for a project that starts from code is for the app that is about to open, also
  // when the person runs it before it opened on its own.
  const firstOpening = (runner.settling || runner.tookOver) && createdHere && entry?.origin === "code";
  // While Chrome opens to be shared with the agent, the backend refuses a turn. With a shared page
  // already open, the start opens no other Chrome.
  const openingShared = runner.settling && !!workspace?.targetRepoPath && !codeBrowserShared && opensShared({
    saved: savedSharing(ownerPath), createdByBraid: createdHere,
    localAgent: canShareCodeBrowser(workspace.acpConfig), connected: code.session.connected,
  });
  const OPENING = "O app está abrindo. Seu pedido já pode ser escrito.";
  const codeBlocked = firstOpening ? OPENING
    : installing ? "Aguarde a instalação das dependências." : openingShared ? OPENING : "";
  const screenQueue = useScreenQueue(
    code,
    projectScope,
    verification || (installing ? "Aguardando a instalação" : openingShared ? "Aguardando o app abrir"
      : drawing ? "Aguardando o agente de Designer" : ""),
    code.session.connected ? code.session.isMock : workspace?.acpConfig.useMockAgent ?? false,
  );
  /** Answers whether the folder may change: what is left of a stopped queue does not go along. */
  async function leaveQueue() {
    const { queue } = screenQueue;
    const left = queue?.status === "stopped" ? queue.screens.length - queue.done : 0;
    return !left || api.confirmCodeChange("Encerrar a sequência de telas",
      `${left === 1 ? "Falta 1 tela" : `Faltam ${left} telas`} na sequência que parou nesta conversa. Ao sair desta pasta, a sequência acaba.`,
      "Encerrar e sair");
  }
  /** The files of the folder were read again, maybe as other documents. None of them is a new design. */
  function keepScreen(next: WorkspaceSnapshot) {
    previousDocuments.current = next.documents;
    if (next.documents.some((doc) => doc.id === selectedDocId)) return;
    const screen = lastSelection(next);
    setSelectedDocId(screen.docId);
    setSelectedFrameId(screen.frameId);
    setSelectedNodeId(screen.nodeId);
  }
  const tasks = useTasks({
    workspace, notify, mayLeave: leaveQueue,
    agentWorking: agentBusy || screenQueue.queue?.status === "running",
    onRefresh: (next) => {
      keepScreen(next);
      setWorkspace(next);
      void refreshTokens();
      window.dispatchEvent(new Event("braid:code-restored"));
    },
    // The description waits in the field, for the person to review and send.
    onDescribe: (folder, description, started) => {
      // Text kept for the folder, also an erased one, is what the person wants there.
      if (code.unsent.has(folder)) return;
      // A prepared text takes the person to the field, who may be writing elsewhere while a task opens.
      if (!started) return void code.unsent.set(folder, { text: description, taskKind: "general" });
      setAgentPrefillPrompt(description);
      setAgentPrefillOptions(null);
    },
    onSwitch: (next, warning) => {
      enterFolder(next, warning);
      keepScreen(next);
      setLastTokenEditedDocId(null);
      setTokensPendingCodeSync(false);
    },
  });
  const agentsBlocked = tasks.opening ? OPENING_FOLDER : tasks.updating ? UPDATING_TASK : "";
  // Read when a request is ready, which may be long after the click.
  const openingFolder = useRef(false);
  openingFolder.current = !!tasks.opening;
  /** A request is for the open folder, which is about to be another one. */
  function refusesRequest() {
    if (openingFolder.current) notify(OPENING_FOLDER);
    return openingFolder.current;
  }
  const waitFor = agentBusy || screenQueue.queue?.status === "running" ? "Aguarde o agente"
    : installing ? "Aguarde a instalação" : openingShared ? "Aguarde o app abrir" : "";
  const taskWait = waitFor && `${waitFor} para trocar de tarefa.`;
  const undoWait = agentsBlocked || (tasks.conflicts ? "Termine ou cancele a atualização para voltar um pedido."
    : waitFor && `${waitFor} para voltar um pedido.`);
  const conflictsWait = code.permissions.length ? "O agente espera uma resposta sua na conversa." : waitFor && `${waitFor} para resolver os conflitos.`;
  // Since the project was entered, whatever was on screen: choosing where it already is counts too.
  const [chosen, setChosen] = useState(false);
  const moved = showProjects || chosen;
  const screens = workspace?.documents.filter((doc) => doc.role === "screen").length ?? 0;
  useLanding(entry, devServer, screens, moved, () => showView("developer", { codePage: "browser" }));

  const taskCanvas = !!workspace?.task && inCanvasEditor;
  const showCodeChat = taskCanvas || activeTab === "code" && (codePage === "files" || codePage === "browser");
  // Open already in the render that carries a prepared text: the panel focuses its message field
  // before an effect here could show it.
  const codeChatCollapsed = chatCollapsed && !agentPrefillPrompt;
  const [experiment, setExperiment] = useState<string | null>(null);
  // The tasks are of the folder of a project. Without one, and in the copy of an experiment, there is only the conversation.
  const hasTasks = !!workspace?.targetRepoPath && workspace.targetRepoPath !== experiment;
  const inChat = !hasTasks || tasks.panel.view === "conversation" || !!agentPrefillPrompt;
  const permissionPending = workspace?.task ? agents.some(agent => agent.permissions.length) : !!code.permissions.length;
  const inConflicts = !inChat && tasks.panel.view === "conflicts";
  const column = "flex min-h-0 flex-1 flex-col [&>.agent-chat]:flex-1";
  // Tokens belongs to Designer: its side panel is the Canvas chat, never the Code one.
  const showTokensChat = inTokens && tokensChatOpen;
  const [tokenFilter, setTokenFilter] = useState("");
  function openTokens(filter = "") {
    setTokenFilter(filter);
    showView("designer", { canvasPage: "tokens" });
  }

  /** Tokens has the Canvas chat of its own, so a request for permission stays there. */
  function showCanvasPermission(page: CanvasPage) {
    if (page === "tokens") {
      setTokensChatOpen(true);
      return;
    }
    setCanvasPage("canvas");
    setCanvasSidebarTab("chat");
  }

  function showView(view: ProjectView, { canvasPage: nextCanvas, codePage: nextCode }: { canvasPage?: CanvasPage; codePage?: CodePage } = {}) {
    if (nextCanvas) setCanvasPage(nextCanvas);
    if (view === "designer" && canvas.permissions.length) showCanvasPermission(nextCanvas ?? canvasPage);
    if (view === "developer") {
      // Componentes has no chat to answer a request for permission in.
      const page = nextCode ?? codePage;
      setCodePage(code.permissions.length && page === "components" ? "browser" : page);
      if (code.permissions.length) {
        setChatCollapsed(false);
        if (activeTab !== "code" || page === "components") tasks.show({ view: "conversation" });
      }
    }
    setActiveTab(viewTabs[view]);
    setChosen(true);
    // Also a view that does not change: it may be the first choice made in it.
    if (shownProject.current) rememberView(shownProject.current, view);
  }

  const openArea = (tab: StudioTab) => {
    if (tab === "canvas" && workspace?.task && tasks.panel.view === "list") showConversation();
    showView(tab === "canvas" ? "designer" : "developer");
  };

  // A link opened or saved earlier must not win over a layer chosen since then.
  useEffect(() => {
    setSelectedCodeConnectId(null);
    // Nor a draft that Vínculos never showed, which would be read when it first opens. What the
    // person typed is kept apart, in the unsaved link.
    if (workspace && findCodeConnectEntry(selectedNode, workspace.codeConnect)) setDraftCodeConnect(null);
  }, [selectedDocId, selectedNodeId]);

  useEffect(() => {
    setCodeBrowserShared(false);
  }, [scope]);

  useEffect(() => {
    if (canvas.permissions.length) {
      if (workspace?.task || pickedAgent) {
        setPickedAgent("design");
        showConversation();
      }
      showCanvasPermission(canvasPage);
    }
  }, [canvas.permissions.length]);
  useEffect(() => {
    if (inTokens && canvas.permissions.length) setTokensChatOpen(true);
  }, [inTokens]);
  useEffect(() => {
    if (code.permissions.length) {
      if (workspace?.task || pickedAgent) setPickedAgent("code");
      if (codePage === "components") setCodePage("browser");
      if (codePage === "components" || tasks.panel.view === "conflicts") tasks.show({ view: "conversation" });
      setChatCollapsed(false);
    }
  }, [code.permissions.length]);
  /** Of the open folder: the one of the task, or the free one. */
  function showConversation() {
    setChatCollapsed(false);
    tasks.show({ view: "conversation" });
  }
  // A text prepared for the chat must not land out of sight.
  useEffect(() => {
    if (agentPrefillPrompt) {
      setPickedAgent(null);
      showConversation();
    }
  }, [agentPrefillPrompt]);

  useEffect(() => {
    if (!attachment) return;
    window.dispatchEvent(new CustomEvent("braid:attach-context", { detail: attachment }));
    setAttachment(null);
  }, [attachment]);
  useEffect(() => {
    if (presentation.permissions.length) {
      setPickedAgent("presentation");
      showConversation();
      if (activeTab === "canvas") showCanvasPermission("canvas");
    }
  }, [presentation.permissions.length]);

  const refreshTokens = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const request = ++tokenRequest.current;
    setTokenError(null);
    setTokensBundle(null);
    try {
      const bundle = await api.getDesignTokens();
      if (request === tokenRequest.current) setTokensBundle(bundle);
    } catch (err) {
      if (request === tokenRequest.current) setTokenError(String(err));
    }
  }, []);

  const loadWorkspace = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setStartupError(null);
    try {
      const snap = await api.getWorkspaceState();
      const project = projectPathOf(snap);
      if (project && snap.task) {
        setShowProjects(false);
        setActiveTab("code");
        setCodePage("files");
        tasks.show({ view: "conversation" });
      }
      setWorkspace(snap);
      setProjectPath(project);
      shownProject.current = project;
      const init = lastSelection(snap);
      setSelectedDocId(init.docId);
      setSelectedFrameId(init.frameId);
      setSelectedNodeId(init.nodeId);
      await refreshTokens();
    } catch (err) {
      setStartupError(String(err));
    }
  }, [refreshTokens, tasks.show]);

  useEffect(() => { void loadWorkspace(); }, [loadWorkspace]);

  // Subscribe to real-time workspace updates pushed by Rust (e.g., Devin live MCP canvas writes!)
  useEffect(() => {
    let disposed = false;
    const subscription = api.listenWorkspaceUpdates((snap) => {
      if (disposed) return;
      setWorkspace(snap);
      void refreshTokens();
    });
    return () => {
      disposed = true;
      void subscription.then(unlisten => unlisten());
    };
  }, [refreshTokens]);

  useEffect(() => {
    let disposed = false;
    const subscription = api.listenCatalogUpdates((update) => {
      if (disposed) return;
      setWorkspace((current) => {
        if (!current || current.targetRepoPath !== update.targetRepoPath ||
            current.activeDesignSystemId !== update.activeDesignSystemId) return current;
        return {
          ...current,
          componentCatalog: update.componentCatalog,
          detectedShadcn: update.detectedShadcn,
        };
      });
    });
    return () => {
      disposed = true;
      void subscription.then(unlisten => unlisten());
    };
  }, []);

  // Read when the window closes, so changes made meanwhile (by the agent, too) count.
  const latestWorkspace = useRef(workspace);
  latestWorkspace.current = workspace;
  const unsavedTasks = useRef(tasks.unsaved);
  unsavedTasks.current = tasks.unsaved;
  // The repository whose library is being created, `null` for the project without one.
  const creatingLibrary = useRef<string | null>(undefined);
  const [creatingLibraryIn, setCreatingLibraryIn] = useState<string | null>();
  const isCreatingLibrary = creatingLibraryIn === (workspace?.targetRepoPath ?? null);
  useEffect(() => {
    let asking = false;
    const subscription = api.listenCloseRequested(async () => {
      const theme = themeCloseState.current;
      if (asking || theme === "applying") return false;
      const unsaved = latestWorkspace.current ? unsavedDocuments(latestWorkspace.current) : [];
      const drafts = unsavedTasks.current;
      if (!unsaved.length && !drafts.length && !theme) return true;
      asking = true;
      try {
        const confirmed = await api.confirmDiscard(unsaved.map((d) => d.name), "Fechar o Braid?", "Descartar e fechar", theme === "editing", drafts);
        return confirmed && themeCloseState.current === theme;
      } finally {
        asking = false;
      }
    });
    return () => { void subscription.then(unlisten => unlisten()); };
  }, []);

  /** `false` when the person keeps the unsaved changes of a document `matches` picks. */
  const mayDiscard = async (matches: (doc: ParsedFigDocument) => boolean, title: string, okLabel: string) => {
    const current = latestWorkspace.current;
    const unsaved = current ? unsavedDocuments(current).filter(matches) : [];
    return !unsaved.length || api.confirmDiscard(unsaved.map((d) => d.name), title, okLabel);
  };

  const fontRevision = useSyncExternalStore(listenToTypography, typographyRevision, typographyRevision);
  useEffect(() => {
    if (!workspace || !isTauriRuntime()) return;
    let cancelled = false;
    const read = async () => {
      for (const boxes of textBatches(workspace.documents.flatMap((doc) => doc.pages))) {
        if (cancelled) return;
        const result = await api.layoutCanvasText(boxes);
        if (result.families.some((font) => font.bundled)) {
          await document.fonts.load('16px "Braid Inter"').catch(() => {});
        }
        if (!cancelled) registerTypography(boxes, result);
      }
    };
    // Keep browser measurement available if a native font cannot be read.
    void read().catch(() => {});
    return () => { cancelled = true; };
  }, [workspace?.documents]);

  // Every open document, because the agent may read any of them.
  const missingFamilies = useMemo(() =>
    fontsOfPages((workspace?.documents ?? []).flatMap((doc) => doc.pages)).map((font) => font.family).filter(isFontMissing).sort().join("\n"),
  [workspace?.documents, fontRevision]);
  // Before the IR below, which lists them.
  useEffect(() => {
    if (isTauriRuntime()) void api.setMissingFonts(missingFamilies ? missingFamilies.split("\n") : []).catch(() => {});
  }, [missingFamilies]);

  const revealLayer = useCallback((docId: string, nodeId: string) => {
    const doc = workspace?.documents.find((d) => d.id === docId);
    const frame = doc && findRootFrameForNode(doc, nodeId);
    if (!frame) return false;
    setReveal({ id: nodeId });
    setSelectedDocId(docId);
    setSelectedFrameId(frame.id);
    setSelectedNodeId(nodeId);
    pick(docId, nodeId);
    setCanvasPage("canvas");
    setInspectorOpen((open) => ({ ...open, canvas: true }));
    return true;
  }, [workspace?.documents, pick]);

  // Refresh Semantic Design IR whenever selected frame or Code Connect registry changes
  useEffect(() => {
    if (!isTauriRuntime() || !selectedDocId || !selectedFrameId) {
      setIrResult(null);
      return;
    }
    let cancelled = false;
    api
      .getFrameIr(selectedDocId, selectedFrameId)
      .then((ir) => {
        if (!cancelled) setIrResult({ docId: selectedDocId, ir });
      })
      .catch(() => {
        if (!cancelled) setIrResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDocId, selectedFrameId, workspace?.codeConnect, workspace?.documents, missingFamilies]);

  const handleImportClipboard = useCallback(async (payload: string, name?: string) => {
    const { workspace: snap, sourceImages } = await api.importFigmaClipboard(payload, name, clipboardSourcePath);
    setWorkspace(snap);
    const added = snap.documents[snap.documents.length - 1];
    const firstFrame = added?.pages.flatMap((p) => p.children)[0];
    if (added && firstFrame) {
      setSelectedDocId(added.id);
      setSelectedFrameId(firstFrame.id);
      setSelectedNodeId(firstFrame.id);
      pick(added.id, firstFrame.id);
    }
    await refreshTokens();
    const source = clipboardSource(payload);
    if (added && hasMissingImages(added)) {
      notify("Faltam imagens na seleção. Escolha o .fig de origem para recuperá-las.");
    } else if (sourceImages > 0) {
      const count = sourceImages === 1 ? "1 imagem recuperada" : `${sourceImages} imagens recuperadas`;
      notify(`Seleção colada · ${count} ${clipboardSourcePath ? "do .fig de origem" : "dos .fig abertos"}.`);
    } else {
      notify(`Seleção colada${source ? ` do ${source}` : ""} · ${added?.name ?? "Novo documento"}`);
    }
  }, [notify, refreshTokens, clipboardSourcePath]);

  // Global Figma Clipboard Paste listener (Cmd+V anywhere when not focused on an input)
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!isTauriRuntime()) return;
      const selection = figmaSelection(e.clipboardData);
      if (selection) e.preventDefault();
      try {
        const payload = selection ?? (e.isTrusted ? await api.readFigmaSelection() : null);
        if (payload) await handleImportClipboard(payload);
      } catch (err) {
        notify(`Erro ao colar do Figma. ${clipboardError(err)}`);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [notify, handleImportClipboard]);

  const selectedDoc = useMemo(
    () => workspace?.documents.find((d) => d.id === selectedDocId) ?? null,
    [workspace, selectedDocId]
  );
  useEffect(() => setPlayback(null), [selectedDoc?.id, projectPath, showProjects]);
  const needsPrototype = canvasPage === "prototype" || !!playback;
  const prototypeDoc = useMemo(() => {
    if (!needsPrototype || !selectedDoc) return null;
    const sources = [...(workspace?.documents ?? []).filter((item) => item.role === "design_system" && item !== selectedDoc), selectedDoc];
    return { ...selectedDoc, variables: sources.flatMap((item) => item.variables ?? []),
      variableCollections: sources.flatMap((item) => item.variableCollections ?? []) };
  }, [needsPrototype, selectedDoc, workspace?.documents]);

  const missingFonts = useMemo(() => fontsOfPages(selectedDoc?.pages ?? []).filter((font) => isFontMissing(font.family)),
    [selectedDoc?.pages, fontRevision]);
  const missingImages = useMemo(() => selectedDoc ? missingImageCount(selectedDoc) : 0, [selectedDoc]);
  const unlinkedImages = useMemo(() => selectedDoc ? unlinkedImageCount(selectedDoc) : 0, [selectedDoc]);
  const [hiddenNotices, setHiddenNotices] = useState(0);
  const projectFile = workspace && selectedDoc?.filePath ? fileInProject(workspace, selectedDoc.filePath) : null;
  const imageNoticeHidden = useMemo(() => !!projectFile && isImageNoticeHidden(projectPath ?? "", projectFile),
    [projectPath, projectFile, hiddenNotices]);
  // Only what the person sees. A library inside the file may miss many images that no screen uses.
  const imagePage = useMemo(() => selectedDoc?.pages.find((page) => page.children.some((frame) => frame.id === selectedFrameId)),
    [selectedDoc, selectedFrameId]);
  const layersMissingImage = useMemo(() => imagePage && selectedDoc ? layersWithoutImage(imagePage, selectedDoc.images) : [],
    [imagePage, selectedDoc]);
  const reportRecovery = (snap: WorkspaceSnapshot) => {
    setWorkspace(snap);
    const doc = snap.documents.find(d => d.id === selectedDoc?.id);
    if (!doc) return;
    const restored = missingImages - missingImageCount(doc);
    if (restored <= 0) {
      notify("Nenhuma imagem correspondente. Escolha outra cópia local do .fig de origem.");
    } else {
      notify(missingImages === 1 ? "Imagem recuperada." : `${restored} de ${missingImages} imagens recuperadas.`);
    }
  };
  const handleImageSource = async () => {
    if (!selectedDoc || readingSource) return;
    setReadingSource(true);
    try {
      const path = await pickFigFileDialog("Recuperar imagens do .fig de origem");
      if (path) reportRecovery(await api.recoverFigImages(selectedDoc.id, path));
    } catch (err) {
      notify(`Não foi possível ler o .fig de origem. ${String(err)}`);
    } finally {
      setReadingSource(false);
    }
  };
  const handleImageFiles: ImportImages = async (nodeId, files) => {
    if (!selectedDoc || !nodeId) return;
    try {
      const encoded = [];
      for (const file of files) encoded.push(await readImageFile(file));
      const snap = await api.importImageFiles(selectedDoc.id, nodeId, encoded);
      setWorkspace(snap);
      notify("Imagem aplicada à camada.");
    } catch (err) {
      notify(`Falha ao carregar imagem. ${String(err)}`);
    }
  };

  const rootFrame = useMemo(() => {
    if (!selectedDoc || !selectedFrameId) return null;
    return findRootFrameForNode(selectedDoc, selectedFrameId);
  }, [selectedDoc, selectedFrameId]);

  const latestRootFrame = useRef(rootFrame);
  latestRootFrame.current = rootFrame;

  const screenFile = selectedDoc?.role === "design_system" ? null : projectFile;
  const screenId = rootFrame?.id;
  useEffect(() => {
    if (!showProjects && projectPath && screenFile && screenId) {
      rememberScreen({ project: projectPath, file: screenFile, frameId: screenId });
    }
  }, [showProjects, projectPath, screenFile, screenId]);

  // A design turn can create a new page/frame in one MCP transaction.
  // Keep subsequent edits focused on that frame, including undo/redo.
  const previousDocuments = useRef<ParsedFigDocument[]>([]);
  const hasDesigned = canvas.turns.length + presentation.turns.length > 0;
  useEffect(() => {
    if (!workspace) return;
    const before = previousDocuments.current;
    previousDocuments.current = workspace.documents;
    if (!hasDesigned || before === workspace.documents) return;
    const previous = new Map(before.map(doc => [doc.id, new Set(doc.pages.flatMap(p => p.children.map(f => f.id)))]));
    const newFrame = workspace.documents.flatMap(doc =>
      doc.pages.flatMap(p => p.children.filter(f => !previous.get(doc.id)?.has(f.id))
        .map(frame => ({ docId: doc.id, frameId: frame.id })))
    ).at(-1);
    const focus = newFrame ?? (!rootFrame ? pickInitialSelection(workspace.documents) : null);
    if (focus) {
      setSelectedDocId(focus.docId);
      setSelectedFrameId(focus.frameId);
      setSelectedNodeId(focus.frameId);
      // What the agent designs is what the person asked for.
      if (newFrame && drawing) pick(newFrame.docId, newFrame.frameId);
    }
  }, [workspace, hasDesigned, rootFrame]);

  const { node: selectedNode, parent: selectedParent } = useMemo(
    () => resolveSelection(rootFrame, selectedNodeId),
    [rootFrame, selectedNodeId],
  );

  const activeDesignSystem = useMemo(
    () =>
      workspace?.designSystems.find(
        (d) => d.id === workspace.activeDesignSystemId
      ) ??
      workspace?.designSystems[0] ??
      null,
    [workspace]
  );
  function applyInstallation({ workspace: update }: ShadcnAddOutcome) {
    const active = latestWorkspace.current;
    if (!active || active.targetRepoPath !== update.targetRepoPath || active.activeDesignSystemId !== update.activeDesignSystemId ||
      catalogKey !== JSON.stringify([update.targetRepoPath, update.activeDesignSystemId])) return false;
    // Overwrites may change only ownership, even while a different subtab is mounted.
    patchComponents(current => ({ installRevision: current.installRevision + 1 }));
    setWorkspace(current => current && current.targetRepoPath === update.targetRepoPath &&
      current.activeDesignSystemId === update.activeDesignSystemId
      ? { ...current, detectedShadcn: update.detectedShadcn, componentCatalog: update.componentCatalog }
      : current);
    return true;
  }
  const componentsSection = catalogSections(components.section, {
    registries: activeDesignSystem?.spec === "shadcn-registry",
    plugins: !!activeDesignSystem,
  }).view;
  const connectView: CodeConnectViewMode | null = activeTab === "canvas"
    ? canvasPage === "links" ? "figma" : null
    : codePage === "components" && componentsSection === projectSection ? "react" : null;
  useEffect(() => {
    setConnectVisited((visited) => connectView ? catalogKey : visited === catalogKey ? visited : "");
  }, [connectView, catalogKey]);

  const profileSwitch = useProfileSwitch(projectScope);
  const codeEditor = useCodeEditor(workspace?.targetRepoPath ?? null);
  const handleSelectDesignSystem = async (profileId: string): Promise<ProfileSwitch> => {
    if (workspace?.activeDesignSystemId === profileId) {
      profileSwitch.keep();
      return { switched: true, warning: "" };
    }
    const profile = workspace?.designSystems.find((d) => d.id === profileId);
    if (!profile) return { switched: false, warning: "" };
    const { allowed, warning } = await profileSwitch.allow(profile);
    if (!allowed) return { switched: false, warning };
    const snap = await api.setActiveDesignSystem(profileId);
    setWorkspace(snap);
    setDraftCodeConnect(null);
    setSelectedCodeConnectId(null);
    await refreshTokens();
    notify(`Design System ativo: ${profile.name}${warning && `. ${warning}`}`);
    return { switched: true, warning };
  };

  // Creating and deleting a profile also change the active one, without a question.
  const activated = async (snap: WorkspaceSnapshot) => {
    const profile = snap.designSystems.find((d) => d.id === snap.activeDesignSystemId);
    return { name: profile?.name ?? "", warning: profile ? await profileSwitch.lacks(profile) : "" };
  };

  // Actions
  const handleOpenFig = async (role: "screen" | "design_system") => {
    const path = await pickFigFileDialog(
      role === "design_system"
        ? "Abrir arquivo .fig do Design System"
        : "Abrir arquivo .fig de Tela"
    );
    if (!path) return;
    try {
      if (!await mayDiscard((d) => d.filePath === path, "Reabrir arquivo?", "Descartar e reabrir")) return;
      const snap = await api.openFigFile(path, role);
      setWorkspace(snap);
      const added = snap.documents.find((d) => d.filePath === path);
      const firstFrame = added && startFrame(added);
      if (added && firstFrame) {
        setSelectedDocId(added.id);
        setSelectedFrameId(firstFrame.id);
        setSelectedNodeId(firstFrame.id);
      }
      await refreshTokens();
      notify(`Arquivo ${added?.name ?? path} decodificado offline.`);
    } catch (err) {
      notify(`Falha ao abrir .fig: ${String(err)}`);
    }
  };

  const handleRemoveDoc = async (docId: string) => {
    try {
      if (!await mayDiscard((d) => d.id === docId, "Remover documento?", "Descartar e remover")) return;
      const snap = await api.removeFigDocument(docId);
      setWorkspace(snap);
      if (selectedDocId === docId) {
        const next = pickInitialSelection(snap.documents);
        setSelectedDocId(next.docId);
        setSelectedFrameId(next.frameId);
        setSelectedNodeId(next.nodeId);
      }
      await refreshTokens();
    } catch (err) {
      notify(`Erro ao fechar documento: ${String(err)}`);
    }
  };

  const handleCreateNewDocument = async (preset: "desktop" | "mobile" | "slides" = "desktop") => {
    try {
      const count = (workspace?.documents.length ?? 0) + 1;
      const name = preset === "slides" ? presentationName(workspace?.documents ?? []) : `NewScreen_${count}.fig`;
      const snap = await api.createNewDocument(name, "screen", preset);
      setWorkspace(snap);
      const created = snap.documents[snap.documents.length - 1];
      const firstFrame = created?.pages.flatMap((p) => p.children)[0];
      if (created && firstFrame) {
        setSelectedDocId(created.id);
        setSelectedFrameId(firstFrame.id);
        setSelectedNodeId(firstFrame.id);
        pick(created.id, firstFrame.id);
      }
      notify(`Documento "${created?.name}" criado!`);
    } catch (err) {
      notify(`Erro ao criar documento: ${String(err)}`);
    }
  };

  /** Offers the pages and the colors of the design that was just imported. */
  const planDesignStart = async (snap: WorkspaceSnapshot) => {
    try {
      const { tokens } = await api.getDesignTokens(false);
      const profile = snap.designSystems.find((ds) => ds.id === snap.activeDesignSystemId);
      const mappings = suggestTokenMappings(tokens, profile?.tokenConfig?.mappings ?? []);
      const plan = await api.planDesignStart(mappings);
      if (plan) setDesignStart({ path: snap.targetRepoPath, plan, mappings });
    } catch (err) {
      // The project is ready, and this step is optional.
      notify(`Não foi possível ler as telas e as cores do design: ${String(err)}`);
    }
  };

  /** Another folder is open in the same project. */
  const enterFolder = (next: WorkspaceSnapshot, warning: string | null) => {
    if (warning) notify(warning);
    setFolderChanged(true);
    setPickedLayer(null);
    setProjectRevision((revision) => revision + 1);
    setRequestedCodeFile(null);
    setDraftCodeConnect(null);
    setSelectedCodeConnectId(null);
    setAgentPrefillPrompt(null);
    setWorkspace(next);
    void refreshTokens();
  };

  const enterProject = (snap: WorkspaceSnapshot, { created, origin, imported, draft }: ProjectStart) => {
    const path = projectPathOf(snap);
    const init = pickInitialSelection(snap.documents, created ? null : lastScreen(path));
    // What a new folder keeps is nothing: an older project may have been at the same path.
    const saved = !created && path ? savedView(path) : null;
    // These are read again after the person chooses for this project, so the old ones have to go.
    if (created && path) {
      forgetScript(path);
      forgetSharing(path);
      canvas.unsent.delete(path);
      presentation.unsent.delete(path);
      code.unsent.delete(path);
    }
    const screens = snap.documents.filter((doc) => doc.role === "screen").length;
    // Without history, the app of the folder is still unknown: `useLanding` decides once it is read.
    const view = initialView({ saved, origin, screens, targets: 0 });
    shownProject.current = path;
    previousDocuments.current = [];
    setWorkspace(snap);
    setProjectPath(path);
    setProjectRevision((revision) => revision + 1);
    setEntry(path ? { path, origin, created, decided: created || saved !== null } : null);
    setFolderChanged(false);
    setChosen(false);
    setCodePage("browser");
    setCanvasPage("canvas");
    setCanvasSidebarTab("chat");
    setInspectorOpen({ canvas: true, prototype: true });
    setChatCollapsed(false);
    tasks.show({ view: draft ? "conversation" : "list" });
    setSelectedDocId(init.docId);
    setSelectedFrameId(init.frameId);
    setSelectedNodeId(init.nodeId);
    setPickedLayer(null);
    setHoveredNodeId(null);
    setIrResult(null);
    setClipboardSourcePath(null);
    setDraftCodeConnect(null);
    setSelectedCodeConnectId(null);
    setAgentPrefillPrompt(draft ?? null);
    setAgentPrefillOptions(draft ? { attach: false, taskKind: "general" } : null);
    setCanvasPrefill(null);
    setConnectVisited("");
    setTokensChatOpen(false);
    setLastTokenEditedDocId(null);
    setTokensPendingCodeSync(false);
    setToast(null);
    setActiveTab(viewTabs[view]);
    setShowProjects(false);
    setDesignStart(null);
    void refreshTokens();
    if (imported) void planDesignStart(snap);
  };

  const handleDispatchOps = useCallback(
    async (
      label: string,
      ops: EditorOp[],
      coalesceKey?: string
    ): Promise<string | null> => {
      if (!selectedDocId) return null;
      try {
        const res = await api.dispatchEditorOps({
          docId: selectedDocId,
          label,
          source: "user",
          coalesceKey: coalesceKey ?? null,
          ops,
        });
        setWorkspace(res.workspace);
        const primary = res.transaction.outcome.primarySelectedId;
        if (primary && res.transaction.outcome.createdNodeIds.length > 0) {
          setSelectedNodeId(primary);
          pick(selectedDocId, primary);
        }
        return primary ?? null;
      } catch (err) {
        notify(`Erro ao editar layout: ${String(err)}`);
        return null;
      }
    },
    [selectedDocId, notify]
  );

  const pickNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    pick(selectedDocId, nodeId);
  }, [selectedDocId, pick]);

  const handleAddScreen = async (duplicate: boolean) => {
    const screen = selectedDoc && selectedNode && screenOf(selectedDoc, selectedNode.id);
    const parent = screen && screenParent(selectedDoc, screen.id);
    if (!screen || !parent) return;
    const x = nextScreenX(selectedDoc, screen.id);
    const white = { paintType: "SOLID", visible: true, opacity: 1, color: { r: 1, g: 1, b: 1, a: 1 }, imageHash: null, boundVariable: null };
    const id = await handleDispatchOps(duplicate ? "Duplicar tela" : "Criar tela", [duplicate
      ? { op: "duplicate_nodes", nodeIds: [screen.id], offsetX: x - screen.x, offsetY: 0 }
      : { op: "create_node", parentId: parent.id, spec: {
          nodeType: "FRAME", name: `Tela ${parent.children.length + 1}`, x, y: screen.y,
          width: screen.width, height: screen.height, clipsContent: true,
          fills: screen.fills.every((fill) => fill.paintType === "SOLID") ? screen.fills : [white],
        } }]);
    if (id) {
      setSelectedFrameId(id);
      setSelectedNodeId(id);
    }
  };

  const handleUndoDoc = useCallback(async (docId: string) => {
    try {
      const snap = await api.undoDocumentEdit(docId);
      setWorkspace(snap);
      await refreshTokens();
    } catch {
      // nothing to undo
    }
  }, [refreshTokens]);

  const handleRedoDoc = useCallback(async (docId: string) => {
    try {
      const snap = await api.redoDocumentEdit(docId);
      setWorkspace(snap);
      await refreshTokens();
    } catch {
      // nothing to redo
    }
  }, [refreshTokens]);

  const handleUndo = useCallback(async () => {
    if (!selectedDocId) return;
    await handleUndoDoc(selectedDocId);
  }, [selectedDocId, handleUndoDoc]);

  const handleRedo = useCallback(async () => {
    if (!selectedDocId) return;
    await handleRedoDoc(selectedDocId);
  }, [selectedDocId, handleRedoDoc]);

  const handleUpdateFigmaVariable = useCallback(
    async (input: FigmaVariableEditInput) => {
      const res = await api.dispatchEditorOps({
        docId: input.docId,
        label: `Atualizar token ${input.variableName}`,
        source: "user",
        coalesceKey: null,
        ops: [
          {
            op: "update_document_variables",
            createMissing: false,
            updates: [
              {
                collectionName: input.collection,
                variableName: input.variableName,
                valueType: input.valueType,
                modeValues: { [input.mode]: input.value },
              },
            ],
          },
        ],
      });
      setWorkspace(res.workspace);
      setLastTokenEditedDocId(input.docId);
      setTokensPendingCodeSync(true);
      await refreshTokens();
    },
    [refreshTokens],
  );

  const replaceFile = useReplaceFile();
  const askToReplace = replaceFile.ask;
  /** Answers `true` when the file is on disk now, and why it is not: `""` when the person gave up. */
  const handleSaveFig = useCallback(async (docId = selectedDocId): Promise<true | string> => {
    // An agent can open another document while the person answers.
    const currDoc = workspace?.documents.find((d) => d.id === docId);
    if (!currDoc) return "";
    const choosePath = () => {
      const filename = currDoc.name.split(/[/\\]/).pop() || "Telas.fig";
      const folder = workspace?.task ? workspace.targetRepoPath : projectPath;
      return pickSaveFigDialog(folder ? `${folder}/${filename}` : filename);
    };
    try {
      let targetPath = currDoc.filePath || (await choosePath());
      if (!targetPath) return "";
      // Generate a real 400x240 rendered thumbnail.png to embed inside the .fig archive!
      let thumbB64: string | null = null;
      const thumbFrame = currDoc.pages.flatMap((p) => p.children)[0];
      if (thumbFrame) {
        try {
          const rendered = await renderNodeToDataUrl(
            thumbFrame,
            currDoc.images,
            1,
            "image/png",
            { width: 400, height: 240 }
          );
          thumbB64 = rendered.base64;
        } catch {
          thumbB64 = null;
        }
      }
      let replaceChanged = false;
      for (;;) {
        const { result, workspace: saved, warning } =
          await api.saveFigFile(currDoc.id, targetPath, thumbB64, replaceChanged);
        setWorkspace(saved);
        if (result) {
          notify(
            `Salvo em ${result.path} (${(result.bytesWritten / 1024).toFixed(1)} KB${
              result.roundtripPreserved ? " · Round-Trip Kiwi + thumbnail.png" : " · thumbnail.png"
            })${warning ? ` · ${warning}` : ""}`
          );
          return true;
        }
        const answer = await askToReplace(pathName(targetPath));
        if (answer === "cancel") return "";
        if (answer === "saveAs") targetPath = await choosePath();
        if (!targetPath) return "";
        replaceChanged = answer === "replace";
      }
    } catch (err) {
      notify(`Erro ao salvar .fig: ${String(err)}`);
      return plainError(err);
    }
  }, [projectPath, selectedDocId, workspace?.documents, workspace?.task, workspace?.targetRepoPath, notify, askToReplace]);

  const handleExportAsset = useCallback(
    async (node: FigNode, format: "png" | "svg" | "pdf", scale = 2) => {
      const currDoc = workspace?.documents.find((d) => d.id === selectedDocId);
      try {
        const dest = await pickExportAssetDialog(node.name, format);
        if (!dest) return;
        let payload = "";
        let pixelWidth = Math.max(Math.round(node.width * scale), 1);
        let pixelHeight = Math.max(Math.round(node.height * scale), 1);

        if (format === "svg") {
          payload = exportNodeToSvg(node, await embedImages(node, currDoc?.images));
        } else if (format === "png") {
          const r = await renderNodeToDataUrl(node, currDoc?.images, scale, "image/png");
          payload = r.base64;
          pixelWidth = r.pixelWidth;
          pixelHeight = r.pixelHeight;
        } else {
          const r = await renderNodeToDataUrl(node, currDoc?.images, scale, "image/jpeg");
          payload = r.base64;
          pixelWidth = r.pixelWidth;
          pixelHeight = r.pixelHeight;
        }

        const res = await api.exportAssetFile({
          path: dest,
          format,
          payload,
          widthPt: Math.max(node.width, 16),
          heightPt: Math.max(node.height, 16),
          pixelWidth,
          pixelHeight,
        });
        notify(
          `Exportado ${res.format.toUpperCase()} em ${res.path} (${(res.bytesWritten / 1024).toFixed(1)} KB)`
        );
      } catch (err) {
        notify(`Erro ao exportar ${format.toUpperCase()}: ${String(err)}`);
      }
    },
    [selectedDocId, workspace?.documents, notify]
  );

  const handleSwitchVariant = useCallback(
    async (nodeId: string, variantProps: Record<string, string>) => {
      if (!selectedDocId) return;
      try {
        const snap = await api.switchVariant(selectedDocId, nodeId, variantProps);
        setWorkspace(snap);
        notify("Variante trocada (overrides preservados).");
      } catch (err) {
        notify(`Erro ao trocar variante: ${String(err)}`);
      }
    },
    [selectedDocId, notify]
  );

  const handleApplyVariableMode = useCallback(
    async (nodeId: string, modeId: string) => {
      if (!selectedDocId) return;
      try {
        const snap = await api.applyVariableMode(selectedDocId, nodeId, modeId);
        setWorkspace(snap);
        await refreshTokens();
        notify(`Variable Mode alterado para "${modeId}".`);
      } catch (err) {
        notify(`Erro ao aplicar Variable Mode: ${String(err)}`);
      }
    },
    [selectedDocId, refreshTokens, notify]
  );

  const handleApplyCollectionMode = useCallback(
    async (nodeId: string, collectionId: string, modeId: string) => {
      if (!selectedDocId) return;
      try {
        const snap = await api.applyCollectionMode(
          selectedDocId,
          nodeId,
          collectionId,
          modeId
        );
        setWorkspace(snap);
        await refreshTokens();
        notify("Modo da coleção atualizado.");
      } catch (err) {
        notify(`Erro ao aplicar modo da coleção: ${String(err)}`);
      }
    },
    [selectedDocId, refreshTokens, notify]
  );

  const handleSetInstanceProperty = useCallback(
    async (nodeId: string, propName: string, value: unknown) => {
      if (!selectedDocId) return;
      try {
        const snap = await api.setInstanceProperty(
          selectedDocId,
          nodeId,
          propName,
          value
        );
        setWorkspace(snap);
        notify(`Propriedade "${propName}" atualizada.`);
      } catch (err) {
        notify(`Erro ao atualizar propriedade "${propName}": ${String(err)}`);
      }
    },
    [selectedDocId, notify]
  );

  const handleAttachShadcnLibrary = useCallback(async () => {
    const repo = latestWorkspace.current?.targetRepoPath ?? null;
    if (creatingLibrary.current === repo) return;
    creatingLibrary.current = repo;
    setCreatingLibraryIn(repo);
    // Another project can be opened meanwhile. The answer is not about it.
    const hasLeft = () => (latestWorkspace.current?.targetRepoPath ?? null) !== repo;
    try {
      const { workspace: snap, theme, skipped } = await api.attachShadcnLibrary();
      if (hasLeft()) return;
      // The frames of the library are not a screen that the agent just designed.
      previousDocuments.current = snap.documents;
      setWorkspace(snap);
      const library = snap.documents.find((doc) => doc.role === "design_system");
      if (library && !latestRootFrame.current) {
        const frameId = startFrame(library)?.id ?? null;
        setSelectedDocId(library.id);
        setSelectedFrameId(frameId);
        setSelectedNodeId(frameId);
      }
      notify(libraryNotice(repo !== null, { theme, skipped }));
      void refreshTokens();
    } catch (err) {
      if (!hasLeft()) notify(plainError(err));
    } finally {
      if (creatingLibrary.current === repo) {
        creatingLibrary.current = undefined;
        setCreatingLibraryIn(undefined);
      }
    }
  }, [refreshTokens, notify]);

  const handleInstantiateComponentAt = useCallback(
    async (
      symbolDocId: string,
      symbolNodeId: string,
      parentId: string,
      x: number,
      y: number
    ) => {
      if (!selectedDocId) return;
      try {
        const snap = await api.instantiateComponent(
          selectedDocId,
          parentId,
          symbolDocId,
          symbolNodeId,
          x,
          y
        );
        setWorkspace(snap);
        notify("Instância do componente criada no Canvas!");
      } catch (err) {
        notify(`Erro ao instanciar componente: ${String(err)}`);
      }
    },
    [selectedDocId, notify]
  );

  const handleInstantiateComponent = useCallback(
    async (symbolDocId: string, symbolNodeId: string) => {
      if (!selectedFrameId) return;
      await handleInstantiateComponentAt(
        symbolDocId,
        symbolNodeId,
        selectedFrameId,
        48,
        48
      );
    },
    [selectedFrameId, handleInstantiateComponentAt]
  );

  const handleCopyAsFigma = useCallback(
    async (selection: string | { docId: string; nodeIds: string[] }) => {
      const { docId, nodeIds } = typeof selection === "string"
        ? { docId: selectedDocId, nodeIds: [selection] }
        : selection;
      const doc = workspace?.documents.find(d => d.id === docId);
      if (!doc || !nodeIds.length) return;
      try {
        const pending = api.exportFigmaClipboard(doc.id, nodeIds);
        if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
          // Start writing within the click gesture. WebKit can drop user
          // activation while waiting for the native export to finish.
          const asBlob = (type: string) => pending.then(({ html }) => new Blob([html], { type }));
          const item = new ClipboardItem({
            "text/html": asBlob("text/html"),
            "text/plain": asBlob("text/plain"),
          });
          await navigator.clipboard.write([item]);
        } else {
          await navigator.clipboard.writeText((await pending).html);
        }
        const exp = await pending;
        const ids = new Set(nodeIds);
        const roots = typeof selection === "string"
          ? doc.pages.map(page => findNodeWithParent(page, selection)?.node).filter((n): n is FigNode => !!n)
          : doc.pages.flatMap(page => page.children.filter(child => ids.has(child.id)));
        if (hasMissingImages({ pages: roots, images: doc.images })) {
          notify("Faltam imagens na seleção copiada. Use o .fig de origem e copie novamente.");
          return;
        }
        notify(
          `${exp.nodeCount === 1 ? "1 camada copiada" : `${exp.nodeCount} camadas copiadas`} para colar no Figma ou no Braid.`
        );
      } catch (err) {
        notify(`Erro ao copiar como Figma: ${String(err)}`);
      }
    },
    [selectedDocId, workspace?.documents, notify]
  );

  const handleSelectRepo = async () => {
    if (workspace?.task) { notify(IN_TASK); return; }
    if (agentBusy) { notify("Aguarde o agente antes de trocar de projeto."); return; }
    try {
      const dir = await pickDirectoryDialog("Selecionar repositório React / Design System");
      if (!dir || !await leaveQueue()) return;
      const snap = await api.setTargetRepository(dir);
      setProjectRevision((revision) => revision + 1);
      void refreshTokens();
      setDraftCodeConnect(null);
      setSelectedCodeConnectId(null);
      setRequestedCodeFile(null);
      setWorkspace(snap);
      if (tasks.panel.view === "form") tasks.show({ view: "list" });
      // Another folder is discovered by itself. Choosing the same one means looking again.
      if (snap.targetRepoPath === workspace?.targetRepoPath) void devServer.refresh();
      const count = snap.componentCatalog.localComponents.filter((comp) => comp.id.startsWith("repo-")).length;
      notify(`Repositório conectado · ${count} ${count === 1 ? "componente encontrado" : "componentes encontrados"} no código.`);
    } catch (err) {
      notify(`Erro ao escanear repositório: ${String(err)}`);
    }
  };

  const handleSaveAcpConfig = async (cfg: AcpHarnessConfig) => {
    if (agentBusy) throw new Error("Aguarde o agente antes de reconfigurar a sessão.");
    const { config: updated, detectedAgents, reconnect, resetPreview } = await api.updateAcpConfig(cfg);
    if (resetPreview) setProjectRevision((revision) => revision + 1);
    setWorkspace((prev) => (prev ? { ...prev, acpConfig: updated, detectedAgents } : prev));
    notify(reconnect && !resetPreview
      ? "Permissões atualizadas. O agente usará uma nova sessão no próximo pedido."
      : "Configuração ACP atualizada.");
  };

  const openMappings = () => {
    showView("designer", { canvasPage: "links" });
  };

  const openProjectComponents = () => {
    patchComponents(() => ({ section: projectSection }));
    showView("developer", { codePage: "components" });
  };

  const openPlugins = (toRepository: boolean) => {
    patchComponents(() => ({ section: pluginsSection, pluginsPage: "Instalados", toRepository }));
    showView("developer", { codePage: "components" });
  };

  const handleCreateMappingForNode = (node: FigNode) => {
    // A link for the set covers every variant, so the key of this one stays out.
    const set = node.instanceRef?.setName;
    const name = set ?? node.instanceRef?.componentName ?? node.name;
    patchComponents(() => ({ unsavedLink: null }));
    setSelectedCodeConnectId(null);
    setDraftCodeConnect({
      id: "",
      figmaComponentKey: set ? "" : node.componentKey ?? node.instanceRef?.componentKey ?? "",
      figmaNamePattern: name,
      componentName: "",
      importPath: "",
      exportType: "named",
      storybookId: "",
      propMappings: [],
      slots: [],
      notes: "",
      source: "manual",
    });
    openMappings();
  };

  const prepareCodePrompt = (
    text: string,
    options?: {
      page?: CodePage;
      attach?: boolean;
      taskKind?: AgentTaskKind;
      append?: boolean;
    },
  ) => {
    if (refusesRequest()) return;
    setAgentPrefillPrompt(text);
    setAgentPrefillOptions({
      attach: options?.attach,
      taskKind: options?.taskKind ?? "general",
      append: options?.append,
    });
    showView("developer", { codePage: options?.page ?? "browser" });
  };

  const requestImplementation = (text: string, attach?: boolean) => {
    prepareCodePrompt(text, { attach });
  };

  const handleInspectSite = (element?: InspectedElement | null) => {
    if (!codeBrowserShared) return showView("developer", { codePage: "browser" });
    const live = code.session.connected ? code.session.mcpLive : braidMcp;
    const measure = Boolean(live && codeScreenTicked && selectionSize(selectedNode));
    prepareCodePrompt(buildInspectPrompt({ measure, element }));
  };

  const handleOpenBrowserOrInspect = () => {
    showView("developer", { codePage: "browser" });
    if (codeBrowserShared) {
      setInspectRequestNonce((n) => n + 1);
    }
  };

  const handleReportVisualIssue = async (issue: VisualIssue) => {
    const review: Record<VisualIssue, string> = {
      layout: "Revise alinhamento, dimensões e espaçamentos do layout",
      typography: "Revise a família, o peso, o tamanho e as quebras de linha dos textos",
      color: "Confira as cores, opacidades e vínculos com os tokens do tema",
    };
    if (refusesRequest()) return;
    try {
      await api.reportVisualIssue(issue);
      notify("Revisão registrada nas skills. Confira o pedido antes de enviar.");
      prepareCodePrompt(
        `${review[issue]} em “${selectedNode?.name}” conforme o Figma. Corrija a implementação e confira no navegador. `,
        { attach: true },
      );
    } catch (error) {
      notify(String(error));
    }
  };

  const handleSaveTokenConfig = async (input: UpdateDsTokenConfigInput) => {
    const snap = await api.updateDsTokenConfig(input);
    setWorkspace(snap);
    await refreshTokens();
  };

  const handleSyncFigmaTokensToDs = async () => {
    const snap = await api.syncFigmaTokensToDs();
    setWorkspace(snap);
    await refreshTokens();
    notify("Tokens do Figma salvos como referência no Design System ativo.");
  };

  const handleOpenComponentCode = async (comp: ScannedComponent) => {
    const fallbackPath = comp.filePath || comp.importPath || `${comp.name}.tsx`;
    if (!workspace?.targetRepoPath) {
      setRequestedCodeFile({
        path: fallbackPath,
        sourceKind: "profile",
        content: comp.sourcePreview,
        nonce: Date.now(),
      });
      showView("developer", { codePage: "files" });
      return;
    }
    // Another project, or a task, may be open by the time the source is found.
    const scope = shownScope.current;
    try {
      const resolved = await api.resolveComponentSource(
        comp.name,
        comp.filePath,
        comp.importPath,
      );
      if (shownScope.current !== scope) return;
      setRequestedCodeFile({
        path: resolved.displayPath,
        sourceKind: resolved.sourceKind,
        content:
          resolved.sourceKind === "profile"
            ? comp.sourcePreview
            : resolved.content,
        nonce: Date.now(),
      });
      showView("developer", { codePage: "files" });
    } catch (err) {
      if (shownScope.current !== scope) return;
      notify(`Não foi possível abrir o código de <${comp.name} />: ${String(err)}`);
    }
  };

  const handleAskDevinToCreateComponent = (
    figmaName: string,
    componentKey: string | null
  ) => {
    if (refusesRequest()) return;
    const match = findFigmaNodeForPreview(workspace?.documents ?? [], componentKey, figmaName);
    const source = match && workspace?.documents.find(d => d.name === match.docName && findRootFrameForNode(d, match.node.id));
    if (match && source) {
      setSelectedDocId(source.id);
      setSelectedFrameId(findRootFrameForNode(source, match.node.id)!.id);
      setSelectedNodeId(match.node.id);
    }
    const suggestedComp =
      figmaName.split("/")[0].replace(/[^A-Za-z0-9]/g, "") || "NewComponent";
    const ds = activeDesignSystem;
    const stackDesc = ds
      ? `${ds.name} (${ds.spec}, ${ds.packageScope}, ${ds.primitives}, ${ds.styling})`
      : "o Design System ativo";
    requestImplementation(
      `Confira no projeto se existe um componente para "${figmaName}"${componentKey ? ` (key: ${componentKey})` : ""} em ${stackDesc}. Use o export real se já existir. Caso contrário, crie <${suggestedComp} /> em React e TypeScript com os tokens do projeto. Sugira o vínculo no Code Connect com o caminho de importação e as propriedades verificadas.`,
      // Without the layer of the component, there is no frame to send.
      Boolean(source),
    );
  };

  const changes = useDesignChanges(selectedDocId, selectedNode, workspace?.targetRepoPath, notify, (focused) => {
    if (focused) {
      prepareCodePrompt(`Atualize “${selectedNode?.name}” apenas com as alterações desde o baseline. Confira a referência atual.`, { attach: true, taskKind: "design_diff" });
    } else {
      requestImplementation(`Implemente “${selectedNode?.name ?? "a seleção"}” com o Design System ativo. Valide as medidas e os tokens.`, true);
    }
  });
  const handleGenerateFromInspector = changes.implement;

  if (!isTauriRuntime()) {
    return (
      <main className="braid-canvas-grid flex h-full items-center justify-center p-6">
        <div className="absolute top-5 right-5"><ThemeSwitch /></div>
        <section className="max-w-md rounded-2xl border border-line bg-panel p-8 shadow-popover">
          <BraidBrand />
          <h1 className="mt-8 text-xl font-semibold tracking-tight">Abra o aplicativo desktop</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            O editor de arquivos .fig e a conexão com o agente usam o ambiente nativo do Tauri.
            Para iniciar o Braid, execute este comando na pasta do projeto.
          </p>
          <pre className="mt-5 rounded-lg bg-surface px-4 py-3 text-sm text-body"><code>pnpm tauri:dev</code></pre>
        </section>
      </main>
    );
  }

  if (!workspace) {
    return (
      <main className="flex h-screen flex-col items-center justify-center gap-4 bg-workspace text-sm text-body">
        <BraidBrand />
        {startupError ? (
          <>
            <p className="max-w-lg break-words text-center text-danger" role="alert">
              Não foi possível iniciar o Braid. {startupError}
            </p>
            <button onClick={loadWorkspace} className="rounded-lg bg-action px-4 py-2 text-white hover:bg-action-hover">
              Tentar novamente
            </button>
          </>
        ) : <p role="status">Iniciando o Braid…</p>}
      </main>
    );
  }

  const inProject = Boolean(projectPath) && !showProjects;
  const canEdit = inProject && inCanvasEditor && Boolean(selectedDocId) && !agentBusy;
  // The command palette handles shortcuts in capture, before the player gets the key.
  const editCommand = (action: () => Promise<void>) => canEdit && (() => {
    if (!document.activeElement?.closest("dialog[popover]")) void action();
  });
  const play = (startId: string | null) => {
    if (startId && selectedDoc) setPlayback({
      session: (playback?.session ?? 0) + 1, docId: selectedDoc.id, startId, selectedId: selectedNodeId, pinned: false,
    });
  };
  const pickInPrototype = (nodeId: string) => {
    // The layer can be in another screen.
    setSelectedFrameId(prototypeDoc && findRootFrameForNode(prototypeDoc, nodeId)?.id || selectedFrameId);
    pickNode(nodeId);
  };
  const hasTheme = inProject && activeDesignSystem?.spec === "shadcn-registry";
  const canvasView = (page: CanvasPage) => {
    if (page === "tokens") setTokenFilter("");
    showView("designer", { canvasPage: page });
  };
  const codeView = (page: CodePage) => {
    setTokenFilter("");
    showView("developer", { codePage: page });
  };
  const commands: CommandHandlers = {
    canvas: inProject && (() => canvasView("canvas")),
    prototype: inProject && (() => canvasView("prototype")),
    tokens: inProject && (() => canvasView("tokens")),
    files: inProject && (() => codeView("files")),
    browser: inProject && (() => codeView("browser")),
    components: inProject && (() => codeView("components")),
    links: inProject && (() => canvasView("links")),
    inspect: inProject && codeBrowserShared && handleOpenBrowserOrInspect,
    projects: inProject && !agentBusy && (() => setShowProjects(true)),
    resume: showProjects && Boolean(projectPath) && (() => setShowProjects(false)),
    settings: !agentBusy && openSettings,
    systems: !agentBusy && (() => setDesignSystemsOpen(true)),
    theme: hasTheme && !agentBusy && (() => setThemeScope(projectScope)),
    play: inProject && !!selectedDoc && !!selectedNode && (() => play(screenOf(selectedDoc, selectedNode.id)?.id ?? startingScreen(selectedDoc, null))),
    open: inProject && !agentBusy && (() => void handleOpenFig("screen")),
    library: inProject && !agentBusy && (() => void handleOpenFig("design_system")),
    paste: inProject && !agentBusy && (() => setClipboardOpen(true)),
    save: editCommand(async () => { await handleSaveFig(); }),
    undo: editCommand(handleUndo),
    redo: editCommand(handleRedo),
  };

  // Both places that ask for it are in Designer, and the request goes to Tarefas.
  const colorReview = colorReviewRequest(code.session.connected ? code.session.mcpAttached : braidMcp);
  const chat = {
    workspace, docId: selectedDocId, frame: rootFrame, selection: selectedNode, frameIr, notify,
    onSelectRepo: handleSelectRepo,
    onSelect: (docId: string, frameId: string) => {
      setSelectedDocId(docId);
      setSelectedFrameId(frameId);
      setSelectedNodeId(frameId);
    },
    onOpenSettings: openSettings,
    onMappings: openMappings,
    tasks, undoWait,
  };

  const freeCanvas = !workspace.task && activeTab === "canvas" || showTokensChat;
  function attachContext(source: ContextSource) {
    showConversation();
    setCanvasSidebarTab("chat");
    setAttachment(source);
  }
  const showDocument = (doc: ParsedFigDocument) => {
    const selection = pickInitialSelection([doc], null);
    setSelectedDocId(doc.id);
    setSelectedFrameId(selection.frameId);
    setSelectedNodeId(selection.nodeId);
    setPickedLayer(null);
    setPickedAgent(mode);
    showConversation();
    canvasView("canvas");
  };
  const openRepositoryFig = async (path: string, attach = false) => {
    const root = workspace.targetRepoPath;
    if (!root) return;
    const find = (snap: WorkspaceSnapshot) => snap.documents.find(doc => doc.filePath && fileIn(root, doc.filePath) === path);
    const scope = shownScope.current;
    try {
      let doc = find(workspace);
      if (!doc) {
        const snap = await api.openFigFile(path, /\.ds\.fig$/i.test(path) ? "design_system" : "screen", root);
        if (shownScope.current !== scope) return;
        setWorkspace(snap);
        doc = find(snap);
        void refreshTokens();
      }
      if (attach) attachContext({ kind: "file", path });
      else if (doc) showDocument(doc);
    } catch (error) {
      if (shownScope.current === scope) notify(String(error));
    }
  };
  const attachFile = (path: string) => /\.fig$/i.test(path)
    ? void openRepositoryFig(path, true) : attachContext({ kind: "file", path });
  const panels = (shown: boolean, collapse?: ReactNode) => (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {agents.map(agent => {
        const visible = shown && agent === activeAgent;
        const coding = agent === code;
        const blocked = agentsBlocked || (coding ? codeBlocked : "");
        const busyElsewhere = agentBusy && !agent.busy;
        return (
          <div key={projectScope + agent.mode} className={agent === activeAgent ? column : "hidden"}>
            {visible && <RequestRecovery workspace={workspace} agent={agent} blocked={blocked || (interrupted && interrupted !== agent && verification) || (busyElsewhere ? "Aguarde o outro agente." : "")} />}
            <AgentPanel
              {...chat}
              agent={agent}
              visible={visible}
              onOpenSettings={workspace.task ? () => setAccessMode(agent.mode) : openSettings}
              timeline={workspace.task ? taskTurns : undefined}
              headerStart={agent === activeAgent ? collapse : null}
              agentPicker={!inTokens && (
                <select aria-label="Agente do pedido" value={agent.mode} onChange={event => setPickedAgent(event.target.value as AgentMode)}>
                  <option value="design">Design</option>
                  <option value="presentation">Apresentação</option>
                  <option value="code">Código</option>
                </select>
              )}
              busyElsewhere={busyElsewhere}
              blocked={verification || blocked}
              pickedLayer={agent === canvas ? pickedLayer : null}
              onImplement={coding ? undefined : handleGenerateFromInspector}
              tokensContext={!coding && inTokens}
              colorReview={coding ? undefined : colorReview}
              prefill={coding ? agentPrefillPrompt : agent === canvas ? canvasPrefill?.text : null}
              prefillOptions={coding ? agentPrefillOptions : canvasPrefill?.options}
              onClearPrefill={() => {
                if (coding) {
                  setAgentPrefillPrompt(null);
                  setAgentPrefillOptions(null);
                } else setCanvasPrefill(null);
              }}
              onCodeTask={coding ? undefined : (text, options) => {
                if (refusesRequest()) return;
                if (options.attach) setSelectedNodeId(selectedFrameId);
                prepareCodePrompt(text, options);
              }}
              onOpenTokens={inTokens ? undefined : () => openTokens()}
              onClosePanel={inTokens ? () => setTokensChatOpen(false) : undefined}
              usesShadcn={devServer.selectedTarget?.usesShadcn ?? !!workspace.detectedShadcn}
              braidMcp={coding ? braidMcp : true}
              defaultsRevision={defaultsRevision}
              onScreenAttached={coding ? reportCodeScreen : undefined}
              onCreateTask={coding && hasTasks && !workspace.task ? () => {
                codeView("files");
                tasks.show({ view: "form", id: null, carry: true });
              } : undefined}
              onBrowse={!coding || (activeTab === "code" && codePage === "browser") ? undefined : handleOpenBrowserOrInspect}
              browserOpen={coding && codeBrowserShared}
              onPlugins={coding ? openPlugins : undefined}
            />
          </div>
        );
      })}
      {hasTasks && !inTokens && (
        <ProjectTree workspace={workspace} open={treeOpen} onOpen={setTreeOpen}
          selected={activeTab === "code" ? requestedCodeFile?.path : selectedDocId}
          revision={lastCodeTurn} onAttach={attachFile}
          onAccess={setAccessMode}
          onCreate={slides => {
            setPickedAgent(slides ? "presentation" : "design");
            canvasView("canvas");
            void handleCreateNewDocument(slides ? "slides" : "desktop");
          }}
          onDocument={showDocument}
          onFile={path => {
            if (/\.fig$/i.test(path)) return void openRepositoryFig(path);
            setPickedAgent(mode);
            setRequestedCodeFile({ path, sourceKind: "repository", nonce: Date.now() });
            showConversation();
            codeView("files");
          }} />
      )}
    </div>
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-workspace text-ink">
      <CommandPalette open={paletteOpen} setOpen={setPaletteOpen} handlers={commands} />
      {accessMode && <AgentAccess key={accessMode} agent={agents.find(agent => agent.mode === accessMode)!}
        close={() => setAccessMode(null)} settings={openSettings} />}
      {tasks.starting && workspace && (
        <StartTaskDialog key={tasks.starting.task.id} {...tasks.starting} workspace={workspace}
          onSave={handleSaveFig} onStart={tasks.start} onClose={tasks.cancelStart} />
      )}
      {tasks.ending && (
        <ConcludeDialog {...tasks.ending} onReview={tasks.review} onRecreate={tasks.recreate} onEnd={tasks.end} onClose={tasks.cancelEnd}
          unsent={agents.some(({ unsent }) => !!unsent.get(tasks.ending?.task.copy ?? "")?.text.trim())} />
      )}
      {showProjects ? (
        <ProjectHome
          workspace={workspace}
          currentPath={projectPath}
          onResume={() => setShowProjects(false)}
          onStarted={enterProject}
          onSettings={openSettings}
          onManageProfiles={() => setDesignSystemsOpen(true)}
        />
      ) : (
        <TopBar
          onCommands={() => setPaletteOpen(true)}
          onProjects={() => setShowProjects(true)}
          activeTab={activeTab}
          onSelectTab={openArea}
          onTasks={() => {
            if (!showCodeChat) codeView("files");
            setChatCollapsed(false);
            tasks.show({ view: "list" });
          }}
          designSystems={workspace?.designSystems ?? []}
          activeDesignSystem={activeDesignSystem}
          onSelectDesignSystem={(id) => {
            void handleSelectDesignSystem(id).catch((err) => notify(`Erro ao trocar Design System: ${String(err)}`));
          }}
          onOpenDesignSystemsManager={() => setDesignSystemsOpen(true)}
          targetRepoPath={workspace?.targetRepoPath ?? null}
          task={workspace.task}
          canvas={presentation.busy || presentation.permissions.length ? presentation : canvas}
          code={code}
          runProject={<RunProject controller={runner} devServer={devServer} notify={notify} />}
          developerNav={(
            <DeveloperNav page={activeTab === "code" ? codePage : null} onPage={codeView} hasTheme={hasTheme} onTheme={commands.theme || null} />
          )}
          onOpenScreenFig={() => handleOpenFig("screen")}
          onOpenDsFig={() => handleOpenFig("design_system")}
          onOpenClipboardModal={() => setClipboardOpen(true)}
          onSelectRepo={handleSelectRepo}
          onOpenSettings={openSettings}
        />
      )}

      {/* Centralized Polite Live Region for notifications */}
      <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 max-w-lg break-words">
        {toast && (
          <div className="rounded-xl border border-accent/50 bg-panel px-4 py-2.5 text-xs font-medium text-ink shadow-popover">
            {toast}
          </div>
        )}
        {codeEditor.failure}
      </div>

      {clipboardSourcePath && (
        <div className="flex items-center justify-center gap-2 border-b border-line bg-selected px-4 py-1.5 text-xs text-body">
          <span className="truncate" title={clipboardSourcePath}>
            Imagens das colagens · Somente {clipboardSourcePath.split(/[/\\]/).pop()}
          </span>
          <button type="button" className="shrink-0 font-medium text-accent hover:underline"
            onClick={() => setClipboardOpen(true)}>Trocar origem</button>
          <button type="button" className="shrink-0 text-muted hover:underline"
            onClick={() => setClipboardSourcePath(null)}>Voltar ao automático</button>
        </div>
      )}
      {activeTab === "canvas" && (selectedDoc?.filePath ? (
        !imageNoticeHidden && !!layersMissingImage.length && (
          <FileImagesNotice key={imagePage?.id} layers={layersMissingImage} reading={readingSource} onSource={handleImageSource}
            onReveal={(id) => revealLayer(selectedDoc.id, id)}
            onHide={() => {
              hideImageNotice(projectPath ?? "", projectFile!);
              setHiddenNotices((count) => count + 1);
            }} />
        )
      ) : missingImages + unlinkedImages > 0 && (
        <PastedImagesNotice count={missingImages + unlinkedImages} reading={readingSource} onSource={handleImageSource} />
      ))}
      {activeTab === "canvas" && !!selectedDoc?.closedInstances && (
        <p role="status" className="border-b border-warning/25 bg-warning/10 px-4 py-1.5 text-center text-xs text-body">
          {selectedDoc.closedInstances === 1 ? "Um componente aparece" : `${selectedDoc.closedInstances.toLocaleString("pt-BR")} componentes aparecem`} em branco, porque o arquivo tem mais camadas do que o editor consegue abrir. O arquivo salvo não perde nada.
        </p>
      )}
      {projectPath && <main key={projectPath} className="flex flex-1 flex-col overflow-hidden">
        {activeTab === "canvas" && (
          <CanvasToolbar
            slides={inCanvasEditor && selectedDoc && isPresentation(selectedDoc, workspace.targetRepoPath)
              ? <Slides doc={selectedDoc} frameId={selectedFrameId} /> : null}
            page={canvasPage}
            onPage={canvasView}
            profile={activeDesignSystem}
            tokenCount={tokensBundle?.tokens.length ?? activeDesignSystem?.referenceTokens.length ?? 0}
            onOpenDesignSystems={() => setDesignSystemsOpen(true)}
            inspectorOpen={showInspector}
            onToggleInspector={() => {
              if (editorPage) setInspectorOpen((open) => ({ ...open, [editorPage]: !open[editorPage] }));
            }}
            frameIr={frameIr}
            missingFonts={missingFonts}
            onRevealLayer={(id) => selectedDocId && revealLayer(selectedDocId, id)}
            checks={selectedDocId ? { docId: selectedDocId, onEdit: handleDispatchOps } : null}
            onInspectNode={(id) => selectedDocId && revealLayer(selectedDocId, id)}
          />
        )}
        <div className={taskCanvas
          ? `grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] overflow-hidden [&>section]:row-span-2 ${showInspector ? "grid-rows-[44%_56%]" : "grid-rows-[100%_0]"}`
          : "flex min-h-0 flex-1 overflow-hidden"}>
          <LayerTree
            visible={inCanvasEditor || showTokensChat}
            chatOnly={inTokens}
            tab={canvasSidebarTab}
            onTabChange={setCanvasSidebarTab}
            needsPermission={!!canvas.permissions.length}
            layersOnly={taskCanvas}
            chat={freeCanvas && <div className="contents" ref={placeChat} />}
            documents={workspace.documents}
            historyByDoc={workspace.history ?? {}}
            codeConnect={workspace.codeConnect}
            activeDesignSystem={activeDesignSystem}
            componentCatalog={workspace.componentCatalog}
            componentSets={workspace.componentSets ?? []}
            selectedDocId={selectedDocId}
            selectedFrameId={selectedFrameId}
            selectedNodeId={selectedNodeId}
            hoveredNodeId={hoveredNodeId}
            onSelectNode={(docId, nodeId, rootId, opening) => {
              setSelectedDocId(docId);
              setSelectedNodeId(nodeId);
              setHoveredNodeId(null);
              if (rootId) setSelectedFrameId(rootId);
              if (opening) setPickedLayer(null);
              else pick(docId, nodeId);
            }}
            onHoverNode={setHoveredNodeId}
            onRemoveDocument={handleRemoveDoc}
            onCopyPage={handleCopyAsFigma}
            onCreateNewDocument={(preset) => void handleCreateNewDocument(preset)}
            onInstantiateComponent={(sdoc, snode) =>
              void handleInstantiateComponent(sdoc, snode)
            }
            onAttachShadcnLibrary={() => void handleAttachShadcnLibrary()}
            creatingLibrary={isCreatingLibrary}
            onDispatchOps={handleDispatchOps}
          />
          <CodeSidebar visible={showCodeChat} collapsed={codeChatCollapsed} onCollapsed={setChatCollapsed} content={inChat ? "conversa" : inConflicts ? "conflitos" : "tarefas"}>
            {(collapseButton) => (
              <>
                {inChat || inConflicts ? null : tasks.panel.view === "form" ? (
                  <TaskForm key={tasks.panel.added ? null : tasks.panel.id} id={tasks.panel.id} controller={tasks} workspace={workspace}
                    docId={selectedDocId} frame={rootFrame} selection={selectedNode} wait={taskWait} start={collapseButton} />
                ) : (
                  <TaskList controller={tasks} lastAgent={taskTurns.at(-1)?.mode} openId={workspace.task?.id ?? null} wait={taskWait} start={collapseButton}
                    notice={taskNotice(agentBusy, Number(permissionPending || screenQueue.queue?.status === "stopped"))} />
                )}
                {/* Only hidden: the draft, the scroll and a running answer stay. */}
                <div className={inChat || inConflicts ? column : "hidden"}>
                  {(inChat || inConflicts) && hasTasks && (
                    <TaskHeader key={workspace.task?.id} task={workspace.task} controller={tasks} wait={waitFor} />
                  )}
                  {inConflicts && (
                    <ConflictPanel controller={tasks} wait={conflictsWait} visible={showCodeChat ? activeTab : null} editorLink={codeEditor.link} start={collapseButton}
                      onAsk={(text) => prepareCodePrompt(text, { page: codePage, attach: false, append: true })} />
                  )}
                  <div className={inChat ? column : "hidden"}>
                    <ScreenQueueBar controller={screenQueue} />
                    {!freeCanvas && <div className="contents" ref={placeChat} />}
                    {createPortal(freeCanvas
                      ? panels(showTokensChat || (inCanvasEditor && canvasSidebarTab === "chat"))
                      : panels(showCodeChat && !codeChatCollapsed && inChat, inChat ? collapseButton : undefined), chatHost)}
                  </div>
                </div>
              </>
            )}
          </CodeSidebar>
          {inCanvasEditor && workspace && (
            <CanvasViewport
              reveal={reveal}
              prototype={canvasPage === "prototype" && prototypeDoc
                ? { doc: prototypeDoc, onPlayFlow: play, onOpenScreen: pickInPrototype } : undefined}
              docId={selectedDocId}
              docName={selectedDoc?.name ?? null}
              docImages={selectedDoc?.images}
              rootFrame={rootFrame}
              selectedNodeId={selectedNodeId}
              hoveredNodeId={hoveredNodeId}
              codeConnect={workspace.codeConnect}
              activeDesignSystem={activeDesignSystem}
              availableModes={workspace.availableModes ?? []}
              variableCollections={workspace.variableCollections ?? []}
              historyStatus={selectedDocId ? workspace.history?.[selectedDocId] ?? null : null}
              onSelectNode={pickNode}
              onHoverNode={setHoveredNodeId}
              onDispatchOps={handleDispatchOps}
              onUndo={() => void handleUndo()}
              onRedo={() => void handleRedo()}
              onSaveFig={() => void handleSaveFig()}
              onCopyAsFigma={(nid) => void handleCopyAsFigma(nid)}
              onCreateNewDocument={() => void handleCreateNewDocument("desktop")}
              onOpenFig={() => void handleOpenFig("screen")}
              onCreateBase={workspace.targetRepoPath && canAttachLibrary(activeDesignSystem?.id, workspace.documents)
                ? () => void handleAttachShadcnLibrary() : undefined}
              creatingBase={isCreatingLibrary}
              onApplyVariableMode={(nid, mid) => void handleApplyVariableMode(nid, mid)}
              onApplyCollectionMode={(nid, cid, mid) =>
                void handleApplyCollectionMode(nid, cid, mid)
              }
              onOpenShadcnTheme={() => setThemeScope(projectScope)}
              onInstantiateComponentAt={(sdoc, snode, pid, x, y) =>
                handleInstantiateComponentAt(sdoc, snode, pid, x, y)
              }
              onExportAsset={(node, fmt, scale) => void handleExportAsset(node, fmt, scale)}
            />
          )}
          <div
            aria-hidden={!showInspector}
            inert={!showInspector}
            className={inCanvasEditor
              ? `order-2 col-start-3 row-start-2 flex shrink-0 overflow-clip motion-safe:transition-[max-width] ${showInspector ? "max-w-80" : "max-w-0"}`
              : "hidden"}
          >
            <InspectorPanel
              prototype={canvasPage === "prototype" && prototypeDoc && selectedNode && (
                <PrototypePanel doc={prototypeDoc} node={selectedNode} onDispatchOps={handleDispatchOps}
                  onSelectNode={pickInPrototype} onAddScreen={(duplicate) => void handleAddScreen(duplicate)}
                  onPlay={() => playback ? setPlayback({ ...playback, pinned: false }) : play(startingScreen(prototypeDoc, selectedNode.id))} />
              )}
              onImportImages={handleImageFiles}
              notify={notify}
              activeDesignSystem={activeDesignSystem}
              documents={workspace?.documents ?? []}
              selectedNode={selectedNode}
              isRootFrame={!!selectedNode && selectedNode.id === rootFrame?.id}
              parentHasAutoLayout={!!selectedParent?.autoLayout}
              tokens={tokensBundle?.tokens ?? activeDesignSystem?.referenceTokens ?? []}
              componentSets={workspace.componentSets ?? []}
              availableModes={workspace.availableModes ?? []}
              variableCollections={workspace.variableCollections ?? []}
              canImplement={!!frameIr}
              codeConnect={workspace.codeConnect}
              onCreateMappingForNode={handleCreateMappingForNode}
              onGenerateWithDevin={handleGenerateFromInspector}
              onBaseline={changes.mark}
              onJumpToCodeConnect={(entryId) => {
                if (entryId) patchComponents(({ unsavedLink }) =>
                  ({ unsavedLink: unsavedLink?.id === entryId ? unsavedLink : null }));
                setDraftCodeConnect(null);
                setSelectedCodeConnectId(entryId ?? null);
                openMappings();
              }}
              onDispatchOps={handleDispatchOps}
              onSwitchVariant={(nid, props) => void handleSwitchVariant(nid, props)}
              onSetInstanceProperty={(nid, prop, val) =>
                void handleSetInstanceProperty(nid, prop, val)
              }
              onApplyVariableMode={(nid, mid) => void handleApplyVariableMode(nid, mid)}
              onApplyCollectionMode={(nid, cid, mid) =>
                void handleApplyCollectionMode(nid, cid, mid)
              }
              onOpenShadcnTheme={() => setThemeScope(projectScope)}
              onInstantiateComponent={(sdoc, snode) =>
                void handleInstantiateComponent(sdoc, snode)
              }
              onExportAsset={(node, fmt, scale) => void handleExportAsset(node, fmt, scale)}
            />
          </div>

          {inTokens && (
            <TokensView
              initialFilter={tokenFilter}
              error={tokenError}
              onRetry={refreshTokens}
              notify={notify}
              onUseInAgent={() => {
                if (refusesRequest()) return;
                setSelectedNodeId(selectedFrameId);
                prepareCodePrompt(colorReview, { attach: true });
              }}
              onAskDevinTokens={(kind, text) => {
                if (refusesRequest()) return;
                // The Canvas session cannot write files, so configuring is Code's work.
                if (kind === "tokens_configure") {
                  prepareCodePrompt(text, { attach: false, taskKind: kind });
                  return;
                }
                setCanvasPrefill({ text, options: { attach: false, taskKind: kind } });
                setTokensChatOpen(true);
              }}
              onToggleAgent={() => setTokensChatOpen((open) => !open)}
              onSelectRepo={handleSelectRepo}
              onOpenDesignSystems={() => setDesignSystemsOpen(true)}
              onOpenShadcnTheme={() => setThemeScope(projectScope)}
              onSaveTokenConfig={handleSaveTokenConfig}
              onSyncFigmaToDs={handleSyncFigmaTokensToDs}
              onUpdateVariable={handleUpdateFigmaVariable}
              onUndoDoc={handleUndoDoc}
              onRedoDoc={handleRedoDoc}
              documents={workspace.documents}
              historyByDoc={workspace.history ?? {}}
              lastEditedDocId={lastTokenEditedDocId}
              pendingCodeSync={tokensPendingCodeSync}
              activeDesignSystem={activeDesignSystem}
              targetRepoPath={workspace.targetRepoPath}
              bundle={tokensBundle}
              frameIr={frameIr}
              agentTurns={taskTurns}
              agentOpen={tokensChatOpen}
              agentBusy={agentBusy}
              onExportTokensFile={async (rel, content) => {
                const written = await api.writeGeneratedFile(rel, content);
                setTokensPendingCodeSync(false);
                notify(`Tokens salvos em ${written}`);
              }}
            />
          )}

          <CodeWorkspace
            contentKey={scope}
            workspace={workspace}
            agent={code}
            devServer={devServer}
            runner={runner}
            created={createdHere}
            folderChanged={folderChanged}
            docId={selectedDocId}
            selection={selectedNode}
            attached={codeScreenAttached}
            onSendRequest={(request) => {
              // It goes without the field, which would say why it waits.
              if (verification || agentsBlocked) {
                notify(verification || agentsBlocked);
                return;
              }
              setPickedAgent("code");
              void code.send(request, null, code.session.connected ? code.session.isMock : workspace.acpConfig.useMockAgent);
              showConversation();
            }}
            busyElsewhere={drawing}
            visible={activeTab === "code"}
            page={codePage}
            connectView={connectView}
            shared={codeBrowserShared}
            onShared={setCodeBrowserShared}
            onPage={codeView}
            onPrepare={(text) => prepareCodePrompt(text, { page: codePage })}
            onSelectRepo={handleSelectRepo}
            onSwitchRepository={(snapshot, warning) => {
              enterFolder(snapshot, warning);
              tasks.show({ view: "conversation" });
            }}
            onExperiment={() => setExperiment(workspace.targetRepoPath)}
            onCapture={({ workspace, docId, frameId, truncated }) => {
              setWorkspace(workspace);
              setSelectedDocId(docId);
              setSelectedFrameId(frameId);
              setSelectedNodeId(frameId);
              pick(docId, frameId);
              setCanvasSidebarTab("layers");
              showView("designer", { canvasPage: "canvas" });
              notify(truncated ? "Captura parcial. A página excedeu o limite de camadas ou profundidade." : "Tela capturada em um novo arquivo editável.");
            }}
            onInspectSite={handleInspectSite}
            inspectRequestNonce={inspectRequestNonce}
            onReportIssue={(issue) => void handleReportVisualIssue(issue)}
            colorRevision={colorRevision}
            onAttachFile={attachFile}
            onOpenFig={openRepositoryFig}
            externalTree={treeOpen && inChat && !codeChatCollapsed}
            requestedFile={requestedCodeFile}
            editorLink={codeEditor.link}
          >
            {activeTab === "code" && codePage === "components" && (
              <ComponentCatalogView
                key={catalogKey}
                onUseInAgent={requestImplementation}
                section={components.section}
                onSection={(section) => patchComponents(() => ({ section }))}
                templateName={components.templateName}
                onTemplateName={(templateName) => patchComponents(() => ({ templateName }))}
                parts={components.parts}
                onParts={(parts) => patchComponents(() => ({ parts }))}
                onBrowseComponents={() => patchComponents(() => ({ section: projectSection }))}
                activeDesignSystem={activeDesignSystem}
                catalog={workspace.componentCatalog}
                registries={activeDesignSystem?.spec === "shadcn-registry" && (
                  <ShadcnRegistries
                    contextKey={`braid.previewContext.${memoryKey}`}
                    onInstalled={applyInstallation}
                    project={workspace.detectedShadcn}
                    hasRepo={!!workspace.targetRepoPath}
                    busy={agentBusy}
                    onDraft={(text) => prepareCodePrompt(text, { attach: false })}
                    onUpdate={(detectedShadcn, componentCatalog) => setWorkspace((current) =>
                      current && current.targetRepoPath === workspace.targetRepoPath && current.activeDesignSystemId === workspace.activeDesignSystemId
                        ? { ...current, detectedShadcn, componentCatalog: componentCatalog ?? current.componentCatalog }
                        : current
                    )}
                  />
                )}
                plugins={activeDesignSystem && (
                  <PluginsView
                    project={workspace.targetRepoPath}
                    defaultsRevision={defaultsRevision}
                    defaultKeys={defaultKeys}
                    onDefaultKeys={defaultKeysSeen}
                    onDefault={(defaultKey) => setSettings({ section: "Design Systems", defaultKey })}
                    config={workspace.acpConfig}
                    agent={code}
                    busy={agentBusy}
                    editorLink={codeEditor.link}
                    page={components.pluginsPage}
                    onPage={(pluginsPage) => patchComponents(() => ({ pluginsPage }))}
                    toRepository={components.toRepository}
                    onRepository={() => patchComponents(() => ({ toRepository: false }))}
                    onBraid={setBraidMcp}
                  />
                )}
                storageKey={`braid.componentTemplates.${memoryKey}`}
              />
            )}
            {(connectView || connectVisited === catalogKey) && (
              <div className={connectView ? "flex min-h-0 min-w-0 flex-1" : "hidden"}>
                <CodeConnectView
                  key={catalogKey}
                  contextKey={`braid.previewContext.${memoryKey}`}
                  onOpenComponentCode={handleOpenComponentCode}
                  tokens={tokensBundle?.tokens ?? activeDesignSystem?.referenceTokens ?? []}
                  active={connectView !== null}
                  onCodeChanged={() => setColorRevision((n) => n + 1)}
                  onOpenTokens={openTokens}
                  onSaveTokenConfig={handleSaveTokenConfig}
                  onAdjustColor={(text) => {
                    prepareCodePrompt(text, { attach: false, taskKind: "tokens_configure" });
                  }}
                  selection={selectedNode}
                  onSelectRepo={handleSelectRepo}
                  onOpenLibrary={() => handleOpenFig("design_system")}
                  notify={notify}
                  activeDesignSystem={activeDesignSystem}
                  documents={workspace.documents}
                  registry={workspace.codeConnect}
                  componentCatalog={workspace.componentCatalog}
                  frameIr={frameIr}
                  draftEntry={draftCodeConnect}
                  selectedEntryId={selectedCodeConnectId}
                  onClearDraft={() => {
                    setDraftCodeConnect(null);
                    setSelectedCodeConnectId(null);
                  }}
                  onUpsert={async (entry) => {
                    const [snap, saved] = await api.upsertCodeConnect(entry);
                    setWorkspace(snap);
                    setDraftCodeConnect(null);
                    setSelectedCodeConnectId(saved.id);
                    return saved;
                  }}
                  onDelete={async (id) => {
                    const snap = await api.deleteCodeConnect(id);
                    setWorkspace(snap);
                  }}
                  onSaveToRepo={async () => {
                    const savedPath = await api.saveCodeConnectToRepo();
                    notify(`Salvo em ${savedPath}`);
                  }}
                  onAutoDiscover={() => api.autoDiscoverCodeConnect()}
                  onAskDevinToCreateComponent={handleAskDevinToCreateComponent}
                  unsavedEntry={components.unsavedLink}
                  onUnsavedEntry={(unsavedLink) => patchComponents(() => ({ unsavedLink }))}
                  view={connectView ?? "figma"}
                  onView={(view) => view === "figma" ? openMappings() : openProjectComponents()}
                  location={components.location}
                  installRevision={components.installRevision}
                  config={workspace.detectedShadcn}
                  agentBusy={agentBusy}
                  onInstalled={applyInstallation}
                  repoPath={workspace.targetRepoPath}
                  onNavigate={(location) => patchComponents(() => ({ location }))}
                  onUseInAgent={requestImplementation}
                  onAddToTemplate={(part: Part) => {
                    patchComponents((current) => ({ parts: [...current.parts, part] }));
                    notify(`${part.name} adicionado ao template. Abra Composições para montá-lo.`);
                  }}
                />
              </div>
            )}
          </CodeWorkspace>
        </div>
      </main>}

      {workspace && (
        <DesignSystemsDialog
          open={designSystemsOpen}
          profiles={workspace.designSystems}
          activeId={workspace.activeDesignSystemId}
          componentLibraries={workspace.componentCatalog.libraries}
          detectedShadcn={workspace.detectedShadcn}
          onClose={() => setDesignSystemsOpen(false)}
          onSelectActive={handleSelectDesignSystem}
          onCreate={async (input) => {
            profileSwitch.keep();
            const snap = await api.createDesignSystem(input);
            setWorkspace(snap);
            await refreshTokens();
            setDraftCodeConnect(null);
            setSelectedCodeConnectId(null);
            const { warning } = await activated(snap);
            return { id: snap.activeDesignSystemId, warning };
          }}
          onUpdate={async (input) => {
            const snap = await api.updateDesignSystem(input);
            setWorkspace(snap);
            await refreshTokens();
            notify(`Perfil "${input.name}" salvo.`);
          }}
          onDelete={async (id) => {
            profileSwitch.keep();
            const wasActive = workspace.activeDesignSystemId === id;
            const snap = await api.deleteDesignSystem(id);
            setWorkspace(snap);
            await refreshTokens();
            setDraftCodeConnect(null);
            setSelectedCodeConnectId(null);
            notify("Perfil de Design System removido.");
            if (!wasActive) return "";
            const { name, warning } = await activated(snap);
            return warning && `${name} agora é o Design System ativo. ${warning}`;
          }}
          onAddComponent={async (comp) => {
            const snap = await api.addDsComponent(comp);
            setWorkspace(snap);
            notify(`Componente <${comp.name} /> adicionado ao catálogo do DS.`);
          }}
          onImportRegistry={async (source) => {
            const res = await api.importShadcnRegistry(source);
            setWorkspace(res.workspace);
            await refreshTokens();
            notify(`${res.importedCount} componente(s) importado(s) do registry.json.`);
            return res;
          }}
          onManageTokens={async (profileId) => {
            if (!(await handleSelectDesignSystem(profileId)).switched) return false;
            openTokens();
            return true;
          }}
        />
      )}
      {changes.dialog}
      {profileSwitch.dialog}
      {replaceFile.dialog}
      {codeEditor.dialog}

      {workspace && designStart && !showProjects && designStart.path === projectPath && (
        <DesignStart
          plan={designStart.plan}
          agentName={agentDisplayName(workspace.acpConfig)}
          onSkip={() => setDesignStart(null)}
          onApply={async ({ screens, colors, implement }) => {
            const applied = await api.applyDesignStart(screens, colors ? designStart.mappings : null);
            setWorkspace(applied.workspace);
            setDesignStart(null);
            if (colors) void refreshTokens();
            if (implement) {
              screenQueue.start(applied.screens);
              showConversation();
              showView("developer", { codePage: "browser" });
            }
            const pages = applied.screens.length;
            notify(pages === 0 ? "O app agora usa as cores do design."
              : `${pages === 1 ? "1 página criada" : `${pages} páginas criadas`} no app${colors ? ", com as cores do design" : ""}.`);
          }}
        />
      )}

      {workspace && (
        <SettingsDialog
          open={!!settings}
          section={settings?.section ?? "Agente"}
          onSection={(section) => setSettings((current) => current && { ...current, section })}
          defaults={
            <ToolkitDefaults first={settings?.defaultKey} config={workspace.acpConfig} busy={agentBusy}
              revision={defaultsRevision} covered={settings?.section !== "Design Systems"} onChanged={defaultsChanged}
              onKey={(key) => {
                const { connected, sessionId } = code.session;
                if (connected && sessionId) setDefaultKeys((keys) => [...keys, { ...key, session: sessionId }]);
              }}
              onLost={(message) => notify(`O padrão do Design System não mudou. ${message}`)} />
          }
          config={workspace.acpConfig}
          session={activeAgent.session}
          detectedAgents={workspace.detectedAgents}
          onInspect={(docId, id) => {
            if (!revealLayer(docId, id)) return notify("A camada não está mais disponível.");
            setSettings(null);
            showView("designer");
          }}
          onClose={() => setSettings(null)}
          onSave={handleSaveAcpConfig}
          editor={codeEditor.link.editor}
          onEditor={codeEditor.choose}
        />
      )}

      {inProject && playback && prototypeDoc?.id === playback.docId && (
        <PrototypePlayer key={playback.session} doc={prototypeDoc} startId={playback.startId}
          selectedId={playback.selectedId} pinned={playback.pinned} besideInspector={inCanvasEditor && showInspector}
          onPin={(pinned) => setPlayback({ ...playback, pinned })} onClose={() => setPlayback(null)} />
      )}

      <ClipboardDialog
        open={clipboardOpen}
        sourcePath={clipboardSourcePath}
        onSourceChange={setClipboardSourcePath}
        onClose={() => setClipboardOpen(false)}
        onImport={handleImportClipboard}
      />

      {workspace && (
        <ShadcnThemeDialog
          open={themeScope === projectScope}
          repoPath={workspace.targetRepoPath}
          catalog={workspace.componentCatalog.localComponents}
          contextKey={`braid.previewContext.${memoryKey}`}
          closeState={themeCloseState}
          documents={workspace.documents}
          onClose={() => setThemeScope(undefined)}
          activeDesignSystem={activeDesignSystem}
          scope={activeTab === "code" ? "library" : "frame"}
          docId={selectedDoc?.id}
          frameId={rootFrame?.id}
          notify={notify}
          onApplied={(res, scope) => {
            setWorkspace(res.workspace);
            void refreshTokens();
            const library = scope === "library";
            if (res.preview.codeReview?.compatible) {
              setTokensPendingCodeSync(false);
            } else if (!library || res.preview.changes.length > 0) {
              const libDoc = res.workspace.documents.find((d) => d.role === "design_system");
              if (libDoc) setLastTokenEditedDocId(libDoc.id);
              setTokensPendingCodeSync(true);
            }
            if (library) {
              notify(libraryThemeNotice(res));
              return;
            }
            const synced =
              res.syncedFiles.length > 0
                ? ` · código sincronizado (${res.syncedFiles.join(", ")})`
                : "";
            notify(`Tema shadcn (${res.preview.style}) aplicado${synced}.`);
          }}
        />
      )}
    </div>
  );
}
