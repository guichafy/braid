import { CheckpointCard } from "./CodeHistory";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Bot,
  Box,
  Check,
  ChevronDown,
  CircleAlert,
  CodeXml,
  Cpu,
  Eye,
  FileCheck2,
  FolderGit2,
  GitBranchPlus,
  History,
  ImagePlus,
  Layers,
  Link2,
  ListPlus,
  LoaderCircle,
  MessageSquare,
  MessageSquarePlus,
  Presentation,
  Forward,
  Navigation,
  Paintbrush,
  Pencil,
  Plug,
  ScanEye,
  Settings2,
  ShieldAlert,
  Square,
  SwatchBook,
  Terminal,
  Trash2,
  Unplug,
  WandSparkles,
  X,
} from "lucide-react";
import { AgentMarkdown } from "./AgentMarkdown";
import { RequestAttachments } from "./RequestAttachments";
import { addContext, captureContext, messageOnly, prepareContext, type Attachment, type ContextSource, type Prepared } from "./requestContext";
import { ContextPicker } from "./ContextPicker";
import { ChatHistoryView } from "./ChatHistoryView";
import { PermissionActions, permissionCard } from "./PermissionActions";
import { QuestionCard } from "./QuestionCard";
import { addImages, countImages, IMAGE_TYPES, imageUrl } from "./images";
import { PreviewModal, type PreviewModalPayload } from "./PreviewModal";
import { CodexSignIn } from "./CodexSignIn";
import { DevinRepositoryNotice } from "./DevinRepositoryNotice";
import { ToolkitNotice } from "./ToolkitNotice";
import { agentDisplayName, asksForCodexAccount, refusesItems, runsDevinRepository } from "./providers";
import { contextWindow, launchOptions, modelWithLevel, permissionModesFor, permissionSettings } from "./session";
import { SessionPanel } from "./SessionPanel";
import { Elapsed } from "./Elapsed";
import { ContextSuggestions } from "./tasks/ContextSuggestions";
import { RequestCommitCard } from "./tasks/RequestCommitCard";
import type { TaskController } from "./tasks/useTasks";
import { plainError } from "./runProject";
import { artifacts, CONTINUE_REQUEST, NO_ANSWER, type Turn } from "./turn";
import { joinTexts, type AgentController, type QueuedRequest } from "./useAgent";
import { hasPrototype } from "../lib/prototype";
import { api } from "../lib/tauri";
import { findLayer } from "../lib/layerTree";
import { contextSuggestions, fileIn, IN_TASK } from "../lib/tasks";
import { extractTokenProposal } from "../lib/tokenConfig";
import type { AgentTaskKind, DesignIRDocument, FigNode, ProjectSkill, PromptImage, WorkspaceSnapshot } from "../types";
import "./agent.css";
import { ComparisonDetails, makeReference, selectionSize, visualChange } from "./visualReview";

export interface AgentPrefillOptions {
  attach?: boolean;
  taskKind?: AgentTaskKind;
  /** Goes after the text that is in the field, which keeps what it asks for, or in the place of the last one that did. */
  append?: boolean;
}

interface Props {
  workspace: WorkspaceSnapshot;
  agent: AgentController;
  /** The Canvas chat shown beside Designer → Tokens. */
  tokensContext?: boolean;
  /** The request that reviews the colors of the frame, for Code. */
  colorReview?: string;
  /** Hands to Code a request that writes to the repository. */
  onCodeTask?: (text: string, options: AgentPrefillOptions) => void;
  docId: string | null;
  frame: FigNode | null;
  selection: FigNode | null;
  frameIr: DesignIRDocument | null;
  prefill?: string | null;
  prefillOptions?: AgentPrefillOptions | null;
  onClearPrefill?: () => void;
  onSelect: (docId: string, frameId: string) => void;
  onOpenSettings: () => void;
  onSelectRepo: () => void;
  onImplement?: () => void;
  onMappings?: () => void;
  /** Opens **Plugins**, maybe at what the repository has. Only the chat of Tarefas has it. */
  onPlugins?: (toRepository: boolean) => void;
  usesShadcn?: boolean;
  onOpenTokens?: () => void;
  onClosePanel?: () => void;
  headerStart?: ReactNode;
  agentPicker?: ReactNode;
  /** Read-only view across agents. A separate session still owns each turn. */
  timeline?: Turn[];
  onBrowse?: () => void;
  /** The layer that the person picked in Designer, as `docId/nodeId`. The ones the app selects by itself are not here. */
  pickedLayer?: string | null;
  /** Whether a screen of the Canvas goes with the next request, and whether the person ticked it. */
  onScreenAttached?: (attached: boolean, ticked: boolean) => void;
  /** The context of the open task goes with a request only after a click on each item. */
  tasks: TaskController;
  /** Why no request of the open task can be undone now. */
  undoWait: string;
  /** Opens the draft of a task that takes what is changed in the folder. Only for the free conversation. */
  onCreateTask?: () => void;
  /** The switch of Braid's own server in the project. Designer always has it. */
  braidMcp?: boolean;
  /** Another number when the default of a Design System changed in Settings. */
  defaultsRevision?: number;
  busyElsewhere: boolean;
  // Why nothing can be sent now, for a reason that is not an agent. The rest of the panel works.
  blocked?: string;
  browserOpen?: boolean;
  visible: boolean;
  notify: (message: string) => void;
}

const suggestions = [
  [
    CodeXml,
    "Implementar tela",
    "Implemente a seleção em React e TypeScript usando os componentes e tokens do Design System ativo. Confira o resultado nas dimensões originais.",
  ],
  [
    Link2,
    "Revisar mapeamentos",
    "Audite Code Connect e tokens da seleção. Liste lacunas, procure equivalentes no projeto e sugira os mapeamentos sem editar arquivos.",
  ],
  [
    Box,
    "Criar componente",
    "Crie um componente reutilizável a partir da seleção com as variações do Design System. Valide a renderização.",
  ],
] as const;

const presentationSuggestions = [
  [Presentation, "Criar apresentação", "Crie uma apresentação sobre "],
  [Layers, "Revisar slide", "Revise o slide selecionado e ajuste "],
] as const;

const designSuggestions = [
  [Paintbrush, "Criar uma tela", "Crie uma nova tela de "],
  [
    Layers,
    "Explorar uma variação",
    "Crie uma variação da seleção em um novo frame. Preserve a hierarquia e os tokens. Quero mudar ",
  ],
  [Box, "Ajustar a seleção", "No frame selecionado, ajuste "],
] as const;

// Each one ends where the person goes on writing.
const appSuggestions = [
  [CodeXml, "Criar uma tela", "Crie uma tela nova no app, com página e endereço próprios, usando os componentes do projeto. A tela é "],
  [Paintbrush, "Mudar esta tela", "Na tela aberta no app, mude "],
] as const;

function agentLabel(mode: Turn["mode"]) {
  return mode === "presentation" ? "Apresentação" : mode === "design" ? "Design" : "Código";
}

function AgentTag({ mode }: { mode: Turn["mode"] }) {
  const Icon = mode === "presentation" ? Presentation : mode === "design" ? Paintbrush : CodeXml;
  return <><Icon />{agentLabel(mode)}</>;
}

function OtherTurn({ turn, recipient, notify }: { turn: Turn; recipient: string; notify: Props["notify"] }) {
  const answer = useRef<HTMLDivElement>(null);
  function share(text: string) {
    if (!text.trim()) return;
    window.dispatchEvent(new CustomEvent<ContextSource>("braid:attach-context", { detail: { kind: "message", text } }));
  }
  return (
    <article className="agent-turn">
      <div className="flex items-center gap-1 text-xs font-medium">
        Você → <AgentTag mode={turn.mode} />
        <button type="button" className="ml-auto" title={"Anexar pedido ao chat de " + recipient}
          onClick={() => share(messageOnly(turn.request))}><Forward /></button>
      </div>
      <p className="whitespace-pre-wrap wrap-anywhere">{turn.request}</p>
      {turn.steers?.map((text, index) => <p key={index} className="whitespace-pre-wrap wrap-anywhere text-muted">Durante o pedido · {text}</p>)}
      {turn.response && <>
        <div className="flex items-center gap-1 text-xs font-medium">
          <AgentTag mode={turn.mode} />
          <button type="button" className="ml-auto" title={"Anexar resposta ao chat de " + recipient}
            onClick={() => share(answer.current?.innerText ?? "")}><Forward /></button>
        </div>
        <div ref={answer}>
          <AgentMarkdown content={turn.response} streaming={!turn.result && !turn.error} notify={notify} />
        </div>
      </>}
      {turn.error && <p className="text-warning">{turn.error}</p>}
    </article>
  );
}

