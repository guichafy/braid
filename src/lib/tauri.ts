import type { TextBox, Typography } from "./textLayout";
import type { PresentationBox, PresentationLayer } from "../prototype/presentationLayout";
import type { BrowserAction, BrowserFrame, InspectedElement, OpenBrowser } from "../agent/browser";
import type { ConflictAction, DevServerSnapshot, EnvironmentReport } from "../agent/devServer";
import type { VisualCapture, VisualReference } from "../agent/visualReview";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { CreationStep, FigPreview, PersonalTemplate, ProfileOption, ProjectRequest, ProjectTemplate, TemplateDraft, TemplateInput, TemplatePreview } from "./projects";
import { confirm, open, save } from "@tauri-apps/plugin-dialog";
import type { CodeEditor, EditorTarget } from "./codeEditor";
import { applyUpdate, type Received, type WorkspaceUpdate } from "./workspaceSync";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  CustomInput,
  AppRoute,
  AcpConfigOptionUpdate,
  AcpConfigUpdate,
  AcpHarnessConfig,
  AgentDiagnosticReport,
  AgentInventory,
  AgentMode,
  AgentResult,
  AgentSetup,
  ExperimentStatus,
  ProjectGit,
  ConnectOffer,
  ConnectTarget,
  GithubAccount,
  GithubConnection,
  GithubRepository,
  ContextRef,
  StartChoice,
  StartOffer,
  Task,
  TaskConflict,
  TaskFigVersions,
  TaskReview,
  AgentTaskKind,
  ChatSummary,
  ChatThread,
  ProjectSkill,
  PromptImage,
  PrototypeReach,
  QuestionAnswer,
  SavedSession,
  VisualIssue,
  AcpSessionInfo,
  AcpUiEvent,
  CodeConnectEntry,
  ComponentStyleChange,
  ComponentStylePlan,
  CreateDesignSystemInput,
  Delivery,
  DevinRepository,
  MarketplaceItem,
  MarketplacePreview,
  DetectedShadcnConfig,
  OwnRegistry,
  PackageReview,
  PackageUpdates,
  ShadcnAddOutcome,
  ShadcnAddPlan,
  ShadcnItemDetail,
  ShadcnItem,
  ShadcnProject,
  ShadcnRegistry,
  ShadcnSearchPage,
  DesignIRDocument,
  DesignGuide,
  DesignDiff,
  DesignGrounding,
  LintPreset,
  LintReport,
  McpSessionActivity,
  UnavailableSource,
  SeenItem,
  SetupPackage,
  SetupScope,
  ShownProject,
  DesignPlan,
  DesignScreen,
  DesignStarted,
  DocumentRole,
  EditorDispatchResult,
  FigNode,
  ExportAssetResult,
  FigmaClipboardExport,
  ImportRegistryResponse,
  RepoTokensScan,
  SaveFigResponse,
  ScannedComponent,
  ExportKey,
  LibraryChoice,
  ExampleOffer,
  LibraryExample,
  LibraryState,
  PreviewOffer, PreviewBounds, RegistrySession,
  ApplyShadcnThemeResult,
  AttachShadcnLibraryResult,
  SavedThemeCatalog,
  SavedThemeOperation,
  ThemeContext,
  ThemeScope,
  ToolkitDefault,
  ShadcnThemeInput,
  ShadcnThemePreview,
  ThemeImportKind,
  ThemeImportResult,
  TokenExportBundle,
  TokenMappingEntry,
  TransactionRequest,
  UpdateDesignSystemInput,
  UpdateDsTokenConfigInput,
  WorkbenchPreviewSnapshot,
  WorkspaceSnapshot,
} from "../types";

type CatalogUpdate = Pick<WorkspaceSnapshot,
  "targetRepoPath" | "activeDesignSystemId" | "componentCatalog" | "detectedShadcn"
>;

let received: Received | null = null;

/** The images of a file have an address each. The window asks only for the ones it draws. */
const figImageUrl = (docId: string, hash: string) => convertFileSrc(`${docId}/${hash}`, "braid-image");

/** The whole project after an answer that carries only what changed. */
async function receive(answer: WorkspaceSnapshot | WorkspaceUpdate): Promise<WorkspaceSnapshot> {
  if (!("revision" in answer)) return answer;
  const next = applyUpdate(received, answer, figImageUrl);
  // An answer was lost, so what the window has is no longer the start of this one.
  if (!next) return receive(await invoke<WorkspaceUpdate>("get_workspace_state"));
  received = next;
  return next.workspace;
}

const invokeWorkspace = (command: string, args?: Record<string, unknown>) =>
  invoke<WorkspaceSnapshot | WorkspaceUpdate>(command, args).then(receive);

/** For the commands that return something else along with the project. */
const invokeWithWorkspace = async <T extends { workspace: WorkspaceSnapshot }>(command: string, args?: Record<string, unknown>) => {
  const answer = await invoke<T>(command, args);
  return { ...answer, workspace: await receive(answer.workspace) };
};

// While Chrome opens a page that the agent will see, the backend refuses to change the project. It
// takes a moment and the person did not ask for it, so wait instead of showing the refusal.
let sharedPageOpening: Promise<unknown> | null = null;