function TurnMessage({
  turn,
  streaming,
  name,
  workspace,
  tasks,
  undoWait,
  edit,
  onContinue,
  onCreateTask,
  onContextAdded,
  notify,
  onOpenPreview,
  onOpenTokens,
}: {
  turn: Turn;
  streaming: boolean;
  name: string;
  workspace: WorkspaceSnapshot;
  tasks: TaskController;
  undoWait: string;
  edit: (text: string, taskKind?: AgentTaskKind) => void;
  /** Only when the session can still go on from this turn. */
  onContinue?: () => void;
  /** Only for the last turn that changed something. */
  onCreateTask?: () => void;
  /** Nothing that the agent suggested in this turn is left. */
  onContextAdded: () => void;
  notify: (message: string) => void;
  onOpenPreview: (payload: PreviewModalPayload) => void;
  onOpenTokens?: () => void;
}) {
  const { result, error } = turn;
  // The result has the links that complete the proposal, so there is no card before it.
  const proposal = useMemo(
    () => (result ? extractTokenProposal(turn.response, result.tokenBaseline) : null),
    [result, turn.response],
  );
  const context = tasks.current?.context;
  const { documents, targetRepoPath } = workspace;
  const suggested = useMemo(
    () => (result && context && targetRepoPath ? contextSuggestions(turn.response, documents, context, targetRepoPath) : []),
    [result, turn.response, documents, context, targetRepoPath],
  );
  const reuse = () => edit(messageOnly(turn.request), turn.taskKind ?? "general");
  const htmlPreview = useMemo(() => (turn.mock ? artifacts(turn.response).html : undefined), [turn.mock, turn.response]);
  const screenshot = result?.screenshot ?? null;

  return (
    <article className="agent-turn">
      <button className="agent-question" onClick={reuse} title="Reutilizar pedido">
        <small>
          <AgentTag mode={turn.mode} />
          {turn.target && " · " + turn.target.name}
          {!!turn.images && " · " + countImages(turn.images)}
        </small>
        {turn.request}
      </button>
      {turn.steers?.map((text, index) => (
        <div key={index} className="agent-question mt-1">
          <small><Navigation /> Durante o pedido</small>
          {text}
        </div>
      ))}
      <h3>
        <Bot />
        {turn.mock ? "Simulador" : name} · {agentLabel(turn.mode)}
      </h3>
      {!!turn.plan.length && (
        <details open={!result && !error}>
          <summary>
            Plano · {turn.plan.filter((e) => e.status === "completed").length}/{turn.plan.length}
          </summary>
          {turn.plan.map((e, i) => (
            <div key={i}>
              {e.status === "completed" ? "✓" : "·"} {e.content}
            </div>
          ))}
        </details>
      )}
      {turn.tools.map((tool) => (
        <div className="agent-tool" key={tool.id}>
          {tool.status === "completed" ? (
            <Check className="text-success" />
          ) : tool.status === "failed" ? (
            <CircleAlert className="text-warning" />
          ) : !result && !error ? (
            <LoaderCircle className="animate-spin" />
          ) : (
            <Square />
          )}
          {tool.title}
        </div>
      ))}
      {turn.files.map((file) => (
        <div className="agent-tool text-success" key={file}>
          <FileCheck2 />
          {file}
        </div>
      ))}
      {turn.response && <AgentMarkdown content={turn.response} streaming={streaming} notify={notify} />}
      {proposal && (
        <div className="agent-proposal-card">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-semibold text-accent">
              <SwatchBook size={14} aria-hidden="true" />
              Proposta de tokens pronta
            </span>
            <span className="font-mono text-[11px] text-muted">
              {proposal.mappings.length} vínculo{proposal.mappings.length === 1 ? "" : "s"}
            </span>
          </div>
          {proposal.summary && <p className="my-1.5 text-xs text-body">{proposal.summary}</p>}
          {proposal.targetFiles.length > 0 && (
            <div className="font-mono text-[11px] text-muted">
              Alvo: {proposal.targetFiles.join(", ")}
            </div>
          )}
          {onOpenTokens && (
            <button
              type="button"
              onClick={onOpenTokens}
              className="primary mt-2 min-h-7 px-2.5 py-1 text-[11px]"
            >
              <SwatchBook size={13} aria-hidden="true" />
              Revisar em Tokens
            </button>
          )}
        </div>
      )}
      {result?.comparison && (
        <div className="agent-turn-comparison">
          <ComparisonDetails comparison={result.comparison} />
        </div>
      )}
      {screenshot && (
        <button
          type="button"
          className="agent-capture-card"
          onClick={() =>
            onOpenPreview({
              kind: "capture",
              title: "Captura do Chrome",
              png: screenshot,
              width: result?.comparison?.final.width,
              height: result?.comparison?.final.height,
              screenshotPath: result?.screenshotPath,
              comparison: result?.comparison,
            })
          }
          title="Ampliar captura salva do Chrome"
        >
          <img alt="Captura do Chrome" src={screenshot} />
          <span className="agent-capture-meta">
            <Eye size={13} aria-hidden="true" />
            <span>Ampliar captura do Chrome</span>
            {result?.screenshotPath && (
              <span className="ml-auto truncate font-mono text-[10px] text-muted">
                {result.screenshotPath}
              </span>
            )}
          </span>
        </button>
      )}
      {!screenshot && htmlPreview && (
        <button
          type="button"
          className="my-2 border border-line bg-workspace"
          onClick={() =>
            onOpenPreview({
              kind: "capture",
              title: "Prévia HTML do simulador",
              html: htmlPreview,
            })
          }
        >
          <Eye size={14} aria-hidden="true" />
          Ver prévia HTML do simulador
        </button>
      )}
      {error && (
        <div role="alert" className="text-danger">
          {error} <button onClick={reuse}>Editar pedido</button>
        </div>
      )}
      {result?.stopReason === "empty_response" && (
        <div role="alert" className="my-2 text-warning">
          <p>
            {NO_ANSWER}
            {onContinue && " A sessão guarda o que ele já leu: continue para pedir a conclusão."}
          </p>
          {onContinue && <button type="button" className="primary" onClick={onContinue}>Continuar</button>}{" "}
          <button type="button" onClick={reuse}>Editar pedido</button>
        </div>
      )}
      {turn.mode === "code" && result?.checkpoint && <CheckpointCard point={result.checkpoint} />}
      {onCreateTask && (
        <button type="button" className="mb-2 border border-line" onClick={(event) => {
          // The form waits for a free focus, and the chat is only hidden.
          event.currentTarget.blur();
          onCreateTask();
        }}>
          <GitBranchPlus aria-hidden="true" />
          Criar tarefa com estas alterações
        </button>
      )}
      {result?.task && <RequestCommitCard commit={result.task} tasks={tasks} wait={undoWait} />}
      {suggested.length > 0 && <ContextSuggestions items={suggested} onAdd={tasks.addContext} onLast={onContextAdded} />}
      {result && (
        <small>
          {result.stopReason === "end_turn"
            ? result.activity.failedTools
              ? "Concluído com falhas em ferramentas"
              : "Concluído"
            : result.stopReason === "cancelled"
              ? "Cancelado"
              : result.stopReason === "empty_response"
                ? "Sem resposta"
              : "Interrompido · " + result.stopReason}
          {result.model && !turn.mock && <span> · Modelo ao enviar · {result.model}{result.thoughtLevel && ` · raciocínio ${result.thoughtLevel}`}</span>}
          {result.comparison && (
            <span className="block font-medium text-ink">
              Diferença visual{result.comparison.comparisonImage && " no início da página"} ·{" "}
              {visualChange(result.comparison)} · {result.comparison.checks} consultas MCP
            </span>
          )}
          {result.screenshotPath && (
            <span className="block break-all">Captura do Chrome salva em {result.screenshotPath}</span>
          )}
          {(result.inputTokens != null || result.outputTokens != null) && (
            <span className="block">
              {result.inputTokens?.toLocaleString("pt-BR") ?? "–"} tokens de entrada ·{" "}
              {result.outputTokens?.toLocaleString("pt-BR") ?? "–"} de saída
            </span>
          )}
          {!!result.appliedSkills?.length && (
            <span className="block">Skills no pedido · {result.appliedSkills.join(", ")}</span>
          )}
          {result.warnings.map((w) => (
            <span key={w} className="block text-warning">
              {w}
            </span>
          ))}
        </small>
      )}
    </article>
  );
}