async function afterSharedPage<T>(run: () => Promise<T>): Promise<T> {
  await sharedPageOpening;
  return run();
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await openUrl(url);
}

export async function pickFigFileDialog(title = "Abrir arquivo .fig"): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await open({
    title,
    multiple: false,
    filters: [{ name: "Figma Archive", extensions: ["fig"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSaveFigDialog(defaultName = "Untitled.fig"): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await save({
    title: "Salvar arquivo .fig",
    defaultPath: defaultName.endsWith(".fig") ? defaultName : `${defaultName}.fig`,
    filters: [{ name: "Figma Archive", extensions: ["fig"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickExportAssetDialog(
  defaultName: string,
  format: "png" | "svg" | "pdf" | "html"
): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const ext = format.toLowerCase();
  const clean = defaultName.replace(/[^a-zA-Z0-9_-]/g, "_") || "export";
  const selected = await save({
    title: `Exportar ${ext.toUpperCase()}`,
    defaultPath: `${clean}.${ext}`,
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickDirectoryDialog(title = "Selecionar repositório alvo"): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await open({
    title,
    directory: true,
    multiple: false,
  });
  return typeof selected === "string" ? selected : null;
}

export interface RepositoryDirectory {
  entries: { name: string; directory: boolean }[];
  truncated: boolean;
}

export interface ResolvedComponentSource {
  displayPath: string;
  sourceKind: "repository" | "dependency" | "profile";
  content: string | null;
}

export interface FastRefreshPlan {
  configFile: string;
  createConfig: boolean;
  plugin: string;
  command: string | null;
  lockFile: string | null;
  revision: string;
}

export const api = {
  getWorkspaceState: () => invokeWorkspace("get_workspace_state"),
  startProject: (request: ProjectRequest, receive: (step: CreationStep) => void) => {
    const onStep = new Channel<CreationStep>();
    onStep.onmessage = receive;
    return afterSharedPage(() => invokeWorkspace("start_project", { request, onStep }));
  },
  previewFigFile: (path: string) => invoke<FigPreview>("preview_fig_file", { path }),
  planDesignStart: (mappings: TokenMappingEntry[]) => invoke<DesignPlan | null>("plan_design_start", { mappings }),
  /** `mappings` is null when the colors of the profile stay. */
  applyDesignStart: (screens: DesignScreen[], mappings: TokenMappingEntry[] | null) =>
    invokeWithWorkspace<DesignStarted>("apply_design_start", {
      screens: screens.map(({ docId, nodeId }) => ({ docId, nodeId })), mappings,
    }),
  previewTemplate: (profileId: string, template: ProjectTemplate) =>
    invoke<TemplatePreview>("preview_template", { profileId, template }),
  listTemplates: () => invoke<PersonalTemplate[]>("list_templates"),
  prepareTemplate: ({ id, templateId }: ProfileOption, input: TemplateInput, receive: (event: AcpUiEvent) => void) => {
    const onEvent = new Channel<AcpUiEvent>();
    onEvent.onmessage = receive;
    return invoke<TemplateDraft>("prepare_template", { choice: { id, templateId }, input, onEvent });
  },
  respondTemplatePermission: (requestId: string, optionId: string | null) =>
    invoke<void>("respond_template_permission", { requestId, optionId }),
  cancelTemplateGeneration: () => invoke<void>("cancel_template_generation"),
  discardTemplate: (draftId: string) => invoke<void>("discard_template", { draftId }),
  saveTemplate: (draftId: string, { id, templateId }: ProfileOption, name: string) =>
    invoke<PersonalTemplate>("save_template", { draftId, choice: { id, templateId }, name }),
  removeTemplate: (id: string) => invoke<void>("remove_template", { id }),
  openFigFile: (path: string, role: DocumentRole, repository?: string) =>
    invokeWorkspace("open_fig_file", { path, role, repository }),
  /** Components of the hidden libraries that an instance can swap to, without layers. */
  listSwapOptions: (preferred: string[]) => invoke<FigNode[]>("list_swap_options", { preferred }),
  readFigmaSelection: () => invoke<string | null>("read_figma_selection"),
  recoverFigImages: (docId: string, path: string) =>
    invokeWorkspace("recover_fig_images", { docId, path }),
  importImageFiles: (docId: string, nodeId: string | null, files: string[]) =>
    invokeWorkspace("import_image_files", { docId, nodeId, files }),
  importFigmaClipboard: (payload: string, name?: string, sourcePath: string | null = null) =>
    invokeWithWorkspace<{ workspace: WorkspaceSnapshot; sourceImages: number }>(
      "import_figma_clipboard", { payload, name: name ?? null, sourcePath }
    ),
  removeFigDocument: (docId: string) =>
    invokeWorkspace("remove_fig_document", { docId }),
  createNewDocument: (name: string, role: DocumentRole = "screen", preset = "desktop") =>
    invokeWorkspace("create_new_document", { name, role, preset }),
  dispatchEditorOps: (req: TransactionRequest) =>
    invokeWithWorkspace<EditorDispatchResult>("dispatch_editor_ops", { req }),
  instantiateComponent: (
    targetDocId: string,
    parentId: string,
    symbolDocId: string,
    symbolNodeId: string,
    x: number,
    y: number
  ) =>
    invokeWorkspace("instantiate_component", {
      targetDocId,
      parentId,
      symbolDocId,
      symbolNodeId,
      x,
      y,
    }),
  switchVariant: (docId: string, nodeId: string, variantProps: Record<string, string>) =>
    invokeWorkspace("switch_variant", { docId, nodeId, variantProps }),
  setInstanceProperty: (docId: string, nodeId: string, propName: string, value: unknown) =>
    invokeWorkspace("set_instance_property", { docId, nodeId, propName, value }),
  attachShadcnLibrary: () => invokeWithWorkspace<AttachShadcnLibraryResult>("attach_shadcn_library"),
  prepareRegistryPreview: (scope: string, id: string, item: string) =>
    invoke<PreviewOffer>("prepare_registry_preview", { scope, id, item }),
  startRegistryPreview: (scope: string, id: string, revision: string, exportKey: string) =>
    invoke<RegistrySession>("start_registry_preview", { scope, id, revision, exportKey }),
  stopRegistryPreview: (scope: string, id: string) => invoke<void>("stop_registry_preview", { scope, id }),
  updateRegistryPreview: (scope: string, id: string, sessionId: string, sequence: number, bounds: PreviewBounds,
    tree: import("./componentExample").ExampleNode | null, generation: number) =>
    invoke<void>("update_registry_preview", { scope, id, sessionId, sequence, bounds, tree, generation }),
  libraryState: () => invoke<LibraryState>("library_state"),
  libraryExample: (scope: string, configRevision: string, item: string) =>
    invoke<LibraryExample | null>("library_example", { scope, configRevision, item }),
  captureLibraryExamples: (scope: string, configRevision: string, source: string, items: string[], id: string,
    receive: (item: string) => void, offer: (request: ExampleOffer) => void) => {
    const onOffer = new Channel<ExampleOffer>();
    onOffer.onmessage = offer;
    const onReady = new Channel<string>();
    onReady.onmessage = receive;
    return invoke<void>("capture_library_examples", { scope, configRevision, source, items, id, onReady, onOffer });
  },
  decideLibraryExamples: (id: string, revision: string, allow: boolean) =>
    invoke<void>("decide_library_examples", { id, revision, allow }),
  stopLibraryExamples: (id: string) => invoke<void>("stop_library_examples", { id }),
  saveLibrarySource: (scope: string, configRevision: string, source: string, items: ShadcnItem[] | null) =>
    invoke<LibraryState>("save_library_source", { scope, configRevision, source, items }),
  setLibraryChoice: (scope: string, key: ExportKey, choice: LibraryChoice | null) =>
    invoke<LibraryState>("set_library_choice", { scope, key, choice }),
  // Official gallery samples and pasted codes share the same normalized import fields.
  listSavedShadcnThemes: () => invoke<SavedThemeCatalog>("list_saved_shadcn_themes"),
  updateSavedShadcnThemes: (input: { revision: string; operation: SavedThemeOperation }) =>
    invoke<SavedThemeCatalog>("update_saved_shadcn_themes", input),
  getShadcnThemeContext: (scope: ThemeScope, docId?: string, frameId?: string) =>
    invoke<ThemeContext>("get_shadcn_theme_context", { scope, docId, frameId }),
  parseShadcnThemeImport: (input: { kind: ThemeImportKind; text: string }) =>
    invoke<ThemeImportResult>("parse_shadcn_theme_import", input),
  // Both calls return contrastPairs for the staged Canvas colors, including formula results.
  previewShadcnTheme: (input: ShadcnThemeInput) =>
    invoke<ShadcnThemePreview>("preview_shadcn_theme", { input }),
  // Saving the changed .fig files is not part of the input, which the Design MCP also receives.
  applyShadcnTheme: (input: ShadcnThemeInput, reviewId: string, saveDocuments: boolean) =>
    afterSharedPage(() =>
      invokeWithWorkspace<ApplyShadcnThemeResult>("apply_shadcn_theme", { input, reviewId, saveDocuments })),
  applyVariableMode: (docId: string, nodeId: string, modeId: string) =>
    invokeWorkspace("apply_variable_mode", { docId, nodeId, modeId }),
  applyCollectionMode: (docId: string, nodeId: string, collectionId: string, modeId: string) =>
    invokeWorkspace("apply_collection_mode", { docId, nodeId, collectionId, modeId }),
  exportAssetFile: (params: {
    path: string;
    format: "png" | "svg" | "pdf" | "html";
    payload: string;
    widthPt: number;
    heightPt: number;
    pixelWidth: number;
    pixelHeight: number;
  }) => invoke<ExportAssetResult>("export_asset_file", params),
  undoDocumentEdit: (docId: string) =>
    invokeWorkspace("undo_document_edit", { docId }),
  redoDocumentEdit: (docId: string) =>
    invokeWorkspace("redo_document_edit", { docId }),
  /** `replaceChanged` is the answer of the person after a `null` result. */
  saveFigFile: (docId: string, path: string, thumbnailPngBase64: string | null, replaceChanged: boolean) =>
    invokeWithWorkspace<SaveFigResponse>("save_fig_file", { docId, path, thumbnailPngBase64, replaceChanged }),
  exportFigmaClipboard: (docId: string, nodeIds: string[]) =>
    invoke<FigmaClipboardExport>("export_figma_clipboard", { docId, nodeIds }),
  mcpActivity: () => invoke<McpSessionActivity>("mcp_activity"),
  setExternalMcp: (enabled: boolean) => invoke<boolean>("set_external_mcp", { enabled }),
  designGuide: () => invoke<DesignGuide | null>("design_guide"),
  lintFrame: (docId: string, nodeId: string, preset: LintPreset) => invoke<LintReport>("lint_frame", { docId, nodeId, preset }),
  getFrameIr: (docId: string, nodeId: string) =>
    invoke<DesignIRDocument>("get_frame_ir", { docId, nodeId }),
  layoutCanvasText: (boxes: TextBox[]) => invoke<Typography>("layout_canvas_text", { boxes }),
  layoutPresentation: (layers: PresentationLayer[]) => invoke<PresentationBox[]>("layout_presentation", { layers }),
  setMissingFonts: (families: string[]) => invoke<void>("set_missing_fonts", { families }),
  /** The list is always complete. `everything` also writes in the formats what no screen uses. */
  getDesignTokens: (everything = false) => invoke<TokenExportBundle>("get_design_tokens", { everything }),
  planLinkedStyles: (componentIds: string[]) => invoke<Record<string, ComponentStylePlan>>("plan_linked_styles", { componentIds }),
  applyLinkedStyles: (inputs: ComponentStyleChange[]) => invoke<string>("apply_linked_styles", { inputs }),
  planComponentStyles: (componentId: string) => invoke<ComponentStylePlan>("plan_component_styles", { componentId }),
  applyComponentStyle: (input: ComponentStyleChange) => invoke<string>("apply_component_style", { input }),
  undoComponentStyle: (id: string) => invoke<void>("undo_component_style", { id }),
  scanRepoTokens: () => invoke<RepoTokensScan>("scan_repo_tokens"),
  updateDsTokenConfig: (input: UpdateDsTokenConfigInput) =>
    invokeWorkspace("update_ds_token_config", { input }),
  syncFigmaTokensToDs: () => invokeWorkspace("sync_figma_tokens_to_ds"),
  setActiveDesignSystem: (profileId: string) =>
    afterSharedPage(() => invokeWorkspace("set_active_design_system", { profileId })),
  /** Imports that a project created by Braid lacks. Empty for any other project. */
  unresolvedProfileImports: (profileId: string) =>
    invoke<string[]>("unresolved_profile_imports", { profileId }),
  createDesignSystem: (input: CreateDesignSystemInput) =>
    invokeWorkspace("create_design_system", { input }),
  updateDesignSystem: (input: UpdateDesignSystemInput) =>
    invokeWorkspace("update_design_system", { input }),
  deleteDesignSystem: (profileId: string) =>
    invokeWorkspace("delete_design_system", { profileId }),
  addDsComponent: (component: ScannedComponent) =>
    invokeWorkspace("add_ds_component", { component }),
  listShadcnRegistries: () => invoke<ShadcnRegistry[]>("list_shadcn_registries"),
  addShadcnRegistry: (name: string, template: string) =>
    invoke<DetectedShadcnConfig>("add_shadcn_registry", { name, template }),
  /** Takes the address from the public directory. */
  useShadcnRegistry: (name: string) => invoke<DetectedShadcnConfig>("use_shadcn_registry", { name }),
  removeShadcnRegistry: (name: string) => invoke<DetectedShadcnConfig>("remove_shadcn_registry", { name }),
  inspectShadcnProject: () => invoke<ShadcnProject>("inspect_shadcn_project"),
  /** Without a source, looks in every registry of the project. */
  searchShadcnItems: (source: string | null, query: string, kind: string | null, offset: number) =>
    invoke<ShadcnSearchPage>("search_shadcn_items", { source, query, kind, offset }),
  viewShadcnItem: (id: string) => invoke<ShadcnItemDetail>("view_shadcn_item", { id }),
  planShadcnAdd: (items: string[]) => invoke<ShadcnAddPlan>("plan_shadcn_add", { items }),
  addShadcnItems: (items: string[], overwrite: boolean, revision: string, confirmedInstall?: string) =>
    invokeWithWorkspace<ShadcnAddOutcome>("add_shadcn_items", { items, overwrite, revision, confirmedInstall }),
  initShadcnProject: (confirmedInstall?: string) =>
    invokeWorkspace("init_shadcn_project", { confirmedInstall }),
  buildShadcnRegistry: () => invoke<OwnRegistry>("build_shadcn_registry"),
  previewMarketplaceSource: (input: string) => invoke<MarketplacePreview>("preview_marketplace_source", { input }),
  // These three are about this computer. Read the setup again to see what changed.
  changeMarketplaceSource: (source: string, add: boolean) => invoke<void>("change_marketplace_source", { source, add }),
  setMarketplaceSources: (enabled: string[]) => invoke<void>("set_marketplace_sources", { enabled }),
  /** Answers the sources that could not be read, or not all of them. */
  refreshMarketplace: (sources: string[]) => invoke<UnavailableSource[]>("refresh_marketplace", { sources }),
  // These approve only what the person saw, and the backend refuses anything else.
  approveMarketplaceItem: ({ id, source, version, package: pkg }: MarketplaceItem, scope: SetupScope) =>
    invoke<AgentSetup>("approve_marketplace_item", { id, source, version, package: pkg, scope }),
  // Downloads a plugin of a source, by its name in the list, and writes nothing.
  reviewPackage: (scope: SetupScope, source: string, name: string) =>
    invoke<PackageReview>("review_package", { scope, source, name }),
  // The same review for what is of no source. The error is a `CustomRefusal`.
  reviewCustom: (scope: SetupScope, input: CustomInput) =>
    invoke<PackageReview>("review_custom_package", { scope, input }),
  // `on` is everything that stays on. The backend has the content of the review, and nothing else can be approved.
  approvePackage: (scope: SetupScope, token: string, on: string[]) =>
    invoke<AgentSetup>("approve_package", { scope, token, on }),
  checkPackageUpdates: (scope: SetupScope) => invoke<PackageUpdates>("check_package_updates", { scope }),
  getBraidSwitch: () => invoke<boolean>("get_braid_switch"),
  getAgentSetup: (scope: SetupScope) => invoke<AgentSetup>("get_agent_setup", { scope }),
  // Only `ids` change. An item that waits for a review and is not in it still waits.
  setPackageItems: (scope: SetupScope, { key, digest }: SetupPackage, ids: string[], on: boolean) =>
    invoke<AgentSetup>("set_package_items", { scope, key, digest, ids, on }),
  removePackage: (scope: SetupScope, key: string) => invoke<AgentSetup>("remove_package", { scope, key }),
  setBraidMcp: (scope: SetupScope, enabled: boolean) => invoke<AgentSetup>("set_braid_mcp", { scope, enabled }),
  // For one variable of one MCP, in the vault of the system. An empty `value` removes it. `shown` is what is on the
  // screen, and only a default can go without it. A vault that is locked is an error, and nothing changes.
  setServerKey: (
    scope: SetupScope, shown: ShownProject | null, { key, digest }: Pick<SetupPackage, "key" | "digest">, server: string, variable: string, value: string,
  ) => invoke<AgentSetup>("set_server_key", { scope, shown, package: key, digest, server, variable, value }),
  setRepositoryItem: (id: string, hash: string, included: boolean) =>
    invoke<AgentSetup>("set_repository_item", { id, hash, included }),
  connectToolkit: (seen: SeenItem[]) => invoke<AgentSetup>("connect_toolkit", { seen }),
  // Only the offer of the chat goes away.
  dismissToolkit: () => invoke<AgentSetup>("dismiss_toolkit"),
  // `shown` is what is on the screen, here and in the answer. Another project or profile is refused.
  followDefault: (shown: ShownProject, seen: SeenItem[]) => invoke<AgentSetup>("follow_toolkit_default", { shown, seen }),
  listToolkitDefaults: () => invoke<ToolkitDefault[]>("list_toolkit_defaults"),
  // Accepting is the same as `followDefault`. After a refusal, only another change asks again.
  answerDefaultUpdate: (shown: ShownProject, digest: string, accept: boolean) =>
    invoke<AgentSetup>("answer_default_update", { shown, digest, accept }),
  // Always changes the default, and answers the setup of `scope`.
  acceptBuiltin: (scope: SetupScope, key: string) => invoke<AgentSetup>("accept_builtin_package", { scope, key }),
  getAgentDelivery: () => invoke<Delivery>("get_agent_delivery"),
  importShadcnRegistry: (source: string) =>
    invokeWithWorkspace<ImportRegistryResponse>("import_shadcn_registry", { source }),
  saveDesignSystemsToRepo: () => invoke<string>("save_design_systems_to_repo"),
  confirmCodeChange: (title: string, description: string, okLabel: string) =>
    confirm(description, { title, kind: "warning", okLabel, cancelLabel: "Cancelar" }),
  restoreCodeCheckpoint: (id: string) => invoke<void>("restore_code_checkpoint", { id, confirmed: true }),
  codeExperimentStatus: (review: boolean) => invoke<ExperimentStatus>("code_experiment_status", { review }),
  switchCodeExperiment: (action: "start" | "apply" | "discard" | "discardWithoutReview", revision: string | null, fromOrigin: boolean) =>
    invokeWithWorkspace<{ workspace: WorkspaceSnapshot; warning: string | null }>("switch_code_experiment", { action, revision, fromOrigin, confirmed: true }),
  projectGit: () => invoke<ProjectGit>("project_git"),
  initProjectGit: (name: string | null, email: string | null) =>
    invoke<ProjectGit>("init_project_git", { name, email, confirmed: true }),
  githubAccount: () => invoke<GithubAccount>("github_account"),
  /** `null` without one. Only reads what was saved. */
  githubConnection: () => invoke<GithubConnection | null>("github_connection"),
  githubConnectOffer: () => invoke<ConnectOffer>("github_connect_offer"),
  /** What an existing repository is, to show before connecting. `name`: `owner/name` or an address of github.com. */
  githubRepository: (user: string, name: string) =>
    invoke<GithubRepository>("github_repository", { user, name }),
  /** `user`: the account that the person saw. Another one in the GitHub CLI is an error, before anything is created. */
  connectGithub: (user: string, target: ConnectTarget, revision: string) =>
    invoke<GithubConnection>("connect_github", { user, target, revision }),
  /** The repository and the remote stay. */
  disconnectGithub: () => invoke<void>("disconnect_github"),
  listTasks: () => invoke<Task[]>("list_tasks"),
  saveTask: (task: { id: string | null; title: string; description: string; context: ContextRef[] }) =>
    invoke<Task>("save_task", task),
  taskStartOffer: (id: string) => invoke<StartOffer>("task_start_offer", { id }),
  startTask: (id: string, choice: StartChoice) =>
    afterSharedPage(() =>
      invokeWithWorkspace<{ workspace: WorkspaceSnapshot; warning: string | null }>("start_task", { id, choice })),
  /** `null` opens the folder of the project. */
  openTaskWindow: (id: string) => invoke<void>("open_task_window", { id }),
  openTask: (id: string | null) =>
    afterSharedPage(() =>
      invokeWithWorkspace<{ workspace: WorkspaceSnapshot; warning: string | null }>("open_task", { id })),
  /** Empty `conflicts`: the base is in the branch of the task. `brought` is false when it already was. */
  updateTask: () =>
    afterSharedPage(() =>
      invokeWithWorkspace<{ conflicts: TaskConflict[]; brought: boolean; workspace: WorkspaceSnapshot; warning: string | null }>("update_task")),
  /** `null` without an update in progress. Empty: nothing is left to choose, and `updateTask` ends it. */
  taskConflicts: () => invoke<TaskConflict[] | null>("task_conflicts"),
  /** `edited`: as the file is on disk now, also deleted. `lost` not empty: nothing was done, because
   * one of them is not in `discard`, the names whose loss the person accepted. */
  resolveTaskConflict: (path: string, side: "task" | "base" | "edited", discard: string[]) =>
    afterSharedPage(() =>
      invokeWithWorkspace<{ conflicts: TaskConflict[]; lost: string[]; workspace: WorkspaceSnapshot; warning: string | null }>(
        "resolve_task_conflict", { path, side, discard })),
  taskFigVersions: (path: string) => invoke<TaskFigVersions>("task_fig_versions", { path }),
  /** `lost` and `discard`: as in `resolveTaskConflict`. */
  cancelTaskUpdate: (discard: string[]) =>
    afterSharedPage(() =>
      invokeWithWorkspace<{ lost: string[]; workspace: WorkspaceSnapshot; warning: string | null }>("cancel_task_update", { discard })),
  goBackInTask: (request: string) =>
    afterSharedPage(() =>
      invokeWithWorkspace<{ workspace: WorkspaceSnapshot; warning: string | null }>("go_back_in_task", { request })),
  /** Also of a finished task that still has a `copy`: what goes away with it. */
  reviewTask: (id: string) => invoke<TaskReview>("review_task", { id }),
  /** `keep`: the leftovers that go to the folder. On a task that is done, removes the copy that stayed. */
  concludeTask: (id: string, revision: string, keep: string[]) =>
    afterSharedPage(() =>
      invokeWithWorkspace<{ workspace: WorkspaceSnapshot; warning: string | null }>("conclude_task", { id, revision, keep })),
  /** `revision` is `null` only for a draft. On a discarded task, removes the copy that stayed. */
  discardTask: (id: string, revision: string | null) =>
    afterSharedPage(() =>
      invokeWithWorkspace<{ workspace: WorkspaceSnapshot; warning: string | null }>("discard_task", { id, revision })),
  setTargetRepository: (repoPath: string) =>
    afterSharedPage(() => invokeWorkspace("set_target_repository", { repoPath })),
  inspectFastRefresh: () => invoke<FastRefreshPlan | null>("inspect_fast_refresh"),
  configureFastRefresh: (revision: string) => invoke<void>("configure_fast_refresh", { revision }),
  devServerState: (targetId: string | null) => invoke<DevServerSnapshot>("dev_server_state", { targetId }),
  // Only for addresses that come from the backend, never from a repository.
  openExternalPage: (url: string) => openUrl(url),
  projectEnvironment: (targetId: string) =>
    invoke<EnvironmentReport>("project_environment", { targetId }),
  startDevServer: (targetId: string, revision: string, trust: boolean) =>
    invoke<DevServerSnapshot>("start_dev_server", { targetId, revision, trust }),
  // Installs what is missing and then starts the server. The answer comes right after the install
  // starts; the rest arrives through `listenDevServerUpdates`.
  runProject: (
    targetId: string,
    revision: string,
    installRevision: string,
    approve: boolean,
    forceInstall: boolean,
  ) =>
    invoke<DevServerSnapshot>("run_project", {
      targetId, revision, installRevision, approve, forceInstall,
    }),
  // Only for an install that is already approved. Never starts the server.
  installDependencies: (targetId: string) =>
    invoke<DevServerSnapshot>("install_dependencies", { targetId }),
  resolveDevServerConflict: (conflictId: string, action: ConflictAction) =>
    invoke<DevServerSnapshot>("resolve_dev_server_conflict", { conflictId, action }),
  stopDevServer: () => invoke<DevServerSnapshot>("stop_dev_server"),
  restartDevServer: () => invoke<DevServerSnapshot>("restart_dev_server"),
  clearDevServerLogs: () => invoke<DevServerSnapshot>("clear_dev_server_logs"),
  listAppRoutes: () => invoke<AppRoute[] | null>("list_app_routes"),
  openInEditor: (editor: CodeEditor, { path, line, column }: EditorTarget) =>
    invoke<void>("open_in_editor", { editor, path, line, column }),
  listRepositoryDirectory: (relativePath: string) =>
    invoke<RepositoryDirectory>("list_repository_directory", { relativePath }),
  readRepositoryFile: (relativePath: string) =>
    invoke<string>("read_repository_file", { relativePath }),
  resolveComponentSource: (componentName: string, filePath: string, importPath: string) =>
    invoke<ResolvedComponentSource>("resolve_component_source", {
      componentName,
      filePath,
      importPath,
    }),
  upsertCodeConnect: (entry: CodeConnectEntry) =>
    invoke<[WorkspaceSnapshot, CodeConnectEntry]>("upsert_code_connect", { entry }).then(
      async ([snapshot, saved]): Promise<[WorkspaceSnapshot, CodeConnectEntry]> => [await receive(snapshot), saved]),
  deleteCodeConnect: (entryId: string) =>
    invokeWorkspace("delete_code_connect", { entryId }),
  saveCodeConnectToRepo: () => invoke<string>("save_code_connect_to_repo"),
  saveDesignBaseline: (docId: string, nodeId: string) =>
    invoke<void>("save_design_baseline", { docId, nodeId }),
  compareDesignBaseline: (docId: string, nodeId: string) =>
    invoke<DesignDiff | null>("compare_design_baseline", { docId, nodeId }),
  designGrounding: () => invoke<DesignGrounding>("design_grounding"),
  autoDiscoverCodeConnect: () => invoke<CodeConnectEntry[]>("auto_discover_code_connect"),
  workbenchPreviewState: () => invoke<WorkbenchPreviewSnapshot>("workbench_preview_state"),
  startWorkbenchPreview: (revision: string, trust: boolean) =>
    invoke<WorkbenchPreviewSnapshot>("start_workbench_preview", { revision, trust }),
  stopWorkbenchPreview: () => invoke<WorkbenchPreviewSnapshot>("stop_workbench_preview"),
  diagnoseAgent: (config: AcpHarnessConfig) =>
    invoke<AgentDiagnosticReport>("diagnose_agent", { config }),
  updateAcpConfig: (config: AcpHarnessConfig) =>
    invoke<AcpConfigUpdate>("update_acp_config", { config }),
  listSkills: () => invoke<ProjectSkill[]>("list_skills"),
  setSkillEnabled: (id: string, enabled: boolean) =>
    invoke<ProjectSkill[]>("set_skill_enabled", { id, enabled }),
  removeSkill: (id: string) => invoke<ProjectSkill[]>("remove_skill", { id }),
  reportVisualIssue: (issue: VisualIssue) =>
    invoke<ProjectSkill[]>("report_visual_issue", { issue }),
  openCodeBrowser: (url: string, width: number, height: number, share: boolean) => {
    const opening = invoke<OpenBrowser>("open_code_browser", { url, width, height, share });
    if (share) sharedPageOpening = opening.catch(() => {});
    return opening;
  },
  shareCodeBrowser: (id: string) => invoke<OpenBrowser>("share_code_browser", { id }),
  codeBrowserAction: (id: string, action: BrowserAction) =>
    invoke<BrowserFrame>("code_browser_action", { id, action }),
  codeBrowserViewports: (id: string, sizes: { width: number; height: number }[]) =>
    invoke<BrowserFrame[]>("code_browser_viewports", { id, sizes }),
  captureBrowserToCanvas: (id: string) =>
    invokeWithWorkspace<{ workspace: WorkspaceSnapshot; docId: string; frameId: string; truncated: boolean }>("capture_browser_to_canvas", { id }),
  /** Only for a `chosen` element does the location have the line of the file. */
  inspectCodeBrowserElement: (id: string, x: number, y: number, ancestorDepth = 0, chosen = false) =>
    invoke<InspectedElement | null>("inspect_code_browser_element", {
      id,
      x,
      y,
      ancestorDepth,
      chosen,
    }),
  compareCodeBrowser: (id: string, reference: VisualReference) =>
    invoke<VisualCapture>("compare_code_browser", { id, reference }),
  closeCodeBrowser: (id: string) => invoke<void>("close_code_browser", { id }),
  acpStatus: (mode: AgentMode) => invoke<AcpSessionInfo>("acp_status", { mode }),
  acpTurnIdle: () => invoke<boolean>("acp_turn_idle"),
  acpInventory: (sessionId: string) => invoke<AgentInventory>("acp_inventory", { sessionId }),
  acpSetConfigOption: (mode: AgentMode, configId: string, value: string | boolean) =>
    invoke<AcpConfigOptionUpdate>("acp_set_config_option", { mode, configId, value }),
  /** `acceptedDevin` is the hash of a `DevinRepository`, and only for this connection. */
  acpConnect: (
    mode: AgentMode,
    acceptedDevin?: string,
    resume?: SavedSession | null,
    readOnly = false,
    disableMcp = false,
  ) =>
    invoke<AcpSessionInfo>("acp_connect", {
      mode,
      ...(acceptedDevin && { acceptedDevin }),
      ...(resume && { resume }),
      ...(readOnly && { readOnly }),
      ...(disableMcp && { disableMcp }),
    }),
  acpDisconnect: (mode: AgentMode) => invoke<void>("acp_disconnect", { mode }),
  /** Resolves when the person ends the login in the browser. */
  acpSignIn: () => invoke<void>("acp_sign_in"),
  acpCancelSignIn: () => invoke<void>("acp_cancel_sign_in"),
  /** The one that `updateAcpConfig` or `acpConnect` waits for, which then refuses. */
  cancelAdapterInstall: () => invoke<void>("cancel_adapter_install"),
  getDevinRepository: () => invoke<DevinRepository | null>("get_devin_repository"),
  approveDevinRepository: (hash: string) => invoke<void>("approve_devin_repository", { hash }),
  acpSendPrompt: (
    mode: AgentMode,
    prompt: string,
    attachFrameDocId?: string | null,
    attachFrameNodeId?: string | null,
    visualReference?: VisualReference,
    taskKind?: AgentTaskKind,
    historyContext?: string | null,
    prototypeReach?: PrototypeReach,
    images?: PromptImage[],
  ) =>
    invoke<AgentResult>("acp_send_prompt", {
      mode,
      prompt,
      attachFrameDocId: attachFrameDocId ?? null,
      attachFrameNodeId: attachFrameNodeId ?? null,
      visualReference: visualReference ?? null,
      taskKind: taskKind ?? null,
      historyContext: historyContext ?? null,
      prototypeReach: prototypeReach ?? null,
      images: images ?? null,
    }),
  /** `false` when the request ended before, and then the text was not sent. */
  acpSteer: (mode: AgentMode, text: string) => invoke<boolean>("acp_steer", { mode, text }),
  /** `null` skips the question. */
  acpAnswerQuestion: (mode: AgentMode, requestId: string, answer: QuestionAnswer | null) =>
    invoke<void>("acp_answer_question", { mode, requestId, answer }),
  acpCancelTurn: (mode: AgentMode) => invoke<void>("acp_cancel_turn", { mode }),
  acpRespondPermission: (mode: AgentMode, requestId: string, optionId: string | null) =>
    invoke<void>("acp_respond_permission", { mode, requestId, optionId }),
  listChatHistory: (mode: AgentMode) => invoke<ChatSummary[]>("list_chat_history", { mode }),
  loadChatThread: (mode: AgentMode, chatId: string) =>
    invoke<ChatThread>("load_chat_thread", { mode, chatId }),
  saveChatThread: (thread: ChatThread) => invoke<ChatSummary>("save_chat_thread", { thread }),
  renameChatThread: (mode: AgentMode, chatId: string, title: string) =>
    invoke<ChatSummary>("rename_chat_thread", { mode, chatId, title }),
  deleteChatThread: (mode: AgentMode, chatId: string) =>
    invoke<void>("delete_chat_thread", { mode, chatId }),
  writeGeneratedFile: (relativePath: string, content: string) =>
    invoke<string>("write_generated_file", { relativePath, content }),
  listenAcpEvents: async (mode: AgentMode, cb: (evt: AcpUiEvent) => void): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<AcpUiEvent>(`acp:${mode}`, (event) => cb(event.payload));
  },
  /** Ask before throwing away the unsaved changes of these files, and of the drafts of tasks. */
  confirmDiscard: (names: string[], title: string, okLabel: string, theme = false, drafts: string[] = []) => confirm(
    [
      theme && "Se fechar, os ajustes do tema shadcn que você ainda não aplicou serão perdidos.",
      names.length > 0 && `Há arquivos sem salvar. Se continuar, as alterações serão perdidas.\n\n${names.join("\n")}`,
      drafts.length > 0 && `Há rascunhos de tarefas sem salvar. Se continuar, o que você mudou neles será perdido.\n\n${drafts.join("\n")}`,
    ].filter(Boolean).join("\n\n"),
    { title, kind: "warning", okLabel, cancelLabel: "Cancelar" },
  ),
  isFullscreen: () => getCurrentWindow().isFullscreen(),
  setFullscreen: (value: boolean) => getCurrentWindow().setFullscreen(value),
  /** The window only closes when `canClose` resolves to true. */
  listenCloseRequested: async (canClose: () => Promise<boolean>): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return getCurrentWindow().onCloseRequested(async (event) => {
      if (!await canClose()) event.preventDefault();
    });
  },
  listenWorkspaceUpdates: async (
    cb: (snap: WorkspaceSnapshot) => void
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<WorkspaceSnapshot>("workspace:updated", (event) => void receive(event.payload).then(cb));
  },
  listenCatalogUpdates: async (cb: (update: CatalogUpdate) => void): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) return () => {};
    return listen<CatalogUpdate>("catalog:updated", (event) => cb(event.payload));
  },
  listenDevServerUpdates: async (
    cb: (snap: DevServerSnapshot) => void
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<DevServerSnapshot>("dev-server:updated", (event) => cb(event.payload));
  },
  listenWorkbenchPreviewUpdates: async (
    cb: (snap: WorkbenchPreviewSnapshot) => void
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<WorkbenchPreviewSnapshot>("workbench-preview:updated", (event) =>
      cb(event.payload)
    );
  },
};