export function AgentPanel({
  workspace,
  agent,
  tokensContext = false,
  colorReview,
  onCodeTask,
  docId,
  frame,
  selection,
  frameIr,
  prefill,
  prefillOptions,
  onClearPrefill,
  onSelect,
  onOpenSettings,
  onSelectRepo,
  onImplement,
  onMappings,
  onPlugins,
  usesShadcn = false,
  onOpenTokens,
  onClosePanel,
  headerStart,
  agentPicker,
  timeline,
  onBrowse,
  pickedLayer = null,
  onScreenAttached,
  tasks,
  undoWait,
  onCreateTask,
  braidMcp = true,
  defaultsRevision = 0,
  busyElsewhere,
  blocked = "",
  browserOpen,
  visible,
  notify,
}: Props) {
  const {
    mode,
    turns,
    session,
    permissions,
    questions,
    asks,
    queue,
    logs,
    phase,
    thinking,
    startedAt,
    busy,
    history,
    historyLoading,
    activeChatId,
    activeChatTitle,
    needsHistoryContext,
  } = agent;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [reading, setReading] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const locked = busy || busyElsewhere || preparing;
  /** Why the backend would refuse a connection now. Empty when it would not. */
  const wait = locked ? "Aguarde o agente terminar." : blocked;
  const { acpConfig: config, documents, targetRepoPath } = workspace;
  const ds = workspace.designSystems.find((d) => d.id === workspace.activeDesignSystemId);
  const mock = session.connected ? session.isMock : config.useMockAgent;
  const permissionInfo = permissionSettings(config);
  const permission = permissionInfo.permissionMode;
  const permissionsMeta = permissionModesFor(permissionInfo.provider);
  const agentName = agentDisplayName(config, session);
  const mcp = !agent.access.disableMcp && (session.connected ? session.mcpAttached : braidMcp);
  const design = mode !== "code";
  // Without the attachment: a folder that opens again has its files as other documents.
  const kept = agent.unsent.get(targetRepoPath ?? "");
  const [draft, setDraft] = useState(kept?.text ?? "");
  // The layer that the person chose to send. The app always selects one by itself, which is not a choice.
  const [chosenLayer, setChosenLayer] = useState<string | null>(null);
  // In Designer, picking a layer on the Canvas is a choice too, until the person unticks one.
  const [detached, setDetached] = useState(false);
  // What a text prepared by the app asks for, until it is sent or its draft is discarded.
  const [appAttach, setAppAttach] = useState<{ attach: boolean; layer: string | null } | null>(null);
  const [pendingTaskKind, setPendingTaskKind] = useState<AgentTaskKind>(kept?.taskKind ?? "general");
  const [images, setImages] = useState<PromptImage[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  // Before the connection nobody knows, and the request that cannot go tells why.
  const takesImages = !session.connected || session.details.capabilities.includes("promptCapabilities.image");
  useEffect(() => {
    // Nothing was written here yet, so there is nothing to keep. An erased text is kept.
    if (!targetRepoPath || (!draft && !agent.unsent.has(targetRepoPath))) return;
    // A comparison cannot go without its layer, which does not come back.
    agent.unsent.set(targetRepoPath, { text: draft, taskKind: pendingTaskKind === "design_diff" ? "general" : pendingTaskKind });
  }, [draft, pendingTaskKind]);
  // Reading the repository for tokens does not edit the Canvas, so it needs no live MCP.
  const lacksMcp = (kind: AgentTaskKind) =>
    design && !agent.access.readOnly && kind !== "tokens_suggest" && (!mcp || (session.connected && !session.mcpLive));
  const needsMcp = lacksMcp(pendingTaskKind);
  const [previewModal, setPreviewModal] = useState<PreviewModalPayload | null>(null);
  const [tab, setTab] = useState<"chat" | "history" | "skills" | "logs" | "session">("chat");
  const [skills, setSkills] = useState<ProjectSkill[]>([]);
  const [skillsError, setSkillsError] = useState("");
  const [childIr, setChildIr] = useState<DesignIRDocument | null>(null);
  const [presets, setPresets] = useState(false);
  const reachHint = useId();
  const header = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const scrollTop = useRef(0);
  const node = selection ?? frame;
  const libraryDoc = (id: string | null) => documents.some((doc) => doc.id === id && doc.role === "design_system");
  const library = !design && libraryDoc(docId);
  const layerKey = docId && node ? `${docId}/${node.id}` : null;
  const ticked = layerKey !== null && (chosenLayer === layerKey || (!timeline && design && !detached && pickedLayer === layerKey));
  // An attachment holds only for the layer it was asked about.
  const attach = appAttach && (!appAttach.attach || appAttach.layer === layerKey) ? appAttach.attach : ticked;
  const duplicate = attach && attachments.some(({ source }) =>
    source.kind === "layer" && source.docId === docId && source.nodeId === node?.id);
  const sendBlock = blocked || (reading ? "Aguarde a leitura dos anexos." : "") ||
    (duplicate ? "A camada também está anexada como versão. Remova um dos dois contextos." : "") ||
    (pendingTaskKind === "design_diff" && !attach
    ? "Selecione a camada original ou volte ao modo geral para enviar."
    : "");
  /** The choice of the person, which ends the one of the app. */
  function setAttach(value: boolean, doc = docId, layer = node?.id) {
    setAppAttach(null);
    setChosenLayer(value ? `${doc}/${layer}` : null);
    setDetached(!value);
  }
  const prototyped = useMemo(
    () => !design && documents.some((doc) => doc.id === docId && hasPrototype(doc)),
    [design, documents, docId],
  );
  const docImages = useMemo(
    () => documents.find((doc) => doc.id === docId)?.images,
    [documents, docId],
  );
  const target = useMemo(
    () => (node && docId ? { docId, nodeId: node.id, name: node.name } : null),
    [docId, node],
  );
  const local = node?.id !== frame?.id;
  const ir = local ? childIr : frameIr;
  const audit = ir?.audit;
  // A single layer, such as a background, is not worth a request of its own.
  const parts = ir?.sections?.filter((section) => section.layers > 1) ?? [];
  const largeScreen = !design && !tokensContext && attach && ir?.frameId === node?.id && parts.length > 1 ? parts : null;
  const [context, setContext] = useState(false);
  const last = turns.at(-1);
  const taskContext = tasks.current?.context ?? [];
  // A task takes everything that is changed in the folder, and not only what one request did.
  const lastChange = onCreateTask && turns.filter((turn) => turn.result?.checkpoint?.files.length).at(-1);

  useEffect(() => {
    let active = true;
    setChildIr(null);
    if (visible && local && docId && node) {
      void api
        .getFrameIr(docId, node.id)
        .then((ir) => {
          if (active) setChildIr(ir);
        })
        .catch((e) => notify(String(e)));
    }
    return () => {
      active = false;
    };
  }, [node, docId, local, workspace.codeConnect, notify, visible]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void api
      .listSkills()
      .then((s) => {
        if (active) {
          setSkills(s);
          setSkillsError("");
        }
      })
      .catch((e) => {
        if (active) setSkillsError(String(e));
      });
    return () => {
      active = false;
    };
  }, [last?.result, tab, targetRepoPath, workspace.activeDesignSystemId, visible]);

  // Before the browser reports an earlier scroll, which would look like the person leaving the end.
  useLayoutEffect(() => {
    if (visible && stream.current) {
      const log = stream.current;
      log.scrollTop = !turns.length ? 0 : follow.current ? log.scrollHeight : scrollTop.current;
    }
    // The card of a request grows when the task is read again.
  }, [turns, tab, permissions, questions, visible, tasks.current]);

  const started = turns.length > 0;
  useEffect(() => {
    const log = stream.current;
    if (!log || !started) return;
    // What opens below the chat, such as the other options of a permission, takes its space without a render.
    const resize = new ResizeObserver(() => {
      if (follow.current) log.scrollTop = log.scrollHeight;
    });
    resize.observe(log);
    return () => resize.disconnect();
  }, [tab, started]);

  function edit(text: string, taskKind: AgentTaskKind = "general", caret?: "end", attachment?: boolean) {
    // Every new text replaces the draft, and with it what the previous one asked for.
    setAppAttach(attachment === undefined ? null : { attach: attachment, layer: layerKey });
    // The person asked for it with an action about this screen, such as **Implementar**.
    if (attachment && (!library || taskKind === "design_diff")) setChosenLayer(layerKey);
    setPendingTaskKind(taskKind);
    show(text, caret);
  }
  function show(text: string, caret?: "end") {
    setTab("chat");
    setPresets(false);
    setContext(false);
    setDraft(text);
    requestAnimationFrame(() => {
      input.current?.focus();
      if (caret === "end") {
        input.current?.setSelectionRange(text.length, text.length);
      } else if (input.current && input.current.scrollHeight > input.current.clientHeight) {
        input.current.setSelectionRange(0, 0);
      }
    });
  }
  /** The last text that went after the one in the field. */
  const appended = useRef("");
  useEffect(() => {
    // An empty text only takes the person to the field.
    if (prefill != null) {
      const earlier = [prefill, appended.current].find((text) => text && draft.includes(text));
      if (prefillOptions?.append) appended.current = prefill;
      if (prefillOptions?.append && draft.trim()) {
        show(earlier ? draft.replace(earlier, () => prefill) : `${draft.trimEnd()}\n\n${prefill}`, "end");
      } else {
        // Without a choice of its own, a text follows what the person ticked.
        edit(prefill, prefillOptions?.taskKind ?? "general", undefined, prefillOptions?.attach);
      }
      onClearPrefill?.();
    }
  }, [prefill, prefillOptions, onClearPrefill]);
  // Something else can start while the choice is saved, and a new session would end it.
  const reconnection = agent.reconnection?.state;
  useEffect(() => {
    if (reconnection === "waiting" && !wait) void agent.startReconnection();
  }, [reconnection, wait]);
  useEffect(() => {
    if (asks) setTab("chat");
  }, [permissions, questions]);
  useEffect(() => {
    const next = queue[0];
    if (!next || agent.queuePaused || agent.needsVerification || wait || reconnection === "waiting" || reconnection === "connecting" || lacksMcp(next.taskKind)) return;
    follow.current = true;
    void sendNext(next);
  });

  async function updateSkills(action: Promise<ProjectSkill[]>) {
    try {
      setSkills(await action);
      setSkillsError("");
    } catch (e) {
      notify(String(e));
    }
  }

  async function handleNewChat() {
    if (locked) return;
    if (turns.length || activeChatId) {
      await agent.startNewChat();
    }
    setAttachments([]);
    unloadQueue();
    follow.current = true;
    setPendingTaskKind("general");
    setPresets(false);
    setContext(false);
    returnToChat();
  }

  /** What waits is about the conversation that the person leaves, so it goes back to them. */
  function unloadQueue() {
    const items = agent.takeQueue();
    if (!items.length) return;
    setDraft((text) => joinTexts(text, ...items.map((item) => item.text)));
    setImages((current) => [...current, ...items.flatMap((item) => item.images)]);
    setAttachments((current) => items.flatMap((item) => item.attachments).reduce(addContext, current));
  }

  async function handleSelectChat(chatId: string) {
    const another = chatId !== activeChatId;
    const ok = await agent.selectChat(chatId);
    if (ok) {
      setAttachments([]);
      if (another) unloadQueue();
      follow.current = true;
      setPresets(false);
      setContext(false);
      setTab("chat");
    }
  }

  function referenceFor(kind: AgentTaskKind) {
    const visual = kind === "general" || kind === "design_diff" || kind === "multi_pass";
    if (design || !visual || !browserOpen || !docId || library || !node || !selectionSize(node)) return undefined;
    return makeReference(docId, node, docImages);
  }

  function continueTurn(turn: Turn) {
    const kind = turn.taskKind ?? "general";
    if (locked || blocked || lacksMcp(kind)) return;
    const selected = target && turn.target?.docId === target.docId && turn.target.nodeId === target.nodeId;
    try {
      const reference = selected ? referenceFor(kind) : undefined;
      follow.current = true;
      // The same kind of request, so that a token task still gets its data and completes its answer.
      void agent.send(CONTINUE_REQUEST, turn.target, mock, reference, kind);
    } catch (error) {
      notify(String(error));
    }
  }

  // A read started in a previous folder, chat or panel must never complete in its replacement.
  const generation = useRef(0);
  useLayoutEffect(() => {
    setReading(0);
    setPreparing(false);
    return () => { generation.current++; };
  }, [mode, targetRepoPath, activeChatId, visible]);
  useLayoutEffect(() => setAttachments([]), [mode, targetRepoPath]);

  async function addAttachment(source: ContextSource) {
    if (!visible || preparing) return;
    const sameTarget = source.kind === "layer" && source.docId === docId && source.nodeId === node?.id;
    if (sameTarget && pendingTaskKind === "design_diff") {
      notify("A comparação já usa a camada original.");
      return;
    }
    const start = generation.current;
    setReading(count => count + 1);
    try {
      const item = await captureContext(source, workspace, api.readRepositoryFile);
      if (generation.current !== start) return;
      if (sameTarget && attach) setAttach(false);
      setAttachments(items => addContext(items, item));
      returnToChat();
    } catch (error) {
      if (generation.current === start) notify(String(error));
    } finally {
      if (generation.current === start) setReading(count => count - 1);
    }
  }

  const onAttach = useEffectEvent((event: Event) => {
    void addAttachment((event as CustomEvent<ContextSource>).detail);
  });
  useEffect(() => {
    if (!visible) return;
    window.addEventListener("braid:attach-context", onAttach);
    return () => window.removeEventListener("braid:attach-context", onAttach);
  }, [visible]);

  // Nothing that goes with the draft can be left behind: only its text reaches the request in progress.
  const canSteer = !!session.steering && phase === "working" && !images.length && !attachments.length && pendingTaskKind === "general" &&
    (!attach || !target || (last?.target?.docId === target.docId && last.target.nodeId === target.nodeId));
  const canSend = !!draft.trim() && !sendBlock && !needsMcp && !preparing && (busy || !locked);

  function clearDraft() {
    setPresets(false);
    setContext(false);
    setPendingTaskKind("general");
    setDraft("");
    setImages([]);
    setAttachments([]);
    setAppAttach(null);
  }

  /** While the agent works, the draft goes to the request in progress or to the queue. */
  async function send(later = false) {
    if (!canSend) return;
    const start = generation.current;
    const text = draft.trim();
    const confirms = agent.access.confirm && !agent.access.readOnly && pendingTaskKind !== "tokens_suggest";
    const kind: AgentTaskKind = pendingTaskKind === "multi_pass" && !tokensContext ? "multi_pass"
      : (design && pendingTaskKind !== "tokens_suggest") || pendingTaskKind === "multi_pass" ? "general" : pendingTaskKind;
    let reference;
    try {
      reference = attach ? referenceFor(pendingTaskKind) : undefined;
    } catch (error) {
      return notify(String(error));
    }
    const item = { text, target: attach ? target : null, reference, taskKind: kind, images, attachments };
    follow.current = true;
    if (busy && canSteer && !later) {
      clearDraft();
      if (await agent.steer(text)) return;
      if (!confirms || await agent.confirmSend()) agent.enqueue(item);
      else setDraft((current) => joinTexts(text, current));
      return;
    }
    let prepared: Prepared = { request: text };
    try {
      if (confirms) {
        setPreparing(true);
        if (!await agent.confirmSend() || generation.current !== start) return;
      }
      // One of the queue is read when its turn comes.
      if (!busy && attachments.length) {
        setPreparing(true);
        prepared = await prepareContext(text, attachments, workspace, api.readRepositoryFile);
        if (generation.current !== start) return;
      }
    } catch (error) {
      if (generation.current === start) notify(String(error));
      return;
    } finally {
      if (generation.current === start) setPreparing(false);
    }
    clearDraft();
    if (busy) return agent.enqueue(item);
    void agent.send(prepared.request, item.target, mock, reference, kind, { privateContext: prepared.privateContext, images, confirmed: true });
  }

  /** The person may have asked for what the attachments have now, and not when they were chosen. */
  async function sendNext(item: QueuedRequest) {
    if (!item.attachments.length) return agent.sendNext(item, mock, { request: item.text });
    const start = generation.current;
    setPreparing(true);
    try {
      const prepared = await prepareContext(item.text, item.attachments, workspace, api.readRepositoryFile);
      if (generation.current === start) agent.sendNext(item, mock, prepared);
    } catch (error) {
      if (generation.current !== start) return;
      notify(String(error));
      agent.pauseQueue();
    } finally {
      if (generation.current === start) setPreparing(false);
    }
  }

  function editQueued(item: QueuedRequest) {
    agent.unqueue(item.id);
    setPendingTaskKind(item.taskKind);
    if (item.target) {
      const { docId: doc, nodeId } = item.target;
      if (doc !== docId || nodeId !== node?.id) onSelect(doc, nodeId);
      setAttach(true, doc, nodeId);
    }
    setImages((current) => [...current, ...item.images]);
    setAttachments((current) => item.attachments.reduce(addContext, current));
    show(joinTexts(draft, item.text), "end");
  }

  async function attachImages(files: File[]) {
    try {
      if (!takesImages) throw new Error("Este agente não recebe imagens.");
      const next = await addImages(images, files);
      setImages(next);
    } catch (error) {
      notify(plainError(error));
    }
  }

  const tokenChoices = useMemo(() => {
    const dsName = ds?.name ?? "o Design System ativo";
    const list: {
      Icon: typeof WandSparkles;
      name: string;
      text: string;
      attach: boolean;
      taskKind: AgentTaskKind;
      writes?: boolean;
    }[] = [
      {
        Icon: WandSparkles,
        name: "Analisar e sugerir mapeamento (somente leitura)",
        text: `Analise os tokens do Figma e o repositório atual para ${dsName} sem editar arquivos. Identifique os arquivos reais de estilo/tema, a estratégia de modos e proponha os mapeamentos entre os tokens do Figma e o Design System.`,
        attach: false,
        taskKind: "tokens_suggest",
      },
      {
        Icon: SwatchBook,
        name: "Configurar tokens no repositório (em Tarefas)",
        writes: true,
        text: `Configure os tokens do Figma nos arquivos reais de estilo/tema do repositório para o Design System ${dsName}, respeitando a stack e os modos do projeto. Preserve a compatibilidade do app e devolva a proposta estruturada atualizada ao final.`,
        attach: false,
        taskKind: "tokens_configure",
      },
    ];
    if (node && colorReview) {
      list.push({
        Icon: Layers,
        name: "Revisar cores sem token no frame (em Tarefas)",
        writes: true,
        text: colorReview,
        attach: true,
        taskKind: "general",
      });
    }
    return list;
  }, [ds?.name, node, colorReview]);

  // The library is not a screen, even when one of its layers goes with the request.
  const screenAttached = attach && !!target && !libraryDoc(docId);
  const screenTicked = ticked && !!target && !libraryDoc(docId);
  // Also the values of a new mount, which starts with nothing chosen.
  useEffect(() => onScreenAttached?.(screenAttached, screenTicked), [screenAttached, screenTicked, onScreenAttached]);
  // Without a screen of the Canvas, Tarefas starts from the app instead of the design.
  const fromApp = !design && !turns.length && !screenAttached;
  const choices = mode === "presentation" ? (node ? presentationSuggestions : [presentationSuggestions[0]]) : design
    ? node
      ? designSuggestions
      : [designSuggestions[0]]
    : node && !library
      ? suggestions
      : ([
          [
            CodeXml,
            "Explorar projeto",
            "Examine a estrutura do repositório, identifique as rotas e explique como iniciar o site localmente. Não edite arquivos.",
          ],
          [
            Link2,
            "Revisar mapeamentos",
            "Confira os imports do Code Connect do Design System ativo no projeto e indique vínculos que precisam de revisão. Não edite arquivos.",
          ],
        ] as const);
  const quickActions = (
    <div className="agent-suggestions">
      {fromApp
        ? [...appSuggestions, ...(node && !library ? [suggestions[0]] : [])].map(([Icon, name, text]) => (
            <button
              key={name}
              onClick={() => {
                if (name !== suggestions[0][1]) return edit(text, "general", "end");
                setAttach(true);
                edit(text);
              }}
            >
              <Icon />
              {name}
              <ArrowUpRight />
            </button>
          ))
        : tokensContext
        ? tokenChoices.map(({ Icon, name, text, attach: attachOpt, taskKind, writes }) => (
            <button
              key={name}
              onClick={() => {
                if (writes) {
                  setPresets(false);
                  onCodeTask?.(text, { attach: attachOpt, taskKind });
                  return;
                }
                edit(text, taskKind, undefined, attachOpt);
              }}
            >
              <Icon />
              {name}
              <ArrowUpRight />
            </button>
          ))
        : choices.map(([Icon, name, text]) => (
            <button
              key={name}
              onClick={() => {
                // The others are about the selection. A new screen does not need it.
                if (node && !library && name !== designSuggestions[0][1] && name !== presentationSuggestions[0][1]) setAttach(true);
                edit(text);
              }}
            >
              <Icon />
              {name}
              <ArrowUpRight />
            </button>
          ))}
      {!tokensContext && !fromApp && !library && (
        <button onClick={() => {
          if (!design) setAttach(true);
          edit(draft.trim() || (mode === "presentation" ? "Crie uma apresentação sobre " : design ? "Crie uma tela com Auto Layout e componentes do Design System para " : "Implemente a seleção em blocos reutilizáveis e confira o resultado visual."), "multi_pass");
        }}>
          <WandSparkles />{design ? "Criar em três etapas" : "Implementar em três etapas"}<ArrowUpRight />
        </button>
      )}
      {!tokensContext && onBrowse && (
        <button onClick={onBrowse}>
          <ScanEye />
          {browserOpen ? "Inspecionar e corrigir" : "Abrir site local"}
          <ArrowUpRight />
        </button>
      )}
    </div>
  );

  function returnToChat() {
    setTab("chat");
    requestAnimationFrame(() => input.current?.focus());
  }

  /** The message is only on the screen with the conversation. The other pages have the button that opened them. */
  function focusPage() {
    (input.current ?? header.current?.querySelector<HTMLElement>('[aria-pressed="true"]'))?.focus();
  }

  const chatTurns = !timeline ? turns : last?.sentAt && (agent.activeTurnId === last.id || !needsHistoryContext) && last.id === timeline.at(-1)?.id ? [last] : [];
  function renderTurn(turn: Turn) {
    if (turn.mode !== mode) {
      return <OtherTurn key={turn.id} turn={turn} recipient={agentLabel(mode)} notify={notify} />;
    }
    return (
      <TurnMessage
        key={turn.id}
        name={agentName}
        turn={turn}
        workspace={workspace}
        tasks={tasks}
        undoWait={undoWait}
        onCreateTask={turn === lastChange ? onCreateTask : undefined}
        onContextAdded={() => input.current?.focus()}
        streaming={busy && turn.id === last?.id && !turn.result && !turn.error}
        notify={notify}
        onOpenPreview={setPreviewModal}
        onOpenTokens={onOpenTokens}
        edit={(text, taskKind) => {
          if (locked) return;
          if (taskKind === "design_diff") {
            setChosenLayer(turn.target ? `${turn.target.docId}/${turn.target.nodeId}` : null);
          }
          edit(text, taskKind);
        }}
        onContinue={
          turn.id === last?.id && !locked && !blocked && !lacksMcp(turn.taskKind ?? "general") &&
          (session.connected || needsHistoryContext)
            ? () => continueTurn(turn)
            : undefined
        }
      />
    );
  }

  const requestedModel = launchOptions(config).model;
  const model = session.connected
    ? modelWithLevel(session) ?? "Modelo não informado"
    : requestedModel ? `Solicitado · ${requestedModel}` : null;
  const usage = contextWindow(session)?.percent;
  const area = mode === "presentation" ? "Apresentação" : design ? "Designer" : "Tarefas";
  const asksForAccount = agent.needsSignIn && asksForCodexAccount(config);
  const asksForDevin = agent.devinRefusals > 0 && runsDevinRepository(config);
  return (
    <section
      className="agent-root agent-chat"
      aria-label={`Chat de ${area}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || tab === "chat" || event.defaultPrevented) return;
        event.stopPropagation();
        returnToChat();
      }}
    >
      <header ref={header} className="agent-header" aria-label={`Conversas de ${area}`}>
        {headerStart}
        {timeline ? <>
          <button title="Histórico da tarefa" aria-pressed={tab === "history"} onClick={() => setTab("history")}>
            <History />Histórico
          </button>
          <button title="Chat da tarefa" aria-pressed={tab === "chat"} onClick={returnToChat}>
            <MessageSquare />Chat
          </button>
        </> : <>
          <button
            className="chat-history-toggle"
            aria-pressed={tab === "history"}
            title={`Histórico de chats de ${area}`}
            aria-label={`Histórico de chats de ${area}${activeChatTitle ? ", " + activeChatTitle : ""}`}
            onClick={() => setTab(tab === "history" ? "chat" : "history")}
          >
            <History />
            <span className="truncate" title={activeChatTitle || undefined}>{activeChatTitle || "Histórico"}</span>
            <ChevronDown />
          </button>
          <button
            className="chat-new-btn"
            disabled={locked || (!turns.length && !activeChatId && tab === "chat")}
            title="Novo chat"
            aria-label="Novo chat"
            onClick={() => void handleNewChat()}
          >
            <MessageSquarePlus />
            <span>Novo chat</span>
          </button>
        </>}
        <span className="mx-1 h-4 w-px bg-line" />
        <button
          title={session.connected ? "Desconectar agente" : "Conectar agente"}
          disabled={locked}
          onClick={agent.toggleConnection}
        >
          {session.connected ? <Unplug className="text-success" /> : <Plug />}
        </button>
        <button
          title="Ver detalhes da sessão ACP"
          aria-label="Sessão ACP"
          aria-pressed={tab === "session"}
          onClick={() => setTab(tab === "session" ? "chat" : "session")}
        >
          <Cpu />
          {usage != null && <span title="Contexto utilizado">{usage}%</span>}
        </button>
        <button
          title="Eventos ACP"
          aria-pressed={tab === "logs"}
          onClick={() => setTab(tab === "logs" ? "chat" : "logs")}
        >
          <Terminal />
        </button>
        <button
          title={`Skills do projeto · ${skills.filter((s) => s.enabled).length} ativas`}
          aria-pressed={tab === "skills"}
          onClick={() => setTab(tab === "skills" ? "chat" : "skills")}
        >
          <BookOpen />
        </button>
        {onClosePanel && (
          <button title="Ocultar painel do agente" onClick={onClosePanel}>
            <X />
          </button>
        )}
      </header>
      {tokensContext && (
        <div
          role="note"
          className="flex shrink-0 items-center gap-1.5 border-b border-line bg-selected/60 px-3 py-1.5 text-[11px] font-medium text-accent"
        >
          <CodeXml className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">Designer · repositório somente para leitura</span>
        </div>
      )}
      {/* Outside the pages of the chat: opening another one must not end the wait. */}
      {asksForAccount && (
        <CodexSignIn className="shrink-0 border-b border-line px-4 py-3"
          onSignedIn={agent.connectAfterSignIn} onDismiss={agent.dismissSignIn} />
      )}
      {asksForDevin && (
        <DevinRepositoryNotice key={agent.devinRefusals} className="min-h-0 border-b border-line px-4 py-3"
          onAccepted={agent.connectAfterDevin} onDismiss={agent.dismissDevin} />
      )}
      {!design && onPlugins && targetRepoPath && !refusesItems(config) && (
        <ToolkitNotice key={JSON.stringify([ds?.id, config.provider, config.binary, config.args])} agent={agent} config={config}
          usesShadcn={usesShadcn} visible={visible} defaultsRevision={defaultsRevision} wait={wait} covered={asksForAccount || asksForDevin}
          onPlugins={onPlugins} onLeave={focusPage} />
      )}
      {tab === "history" && timeline ? (
        <div className="agent-stream braid-scroll" aria-label="Histórico da tarefa">
          {timeline.length ? timeline.map(renderTurn) : <p className="py-4 text-muted">Ainda não há mensagens nesta tarefa.</p>}
        </div>
      ) : tab === "history" ? (
        <ChatHistoryView
          mode={mode}
          history={history}
          loading={historyLoading}
          activeChatId={activeChatId}
          locked={locked}
          onSelect={(id) => void handleSelectChat(id)}
          onRename={agent.renameChat}
          onDelete={agent.deleteChat}
          onClose={returnToChat}
        />
      ) : tab !== "chat" ? (
        <div className="braid-scroll flex-1 overflow-auto p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2>
              {tab === "skills" ? "Skills do projeto" : tab === "session" ? "Sessão ACP" : "Eventos ACP"}
            </h2>
            <button onClick={returnToChat} title="Voltar à conversa">
              <X />
            </button>
          </div>
          {tab === "session" ? (
            <SessionPanel
              session={session}
              config={config}
              mcp={mcp}
              busy={locked}
              connect={agent.toggleConnection}
              settings={onOpenSettings}
              setConfigOption={agent.setConfigOption}
              projectSkills={skillsError ? null : skills.filter((s) => s.enabled).map((s) => s.title)}
            />
          ) : tab === "skills" ? (
            <>
              <p className="mb-5 text-muted">
                {ds?.name} · {targetRepoPath?.split("/").pop()}
              </p>
              <p>
                Execuções reais com ferramentas ou arquivos e sem falhas reforçam verificações da
                auditoria. Revisões feitas no modo comparação do App ficam salvas de imediato.
              </p>
              <p className="mt-3 text-muted">
                Só contagens e preferências ficam no computador. Desative para impedir o uso. Uma skill
                excluída pode ser aprendida novamente.
              </p>
              {skillsError && <p role="alert">{skillsError}</p>}
              {!skills.length && <p className="mt-6">Nenhuma skill registrada neste contexto.</p>}
              {skills.map((skill) => (
                <div key={skill.id} className="agent-rule">
                  <div className="flex items-center gap-2">
                    <label className="flex flex-1 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={skill.enabled}
                        disabled={locked}
                        onChange={() => updateSkills(api.setSkillEnabled(skill.id, !skill.enabled))}
                      />
                      {skill.title}
                    </label>
                    <button
                      title={"Excluir " + skill.title}
                      disabled={locked}
                      onClick={() => updateSkills(api.removeSkill(skill.id))}
                    >
                      <Trash2 />
                    </button>
                  </div>
                  <p>{skill.instruction}</p>
                  <small>
                    {skill.reason} · {skill.runs} {skill.source === "audit" ? "execuções" : "revisões"} ·{" "}
                    {new Date(skill.lastSeen).toLocaleDateString("pt-BR")}
                  </small>
                </div>
              ))}
            </>
          ) : logs.length ? (
            logs.map((log, i) => (
              <div className="agent-rule" key={i}>
                <small>{log.direction}</small>
                <code>{log.payload}</code>
              </div>
            ))
          ) : (
            <p className="text-muted">Conecte o agente para acompanhar a sessão.</p>
          )}
        </div>
      ) : (
        <>
          <div
            ref={stream}
            className="agent-stream braid-scroll"
            role="log"
            onScroll={(e) => {
              const el = e.currentTarget;
              if (!turns.length) return;
              scrollTop.current = el.scrollTop;
              follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 50;
            }}
          >
            {chatTurns.length ? (
              chatTurns.map(renderTurn)
            ) : timeline ? null : (
              <div className="agent-welcome">
                <svg className="agent-mark" viewBox="0 0 68 56" fill="none" aria-hidden="true">
                  <g stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
                    <path d="M4 12h47v34H4z" strokeDasharray="3 3" opacity=".5" />
                    <rect x="14" y="5" width="44" height="33" fill="var(--color-selected)" />
                    <path d="M11 2h6v6h-6zm44 0h6v6h-6zM11 35h6v6h-6z" fill="var(--color-panel)" />
                    <path d="m49 30 17 9-7 2 4 8-4 2-4-8-5 5z" fill="currentColor" />
                  </g>
                  {tokensContext ? (
                    <SwatchBook x="26" y="11" size={20} />
                  ) : design ? (
                    <Paintbrush x="26" y="11" size={20} />
                  ) : (
                    <CodeXml x="26" y="11" size={20} />
                  )}
                </svg>
                <h2>
                  {tokensContext
                    ? "Configure tokens com o agente"
                    : mode === "presentation" ? "Crie uma apresentação"
                    : design
                      ? "Crie e edite no Canvas"
                      : browserOpen
                        ? "Revise o site em execução"
                        : screenAttached
                          ? "Do Figma para o projeto"
                          : "Explore o projeto"}
                </h2>
                <p>
                  {tokensContext ? (
                    <>
                      {agentName} analisa o repositório via ACP e sugere os vínculos dos tokens do Figma para{" "}
                      <strong>{ds?.name ?? "o Design System ativo"}</strong>. Para gravar no projeto, use{" "}
                      <strong>Configurar tokens no repositório (em Tarefas)</strong>, que leva o pedido ao chat de Tarefas.
                    </>
                  ) : mode === "presentation" ? (
                    "Descreva o tema, o público e quantos slides deseja."
                  ) : design ? (
                    mock ? (
                      "O simulador cria um frame de exemplo com o tema ativo. Você pode editá-lo e salvar o .fig."
                    ) : node && !attach ? (
                      <>
                        Selecione uma camada no Canvas para pedir ajustes ou descreva uma tela com{" "}
                        {ds?.name ?? "o Design System ativo"}.
                      </>
                    ) : node ? (
                      <>
                        Peça ajustes em <strong>{node.name}</strong> ou crie uma tela com{" "}
                        {ds?.name ?? "o Design System ativo"}.
                      </>
                    ) : (
                      "Descreva uma tela para criar um frame editável neste projeto."
                    )
                  ) : mock ? (
                    "O simulador gera uma prévia de exemplo. Para inspecionar o site com DevTools, conecte um agente local."
                  ) : browserOpen ? (
                    "Peça ao agente para conferir o layout, o console e as requisições na página aberta."
                  ) : !screenAttached ? (
                    "Consulte os arquivos do repositório, configure tokens ou abra o site para revisar a implementação."
                  ) : (
                    <>
                      Use os componentes de {ds?.name ?? "seu Design System"}, os tokens configurados e os
                      vínculos do Code Connect para implementar a seleção.
                    </>
                  )}
                </p>
                {!presets && quickActions}
                {!presets && history.length > 0 && (
                  <div className="chat-recent-box">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-muted">
                        Conversas recentes ({area})
                      </span>
                      {history.length > 3 && (
                        <button
                          type="button"
                          className="min-h-6 px-1.5 py-0.5 text-[11px] text-accent"
                          onClick={() => setTab("history")}
                        >
                          Ver todas ({history.length})
                        </button>
                      )}
                    </div>
                    <div className="mt-1.5 space-y-1">
                      {history.slice(0, 3).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          disabled={locked}
                          className="chat-recent-item"
                          onClick={() => void handleSelectChat(item.id)}
                        >
                          <History size={13} className="shrink-0 text-muted" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate text-left">{item.title}</span>
                          <span className="shrink-0 text-[10px] text-muted">
                            {item.turnCount} {item.turnCount === 1 ? "turno" : "turnos"}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {needsHistoryContext && !timeline && turns.length > 0 && !busy && (
              <p className="chat-reopened-note" role="status">
                {agent.resumable
                  ? "Conversa recuperada do histórico · Ao enviar, o agente retoma a sessão dela ou, se não puder, recebe o resumo das mensagens anteriores."
                  : "Conversa recuperada do histórico · Ao enviar, o agente inicia uma nova sessão com o resumo das mensagens anteriores."}
              </p>
            )}
            {busy && (
              <div className="agent-tool">
                <LoaderCircle className="animate-spin" />
                <span role="status">{permissions.length
                  ? "Aguardando permissão"
                  : questions.length
                  ? "Aguardando sua resposta"
                  : phase === "connecting"
                    ? "Conectando…"
                    : phase === "installing"
                      ? `Instalando o ${agentName}. Pode levar alguns minutos…`
                    : phase === "cancelling"
                      ? "Cancelando…"
                      : thinking
                        ? "Pensando…"
                        : "Em execução…"}</span>
                {startedAt != null && <Elapsed since={startedAt} title={phase === "installing" ? "Tempo de instalação" : "Tempo desde o envio"} />}
              </div>
            )}
          </div>
          {asks > 0 && (
            <div role="alert" className="agent-permissions braid-scroll space-y-4">
              {permissions.map(permissionCard).map(({ permission: p, details }) => (
                <section key={p.request_id}>
                  <strong className="flex items-center gap-2">
                    <ShieldAlert />
                    {p.title}
                  </strong>
                  {details.map((text) => (
                    <pre
                      key={text}
                      role="group"
                      aria-label="Detalhes do pedido"
                      tabIndex={0}
                      className="my-2 max-h-24 overflow-auto text-xs whitespace-pre-wrap wrap-anywhere"
                    >
                      {text}
                    </pre>
                  ))}
                  <PermissionActions
                    permission={p}
                    respond={(optionId) => agent.respond(p.request_id, optionId)}
                  />
                </section>
              ))}
              {questions.map((question) => (
                <QuestionCard
                  key={question.request_id}
                  question={question}
                  answer={(value) => agent.answer(question.request_id, value)}
                />
              ))}
            </div>
          )}
          <div className="agent-compose">
            {presets && quickActions}
            {!tokensContext && taskContext.length > 0 && (
              <div role="group" aria-label="Contexto da tarefa" className="braid-scroll mb-1 flex max-h-15 flex-wrap gap-1 overflow-y-auto">
                {taskContext.map((item) => {
                  const doc = documents.find((doc) => doc.filePath && targetRepoPath && fileIn(targetRepoPath, doc.filePath) === item.file);
                  const lost = !doc ? `${item.file} não está aberto.`
                    : findLayer(documents, doc.id, item.nodeId) ? "" : `Esta camada não existe mais em ${item.file}.`;
                  const reason = lost || (locked ? wait : pendingTaskKind === "design_diff" ? "Volte ao modo geral para trocar o contexto." : "");
                  const chosen = attach && doc?.id === docId && node?.id === item.nodeId;
                  return (
                    <button key={`${item.file}/${item.nodeId}`} type="button" className="task-context" aria-pressed={chosen}
                      disabled={!!reason}
                      title={reason || `${chosen ? "Retirar do" : "Anexar ao"} próximo pedido · ${item.file}`}
                      onClick={() => {
                        if (!doc || chosen) return setAttach(false);
                        if (doc.id !== docId || item.nodeId !== node?.id) onSelect(doc.id, item.nodeId);
                        setAttach(true, doc.id, item.nodeId);
                      }}>
                      <span className="truncate">{item.name}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className={`agent-context ${prototyped ? "flex-wrap" : ""}`}>
              <ContextPicker
                documents={documents}
                sets={workspace.componentSets}
                docId={docId}
                frame={frame}
                selection={node}
                disabled={busyElsewhere || !visible}
                onSelect={(doc, id) => {
                  if (doc !== docId || id !== node?.id) onSelect(doc, id);
                  if (pendingTaskKind !== "design_diff") setAttach(true, doc, id);
                }}
              />
              {!design && node && (
                <button
                  type="button"
                  title="Ver referência do Figma"
                  aria-label="Ver referência do Figma"
                  onClick={() => setPreviewModal({ kind: "figma", node, images: docImages })}
                >
                  <Eye />
                </button>
              )}
              <label title="Incluir a IR da seleção no pedido. O MCP é configurado separadamente.">
                <input
                  type="checkbox"
                  disabled={!target || busyElsewhere || pendingTaskKind === "design_diff"}
                  checked={attach && !!target}
                  onChange={(e) => setAttach(e.target.checked)}
                />
                Anexar
              </label>
              <button
                type="button"
                title={takesImages ? "Anexar imagem" : "Este agente não recebe imagens"}
                disabled={!takesImages}
                onClick={() => picker.current?.click()}
              >
                <ImagePlus />
              </button>
              <input
                ref={picker}
                type="file"
                hidden
                multiple
                aria-label="Anexar imagem"
                accept={IMAGE_TYPES.join(",")}
                disabled={!takesImages}
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  // The same file can be chosen again.
                  e.target.value = "";
                  void attachImages(files);
                }}
              />
              {prototyped && (
                <div className="agent-reach">
                  <label title="Fluxos e ligações do protótipo que o agente recebe e pode ler neste pedido">
                    Protótipo
                    <select
                      disabled={!attach || !target || locked}
                      aria-describedby={attach ? undefined : reachHint}
                      value={agent.wholePrototype === docId ? "file" : "selection"}
                      onChange={(e) => agent.setWholePrototype(e.target.value === "file" ? docId : null)}
                    >
                      <option value="selection">Só a seleção</option>
                      <option value="file">Arquivo inteiro</option>
                    </select>
                  </label>
                  {!attach && <small id={reachHint}>Anexe para escolher.</small>}
                </div>
              )}
            </div>
            {(!design || pendingTaskKind === "tokens_suggest") && pendingTaskKind !== "general" && pendingTaskKind !== "multi_pass" && (
              <div className="mb-1.5 flex items-center justify-between gap-2 rounded-md bg-selected px-2.5 py-1 text-[11px] text-accent">
                <span className="flex items-center gap-1.5 font-medium">
                  <SwatchBook size={13} aria-hidden="true" />
                  {pendingTaskKind === "design_diff" ? "Atualizar só alterações do baseline" : pendingTaskKind === "tokens_suggest"
                    ? "Modo Tokens · Sugestão somente leitura"
                    : "Modo Tokens · Configurar no repositório"}
                </span>
                <button
                  type="button"
                  onClick={() => setPendingTaskKind("general")}
                  className="min-h-5 px-1 text-[10px]"
                  title="Voltar ao modo geral"
                >
                  <X size={12} />
                </button>
              </div>
            )}
            {attach && audit && audit.frameId === node?.id && (
              <button
                className="agent-facts"
                aria-expanded={context}
                title="Revisar contexto da seleção"
                onClick={() => setContext(!context)}
              >
                <span>
                  <Layers />
                  {audit.totalNodes} {audit.totalNodes === 1 ? "camada" : "camadas"}
                </span>
                <span title="Instâncias mapeadas no Code Connect">
                  <Link2 />
                  {audit.mappedInstances}/{audit.totalInstances} {audit.totalInstances === 1 ? "mapeada" : "mapeadas"}
                </span>
                <span>{audit.boundTokensCount} {audit.boundTokensCount === 1 ? "token" : "tokens"}</span>
                <ChevronDown />
              </button>
            )}
            {context && attach && ir && ir.frameId === node?.id && (
              <div className="agent-inspect braid-scroll">
                <strong>Contexto da seleção</strong>
                <p>
                  {ds?.name} · {ds?.styling} · {ds?.primitives}
                </p>
                <p>
                  {ir.audit.unmappedInstances} sem vínculo · {ir.audit.hardcodedValuesCount} valores
                  fixos
                </p>
                <p className="text-muted">
                  {ir.sections?.length ? "No envio, a IR é resumida: as repetições são descritas uma vez."
                    : prototyped ? "A IR divide o limite do pedido com o protótipo e pode ir resumida." : "A IR vai inteira no envio."} Desmarcar Anexar retira a seleção do pedido e mantém o
                  MCP configurado.
                </p>
                {onMappings && (
                  <button onClick={onMappings}>
                    <Link2 />
                    Abrir Code Connect
                  </button>
                )}
                <pre className="whitespace-pre-wrap">{ir.llmMarkdown}</pre>
              </div>
            )}
            {largeScreen && docId && (
              <div role="note" aria-label="Tela grande" className="mb-2 rounded-md border border-line bg-surface px-2.5 py-2 text-[11px] text-body">
                <p>
                  <strong>Esta tela é grande para um pedido só.</strong> O agente recebe a estrutura resumida
                  {mcp ? " e consulta as medidas por MCP." : ", sem todas as medidas."} Por seções, ele recebe mais detalhes de cada parte.
                </p>
                <select
                  aria-label="Implementar uma seção"
                  className="mt-1.5 min-h-7 w-full rounded-md border border-line bg-panel px-2 text-[11px]"
                  disabled={locked}
                  value=""
                  onChange={(e) => {
                    const section = largeScreen.find((item) => item.id === e.target.value);
                    if (!section) return;
                    onSelect(docId, section.id);
                    setAttach(true, docId, section.id);
                    edit(`Implemente a seção “${section.name}” da tela “${ir?.frameName}” em React e TypeScript usando os componentes e tokens do Design System ativo. Preserve as seções que já existem na página e confira o resultado nas dimensões originais.`);
                  }}
                >
                  <option value="" disabled>Implementar uma seção…</option>
                  {largeScreen.map((section) => (
                    <option key={section.id} value={section.id}>{section.name} · {section.layers} camadas</option>
                  ))}
                </select>
              </div>
            )}
            {busyElsewhere && (
              <p className="mb-2 text-xs text-muted" role="status">
                Aguarde o outro agente terminar para enviar.
              </p>
            )}
            {sendBlock && !busyElsewhere && <p className="mb-2 text-xs text-muted" role="status">{sendBlock}</p>}
            {needsMcp && (
              <button type="button" disabled={locked} onClick={() => void agent.reconnect((err) => notify(String(err)))}>
                Reconecte o agente para editar o Canvas
              </button>
            )}
            {!tokensContext && pendingTaskKind === "multi_pass" && (
              <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-muted">
                <span>{design ? "Estrutura → Conteúdo → Refinamento" : "Plano → Blocos → Verificação 1×"}</span>
                <button type="button" className="text-accent" onClick={() => setPendingTaskKind("general")}>Remover etapas</button>
              </div>
            )}
            {queue.length > 0 && (
              <section aria-label="Fila de pedidos" className="agent-queue">
                {agent.queuePaused && !busy && (
                  <div className="flex items-center justify-between gap-2">
                    <span role="status">Fila pausada: o último pedido não terminou.</span>
                    <button type="button" className="text-accent disabled:opacity-50" disabled={agent.needsVerification} onClick={agent.resumeQueue}>Continuar</button>
                  </div>
                )}
                <ul className="braid-scroll max-h-28 overflow-y-auto">
                  {queue.map((item) => (
                    <li key={item.id} className="flex items-center gap-1">
                      <span className="min-w-0 flex-1 truncate" title={item.text}>
                        {item.text}
                        {item.images.length > 0 && <span className="text-muted"> · {countImages(item.images.length)}</span>}
                        {item.attachments.length > 0 && <span className="text-muted"> · {item.attachments.length} {item.attachments.length === 1 ? "anexo" : "anexos"}</span>}
                      </span>
                      {session.steering && phase === "working" && !item.target && !item.images.length && !item.attachments.length && (
                        <button type="button" aria-label="Orientar agora" title="Orientar agora: o agente lê durante o pedido atual"
                          onClick={() => void agent.steerQueued(item)}><Navigation /></button>
                      )}
                      <button type="button" aria-label="Editar" title="Editar" onClick={() => editQueued(item)}><Pencil /></button>
                      <button type="button" aria-label="Remover" title="Remover da fila" onClick={() => agent.unqueue(item.id)}><X /></button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <div className="agent-input">
              {!!attachments.length && (
                <RequestAttachments items={attachments} workspace={workspace} agent={agentLabel(mode)}
                  disabled={preparing} change={setAttachments} />
              )}
              {images.length > 0 && (
                <ul aria-label="Imagens do pedido" className="flex flex-wrap gap-1.5 px-2 pt-2">
                  {images.map((image, index) => (
                    <li key={index} className="relative">
                      <img src={imageUrl(image)} alt={`Imagem ${index + 1}`} className="size-12 rounded-md border border-line object-cover" />
                      <button type="button" aria-label={`Retirar imagem ${index + 1}`} title="Retirar imagem"
                        className="agent-image-remove" onClick={() => setImages(images.filter((it) => it !== image))}><X /></button>
                    </li>
                  ))}
                </ul>
              )}
              <textarea
                rows={1}
                readOnly={preparing}
                aria-label="Pedido ao agente"
                ref={input}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (!e.target.value) setAppAttach(null);
                }}
                placeholder={
                  tokensContext
                    ? "Descreva o ajuste de tokens no Canvas ou escolha uma sugestão…"
                    : mode === "presentation"
                      ? "O que mudar na apresentação?"
                      : design
                        ? "Descreva uma tela ou um ajuste na seleção…"
                        : browserOpen
                          ? "O que precisa de correção no site?"
                          : "Peça uma implementação ou revisão…"
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                onPaste={(e) => {
                  // An app can copy its text together with a picture of it.
                  const files = [...e.clipboardData.files].filter((file) => file.type.startsWith("image/"));
                  if (!files.length || e.clipboardData.getData("text/plain")) return;
                  e.preventDefault();
                  void attachImages(files);
                }}
              />
              <div className="agent-input-tools">
                <div className="agent-input-group" role="group" aria-label="Agente e contexto">
                  {agentPicker}
                  <ContextPicker clip label="Adicionar contexto" documents={documents} sets={workspace.componentSets}
                    docId={docId} frame={frame} selection={node} disabled={!visible || preparing}
                    onSelect={(docId, nodeId) => void addAttachment({ kind: "layer", docId, nodeId })} />
                </div>
                <button className={agentPicker ? "agent-provider compact" : "agent-provider"} title="Configurar agente"
                  onClick={onOpenSettings} disabled={locked}>
                  <span className={session.connected ? "agent-dot online" : "agent-dot"} />
                  <span className="min-w-0 text-left">
                    <strong className="block truncate">{agentName}</strong>
                    {model && <small className="truncate" title={model}>{model}</small>}
                  </span>
                  {agent.access.readOnly ? <span>Leitura</span> : permission && (
                    <span
                      className={permission === "bypass" ? "text-warning font-semibold" : "text-muted"}
                      title={permissionsMeta[permission].description}
                    >
                      {permissionsMeta[permission].label}
                    </span>
                  )}
                  <Settings2 />
                </button>
                <button
                  title="Sugestões de pedido"
                  aria-pressed={presets}
                  onClick={() => setPresets(!presets)}
                >
                  <WandSparkles />
                </button>
                {busy ? (
                  <span className="ml-auto flex gap-1">
                    {canSend && canSteer && (
                      <button aria-label="Orientar agora" title="Orientar agora: o agente lê durante o pedido atual · Enter" onClick={() => void send()}>
                        <Navigation />
                      </button>
                    )}
                    {canSend && (
                      <button aria-label="Pôr na fila" title={canSteer ? "Pôr na fila" : "Pôr na fila · Enter"} onClick={() => void send(true)}>
                        <ListPlus />
                      </button>
                    )}
                    <button
                      className="primary"
                      aria-label="Cancelar"
                      disabled={phase !== "working" && phase !== "installing"}
                      onClick={agent.requestCancel}
                    >
                      <Square />
                    </button>
                  </span>
                ) : (
                  <button
                    className="primary ml-auto"
                    onClick={() => void send()}
                    disabled={!canSend}
                    aria-label="Enviar pedido"
                    title={sendBlock || "Enviar · Enter"}
                  >
                    <ArrowUp />
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <button
                className="agent-project min-w-0"
                onClick={onSelectRepo}
                disabled={locked || !!workspace.task}
                title={workspace.task ? IN_TASK : targetRepoPath ?? "Escolher repositório"}
              >
                <FolderGit2 />
                <span className="truncate">
                  {targetRepoPath?.split(/[\\/]/).filter(Boolean).pop() || "Escolher repositório"}
                </span>
                {!agentPicker && <span className="truncate">· {ds?.name}</span>}
              </button>
              <div className="agent-connections">
                <span
                  title="Servidor de contexto do Braid"
                  className={mcp ? "text-accent" : "text-muted"}
                >
                  {design ? "MCP" : "Figma"}{" "}
                  {mcp
                    ? session.connected && !session.mcpLive
                      ? "só leitura"
                      : session.connected
                        ? "conectado"
                        : "configurado"
                    : "desativado"}
                </span>
                {session.devtoolsAttached && (
                  <span title="Chrome DevTools MCP enviado à sessão ACP" className="text-accent">
                    DevTools
                  </span>
                )}
              </div>
              {design && node && (
                <button
                  className="shrink-0"
                  disabled={locked}
                  onClick={onImplement}
                  title="Preparar implementação da seleção no código"
                >
                  <CodeXml />
                  Implementar
                </button>
              )}
            </div>
          </div>
        </>
      )}
      <PreviewModal payload={previewModal} onClose={() => setPreviewModal(null)} />
    </section>
  );
}
