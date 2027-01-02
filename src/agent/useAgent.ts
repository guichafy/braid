import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isCodexSignIn, isDevinRepository, isSessionGone } from "./providers";
import { api, isTauriRuntime } from "../lib/tauri";
import { findLayer } from "../lib/layerTree";
import type {
  AcpHarnessConfig, AcpSessionInfo, AcpUiEvent, AgentMode, AgentTaskKind, ChatSummary, ChatThread, PromptImage, PrototypeReach,
  QuestionAnswer, SavedSession, WorkspaceSnapshot,
} from "../types";
import type { Attachment, Prepared } from "./requestContext";
import { applyUpdate, buildHistoryContext, CANCELLED_BEFORE_SEND, deriveChatTitle, NO_ANSWER, recoveryStatus, resumeBlock, type Target, type Turn } from "./turn";
import { plainError } from "./runProject";
import { agentNames, readAccess, type Access } from "./AgentAccess";
import { offline, sessionEvent } from "./session";
import type { TurnOutcome } from "../lib/designStart";
import type { VisualReference } from "./visualReview";

/** The backend refuses a request while the libraries of the project are being installed. */
const INSTALLING = "Aguarde a instalação das dependências";

type Permission = Extract<AcpUiEvent, { eventType: "permission_request" }>;
type Question = Extract<AcpUiEvent, { eventType: "question" }>;
type Wire = Extract<AcpUiEvent, { eventType: "raw_wire_log" }>;

/** A new session that the person asked for with a choice about the items of the project, in the project and with the
 *  agent of `scope`. */
interface Reconnection {
  scope: string;
  state: "waiting" | "connecting" | "failed";
  error: string;
}

interface ActiveChatMeta {
  id: string;
  title: string;
  createdAt: string;
  taskKind: AgentTaskKind | null;
  /** The one that has the whole conversation. */
  session?: SavedSession | null;
}

/** A request that waits for the one in progress. */
export interface QueuedRequest {
  id: string;
  text: string;
  target: Target | null;
  reference?: VisualReference;
  taskKind: AgentTaskKind;
  images: PromptImage[];
  attachments: Attachment[];
}

interface SendExtras {
  /** What the attachments have, which the history does not keep. */
  privateContext?: string;
  images?: PromptImage[];
  resuming?: boolean;
}

function upsertSummary(list: ChatSummary[], summary: ChatSummary): ChatSummary[] {
  const next = list.filter((item) => item.id !== summary.id);
  next.push(summary);
  next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return next;
}

const newId = () => crypto.randomUUID?.() ?? String(Date.now());

/** With a waiting text, so that none is lost. */
export const joinTexts = (...texts: string[]) => texts.map((text) => text.trim()).filter(Boolean).join("\n\n");

export function useAgent(
  mode: AgentMode,
  projectScope: string,
  sessionScope: string,
  repoPath: string | null,
  notify: (message: string) => void,
  onConfigChange?: (config: AcpHarnessConfig) => void,
  inTask = false,
  projectPath = repoPath,
) {
  const accessKey = JSON.stringify(["braid.agent-access", projectPath, mode]);
  const [accessRevision, reloadAccess] = useState(0);
  const access = useMemo(() => readAccess(accessKey), [accessKey, projectScope, accessRevision]);
  const [session, setSession] = useState(offline);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [queue, setQueue] = useState<QueuedRequest[]>([]);
  /** The last request did not end well, and the next ones may depend on it. */
  const [queuePaused, setQueuePaused] = useState(false);
  const [logs, setLogs] = useState<Wire[]>([]);
  const [phase, setPhase] = useState<"idle" | "connecting" | "installing" | "working" | "cancelling">("idle");
  const [thinking, setThinking] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [history, setHistory] = useState<ChatSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [activeChatTitle, setActiveChatTitle] = useState("");
  const [needsHistoryContext, setNeedsHistoryContext] = useState(false);
  const [cancelRequest, setCancelRequest] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);

  const [needsSignIn, setNeedsSignIn] = useState(false);
  /** Grows with each refusal, to show what the repository has at that moment. 0 with nothing to ask. */
  const [devinRefusals, setDevinRefusals] = useState(0);
  /** The person did what a refusal asked, and there is still no connection. It is spent on the first try, so
   *  another refusal asks again and an approval reaches only one connection. */
  const [retry, setRetry] = useState<{ acceptedDevin?: string } | null>(null);

  /** The file whose whole prototype the person let the agent read. The others stay with the selection. */
  const [wholePrototype, setWholePrototype] = useState<string | null>(null);
  const [reconnection, setReconnection] = useState<Reconnection | null>(null);
  const scope = JSON.stringify([projectScope, sessionScope]);
  // One of another project or agent can still arrive here, after its choice is saved.
  const ownReconnection = reconnection?.scope === scope ? reconnection : null;

  const active = useRef<{ id: string; sent: boolean; cancelled: boolean; stopping: boolean } | null>(null);
  // A receipt belongs to history. The actual payload only lives here for the latest request.
  const snapshot = useRef<{
    id: string;
    scope: string;
    reference?: VisualReference;
    privateContext?: string;
    images: PromptImage[];
    reach?: PrototypeReach;
  } | null>(null);
  const sessionRevision = useRef(0);
  const turnsRef = useRef<Turn[]>([]);
  const activeMetaRef = useRef<ActiveChatMeta | null>(null);
  const needsHistoryContextRef = useRef(false);
  const sessionRef = useRef(offline);
  const queueRef = useRef<QueuedRequest[]>([]);
  const repoPathRef = useRef(repoPath);
  // An answer about a conversation may arrive after another folder was opened, which has others.
  const projectRef = useRef(projectScope);
  const unsent = useRef(new Map<string, { text: string; taskKind: AgentTaskKind }>());
  if (projectRef.current !== projectScope && queueRef.current.length) {
    // Before the panel of the other folder starts, which can be this one again.
    const folder = repoPathRef.current ?? "";
    const draft = unsent.current.get(folder);
    const text = joinTexts(draft?.text ?? "", ...queueRef.current.map((item) => item.text));
    unsent.current.set(folder, { text, taskKind: draft?.taskKind ?? "general" });
    changeQueue([]);
  }
  projectRef.current = projectScope;
  repoPathRef.current = repoPath;

  const busy = phase !== "idle" || (inTask && historyLoading && !activeChatId);

  function changeQueue(next: QueuedRequest[]) {
    queueRef.current = next;
    setQueue(next);
  }

  /** What a request reads is always the last one, even before it is on the screen. */
  const changeSession = useCallback((next: AcpSessionInfo) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const clearAsks = useCallback(() => {
    setPermissions([]);
    setQuestions([]);
  }, []);

  const commitTurns = useCallback((updater: (prev: Turn[]) => Turn[]): Turn[] => {
    const next = updater(turnsRef.current);
    turnsRef.current = next;
    setTurns(next);
    return next;
  }, []);

  const setNeedsContext = useCallback((value: boolean) => {
    needsHistoryContextRef.current = value;
    setNeedsHistoryContext(value);
  }, []);

  const clearActiveChat = useCallback(() => {
    snapshot.current = null;
    setCancelRequest(null);
    setNeedsVerification(false);
    activeMetaRef.current = null;
    setActiveChatId(null);
    setActiveChatTitle("");
    commitTurns(() => []);
    clearAsks();
    setNeedsContext(false);
  }, [commitTurns, setNeedsContext, clearAsks]);

  const refreshHistory = useCallback(async () => {
    if (!isTauriRuntime() || !repoPathRef.current) {
      setHistory([]);
      return;
    }
    setHistoryLoading(true);
    try {
      const items = await api.listChatHistory(mode);
      setHistory(items);
    } catch (err) {
      notify(String(err));
    } finally {
      setHistoryLoading(false);
    }
  }, [mode, notify]);

  const persistTurns = useCallback(
    async (nextTurns: Turn[]) => {
      if (!isTauriRuntime() || !repoPathRef.current || !activeMetaRef.current || !nextTurns.length) {
        return;
      }
      const meta = activeMetaRef.current;
      const { sessionId, resumeKey } = sessionRef.current;
      // One that still waits for the summary does not have the conversation.
      if (sessionId && resumeKey && !needsHistoryContextRef.current) meta.session = { id: sessionId, key: resumeKey };
      const project = projectRef.current;
      const thread: ChatThread = {
        id: meta.id,
        mode,
        title: meta.title,
        createdAt: meta.createdAt,
        updatedAt: new Date().toISOString(),
        taskKind: mode === "code" ? meta.taskKind : null,
        session: meta.session,
        turns: nextTurns,
      };
      try {
        const summary = await api.saveChatThread(thread);
        if (projectRef.current === project) setHistory((prev) => upsertSummary(prev, summary));
      } catch (err) {
        notify(String(err));
      }
    },
    [mode, notify],
  );

  // Reset active thread and reload persisted history when switching project or repository.
  useEffect(() => {
    clearActiveChat();
    setLogs([]);
    setWholePrototype(null);
    if (!isTauriRuntime() || !repoPath) {
      setHistory([]);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    void api
      .listChatHistory(mode)
      .then(async (items) => {
        if (cancelled) return;
        setHistory(items);
        if (inTask && items[0] && !activeMetaRef.current) await selectChat(items[0].id);
      })
      .catch((err) => {
        if (!cancelled) notify(String(err));
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectScope, repoPath, mode, clearActiveChat, notify, inTask]);

  // Changing agent binary/args/mock clears transport logs without wiping the user's open chat.
  useEffect(() => {
    setLogs([]);
    clearAsks();
  }, [sessionScope, clearAsks]);

  useEffect(() => {
    setNeedsSignIn(false);
    setDevinRefusals(0);
    setRetry(null);
    setReconnection(null);
  }, [projectScope, sessionScope]);

  // It connected in another way.
  useEffect(() => {
    if (session.connected) setReconnection((current) => current?.state === "failed" ? null : current);
  }, [session.connected, session.sessionId]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const subscription = api.listenAcpEvents(mode, (evt) => {
      if (disposed) return;
      switch (evt.eventType) {
        case "connected":
        case "session_changed":
        case "disconnected":
          sessionRevision.current++;
          changeSession(sessionEvent(sessionRef.current, evt));
          if (evt.eventType === "disconnected") {
            clearAsks();
            if (active.current?.sent && !turnsRef.current.at(-1)?.result) {
              setCancelRequest(null);
              setNeedsVerification(true);
              setNeedsContext(true);
            }
          }
          break;
        case "installing_adapter":
          setPhase((current) => current === "connecting" ? "installing" : current);
          setStartedAt((current) => current ?? Date.now());
          break;
        case "adapter_installed":
          setPhase((current) => current === "installing" ? "connecting" : current);
          setStartedAt(null);
          break;
        case "permission_request":
          setPermissions((p) => [...p, evt]);
          break;
        case "question":
          setQuestions((q) => [...q, evt]);
          break;
        case "request_withdrawn":
          setPermissions((p) => p.filter((v) => v.request_id !== evt.request_id));
          setQuestions((q) => q.filter((v) => v.request_id !== evt.request_id));
          break;
        case "error":
          notify(evt.message);
          break;
        case "raw_wire_log":
          setLogs((l) => [...l.slice(-119), evt]);
          break;
        case "session_update":
        case "file_written": {
          const id = active.current?.id;
          if (id) {
            if (evt.eventType === "session_update") {
              setThinking(evt.update_type === "agent_thought_chunk");
              if (evt.update_type === "agent_thought_chunk") break;
            }
            commitTurns((t) => t.map((turn) => (turn.id === id ? applyUpdate(turn, evt) : turn)));
          }
          break;
        }
      }
    });
    void subscription
      .then(async () => {
        const revision = sessionRevision.current;
        const info = await api.acpStatus(mode);
        if (!disposed && revision === sessionRevision.current) changeSession(info);
      })
      .catch((e) => notify(String(e)));
    return () => {
      disposed = true;
      void subscription.then((unlisten) => unlisten());
    };
  }, [mode, notify, commitTurns, setNeedsContext, changeSession, clearAsks]);

  async function respond(requestId: string, optionId: string | null) {
    try {
      await api.acpRespondPermission(mode, requestId, optionId);
      setPermissions((p) => p.filter((v) => v.request_id !== requestId));
    } catch (err) {
      notify(String(err));
    }
  }

  async function answer(requestId: string, value: QuestionAnswer | null) {
    try {
      await api.acpAnswerQuestion(mode, requestId, value);
      setQuestions((q) => q.filter((v) => v.request_id !== requestId));
    } catch (err) {
      notify(String(err));
    }
  }

  function noticeRefusal(err: unknown) {
    if (isCodexSignIn(err)) setNeedsSignIn(true);
    if (isDevinRepository(err)) setDevinRefusals((count) => count + 1);
  }

  async function saveAccess(next: Access) {
    if (active.current || busy) throw new Error("Aguarde o agente terminar.");
    if (sessionRef.current.connected) {
      await api.acpDisconnect(mode);
      sessionRevision.current++;
      changeSession(offline);
      setNeedsContext(turnsRef.current.length > 0);
    }
    localStorage.setItem(accessKey, JSON.stringify(next));
    reloadAccess(value => value + 1);
  }

  const confirmSend = () => api.confirmCodeChange(
    `Enviar pedido para ${agentNames[mode]}?`,
    "Este agente poderá editar a cópia do projeto dentro do escopo permitido.", "Enviar pedido",
  );

  async function connect(acceptedDevin?: string) {
    // The event channel can deliver newer session updates before invoke resolves.
    const revision = sessionRevision.current;
    const chat = activeMetaRef.current;
    const saved = chat?.session;
    let info;
    try {
      info = await api.acpConnect(mode, acceptedDevin, saved, access.readOnly, access.disableMcp);
      setNeedsSignIn(false);
      setDevinRefusals(0);
    } catch (err) {
      // Another failure says nothing about the account, and hiding the card would end a login on its way.
      noticeRefusal(err);
      throw err;
    }
    if (revision === sessionRevision.current) changeSession(info);
    const current = activeMetaRef.current;
    if (!current || current.id !== chat?.id) return;
    if (info.resumed) {
      setNeedsContext(false);
      return;
    }
    current.session = null;
    // Another session did not read any of it.
    const conversation = turnsRef.current.some((turn) => turn.result || turn.response || turn.tools.length);
    if (conversation) setNeedsContext(true);
    if (conversation && saved) {
      notify("A sessão desta conversa não pôde ser retomada, e o agente recebeu um resumo das mensagens anteriores.");
    }
  }

  async function disconnectIfConnected() {
    if (!sessionRef.current.connected) return;
    try {
      await api.acpDisconnect(mode);
      sessionRevision.current++;
      changeSession(offline);
    } catch (err) {
      notify(String(err));
    }
  }

  async function changeConnection(
    reconnect = false,
    { acceptedDevin, onError = (err) => notify(String(err)) }: { acceptedDevin?: string; onError?: (err: unknown) => void } = {},
  ) {
    if (busy) return;
    setPhase("connecting");
    try {
      if (session.connected) {
        await api.acpDisconnect(mode);
        sessionRevision.current++;
        changeSession(offline);
      }
      if (!session.connected || reconnect) await connect(acceptedDevin);
    } catch (err) {
      onError(err);
      // The approval was only for this connection. It is not sent again, so the question comes back.
      if (acceptedDevin && !isDevinRepository(err)) setDevinRefusals((count) => count + 1);
    } finally {
      setPhase("idle");
      setStartedAt(null);
    }
  }

  // What was on its way when the person answered may have started before it, and is refused later.
  useEffect(() => {
    if (busy || !retry) return;
    setRetry(null);
    if (session.connected && !needsSignIn && !devinRefusals) return;
    setNeedsSignIn(false);
    setDevinRefusals(0);
    void changeConnection(true, { acceptedDevin: retry.acceptedDevin });
  }, [busy, retry]);

  async function startReconnection() {
    if (busy || ownReconnection?.state !== "waiting") return;
    setReconnection({ scope, state: "connecting", error: "" });
    let error = "";
    await changeConnection(true, { onError: (err) => {
      // These two have a card of their own.
      if (!isCodexSignIn(err) && !isDevinRepository(err)) error = plainError(err);
    } });
    setReconnection((current) => current?.state !== "connecting" ? current : error ? { ...current, state: "failed", error } : null);
  }

  async function startNewChat() {
    if (busy) return;
    await disconnectIfConnected();
    clearActiveChat();
  }

  async function selectChat(chatId: string): Promise<boolean> {
    if (busy) return false;
    if (activeMetaRef.current?.id === chatId) return true;
    const project = projectRef.current;
    try {
      const thread = await api.loadChatThread(mode, chatId);
      if (projectRef.current !== project || active.current) return false;
      await disconnectIfConnected();
      if (projectRef.current !== project || active.current) return false;
      snapshot.current = null;
      activeMetaRef.current = {
        id: thread.id,
        title: thread.title,
        createdAt: thread.createdAt,
        taskKind: thread.taskKind ?? null,
        session: thread.session,
      };
      setActiveChatId(thread.id);
      setActiveChatTitle(thread.title);
      commitTurns(() => thread.turns);
      const last = thread.turns.at(-1);
      setNeedsVerification(!!last && !last.result && !last.error && !last.response);
      clearAsks();
      setNeedsContext(thread.turns.length > 0);
      return true;
    } catch (err) {
      if (projectRef.current === project) notify(String(err));
      return false;
    }
  }

  async function renameChat(chatId: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (!trimmed) return false;
    try {
      const summary = await api.renameChatThread(mode, chatId, trimmed);
      setHistory((prev) => prev.map((item) => (item.id === chatId ? summary : item)));
      if (activeMetaRef.current?.id === chatId) {
        activeMetaRef.current = { ...activeMetaRef.current, title: summary.title };
        setActiveChatTitle(summary.title);
      }
      return true;
    } catch (err) {
      notify(String(err));
      return false;
    }
  }

  async function deleteChat(chatId: string): Promise<boolean> {
    const isActive = activeMetaRef.current?.id === chatId;
    const project = projectRef.current;
    if (busy && isActive) return false;
    try {
      await api.deleteChatThread(mode, chatId);
      setHistory((prev) => prev.filter((item) => item.id !== chatId));
      if (isActive && projectRef.current === project) {
        await disconnectIfConnected();
        clearActiveChat();
      }
      return true;
    } catch (err) {
      notify(String(err));
      return false;
    }
  }

  async function send(
    request: string,
    target: Target | null,
    mock: boolean,
    reference?: VisualReference,
    taskKind: AgentTaskKind = "general",
    { confirmed = false, ...extras }: SendExtras & { confirmed?: boolean } = {},
  ): Promise<TurnOutcome> {
    if (!request.trim() || active.current || busy || needsVerification) return { kind: "waiting" };
    if (!confirmed && !extras.resuming && access.confirm && !access.readOnly && taskKind !== "tokens_suggest") {
      if (!await confirmSend() || active.current || projectRef.current !== projectScope) return { kind: "cancelled" };
    }
    let done = false;
    try {
      const outcome = await deliver(request, target, mock, reference, taskKind, extras);
      done = outcome.kind === "done";
      return outcome;
    } finally {
      setQueuePaused(!done);
      active.current = null;
      setCancelRequest(null);
      clearAsks();
      setPhase("idle");
      setThinking(false);
      setStartedAt(null);
    }
  }

  async function deliver(
    request: string,
    target: Target | null,
    mock: boolean,
    reference: VisualReference | undefined,
    taskKind: AgentTaskKind,
    { privateContext, images = [], resuming = false }: SendExtras,
  ): Promise<TurnOutcome> {
    const prompt = privateContext ? `${request}\n\n${privateContext}` : request;
    const priorTurns = turnsRef.current;
    if (!activeMetaRef.current) {
      const now = new Date().toISOString();
      const chatId = crypto.randomUUID?.() ?? `chat-${Date.now()}`;
      const title = deriveChatTitle(request);
      activeMetaRef.current = {
        id: chatId,
        title,
        createdAt: now,
        taskKind: mode === "code" && taskKind !== "general" ? taskKind : null,
      };
      setActiveChatId(chatId);
      setActiveChatTitle(title);
    }

    const id = newId();
    const pending = { id, sent: false, cancelled: false, stopping: false };
    const reach = mode !== "code" || !target ? undefined
      : resuming ? snapshot.current?.reach ?? "selection"
      : wholePrototype === target.docId ? "file" : "selection";
    snapshot.current = { id, scope, reference, privateContext, images, reach };
    active.current = pending;
    setThinking(false);
    setStartedAt(Date.now());
    const initialTurns = commitTurns((t) => [
      ...t,
      {
        id, mode, request, target, mock, response: "", files: [], tools: [], plan: [], sentAt: Date.now(),
        ...(taskKind !== "general" ? { taskKind } : {}),
        ...(images.length ? { images: images.length } : {}),
      },
    ]);
    void persistTurns(initialTurns);

    try {
      const attempt = async () => {
        if (!sessionRef.current.connected) {
          pending.sent = false;
          setPhase("connecting");
          await connect();
          if (pending.cancelled) return null;
          // If the app closes now, the conversation still knows its session.
          void persistTurns(turnsRef.current);
        }
        pending.sent = true;
        setPhase("working");
        return api.acpSendPrompt(
          mode,
          resuming ? `Confira o trabalho já feito e continue apenas o que falta no pedido a seguir.\n\n${prompt}` : prompt,
          target?.docId,
          target?.nodeId,
          reference,
          taskKind,
          needsHistoryContextRef.current && priorTurns.length > 0 ? buildHistoryContext(priorTurns) : null,
          reach,
          images.length ? images : undefined,
        );
      };
      let result;
      for (let tries = 0; result === undefined; tries++) {
        try {
          result = await attempt();
        } catch (err) {
          if (!isSessionGone(err)) throw err;
          // Nobody read the request, so it goes again: to the same session, and then to a new one with the summary.
          setNeedsVerification(false);
          if (pending.stopping || tries === 2) throw err;
          if (tries === 1 && activeMetaRef.current) activeMetaRef.current.session = null;
          sessionRevision.current++;
          changeSession(offline);
        }
      }
      if (!result) return { kind: "cancelled" };
      setNeedsContext(false);
      setNeedsVerification(false);
      const completedTurns = commitTurns((t) =>
        t.map((turn) => (turn.id === id ? { ...turn, result } : turn)),
      );
      if (result.stopReason === "end_turn" || result.stopReason === "empty_response") snapshot.current = null;
      await persistTurns(completedTurns);
      if (result.stopReason === "end_turn") return { kind: "done" };
      if (result.stopReason === "cancelled") return { kind: "cancelled" };
      if (result.stopReason === "empty_response") return { kind: "failed", message: NO_ANSWER };
      return { kind: "failed", message: `O agente parou antes de terminar: ${result.stopReason}.` };
    } catch (err) {
      if (pending.cancelled) return { kind: "cancelled" };
      // Codex can also refuse the account in a session that was already open.
      if (pending.sent) noticeRefusal(err);
      const failedTurns = commitTurns((t) =>
        t.map((turn) => (turn.id === id ? { ...turn, error: String(err) } : turn)),
      );
      await persistTurns(failedTurns);
      if (String(err).includes(INSTALLING)) return { kind: "waiting" };
      return { kind: "failed", message: String(err) };
    }
  }

  async function verifyTurn(turn: Turn) {
    if (!await api.acpTurnIdle() || active.current || turnsRef.current.at(-1) !== turn) return false;
    setNeedsVerification(false);
    return true;
  }

  function resumeProblem(turn: Turn, workspace: WorkspaceSnapshot) {
    const original = snapshot.current;
    if (original && original.scope !== scope) return "Volte ao agente original para retomar.";
    if (!access.readOnly && mode !== "code" && turn.taskKind !== "tokens_suggest" && session.connected && !session.mcpLive) {
      return "Reconecte o agente ao MCP do Braid para retomar.";
    }
    const target = turn.target;
    return resumeBlock(turn, {
      mode,
      mock: session.connected ? session.isMock : workspace.acpConfig.useMockAgent,
      targetAvailable: !target || !!findLayer(workspace.documents, target.docId, target.nodeId),
      hasReference: original?.id === turn.id && !!original.reference,
      hasPrivateContext: original?.id === turn.id && !!original.privateContext,
      hasImages: original?.id === turn.id && !!original.images.length,
    });
  }

  function resume(turn: Turn, workspace: WorkspaceSnapshot) {
    if (active.current || projectRef.current !== projectScope || turnsRef.current.at(-1) !== turn ||
        !recoveryStatus(turn) || resumeProblem(turn, workspace)) return;
    const saved = snapshot.current?.id === turn.id ? snapshot.current : null;
    void send(turn.request, turn.target, turn.mock, saved?.reference, turn.taskKind ?? "general", {
      privateContext: saved?.privateContext, images: saved?.images, resuming: true,
    });
  }

  /** Adds a message to the request in progress. `false` when it did not go, and then it can be a request. */
  async function steer(text: string): Promise<boolean> {
    const id = active.current?.id;
    try {
      if (!(await api.acpSteer(mode, text))) return false;
    } catch (err) {
      notify(String(err));
      return false;
    }
    commitTurns((t) => t.map((turn) => (turn.id === id ? { ...turn, steers: [...(turn.steers ?? []), text] } : turn)));
    return true;
  }

  const enqueue = (item: Omit<QueuedRequest, "id">) => changeQueue([...queueRef.current, { ...item, id: newId() }]);
  const unqueue = (id: string) => changeQueue(queueRef.current.filter((item) => item.id !== id));

  async function steerQueued(item: QueuedRequest) {
    // Out of the queue first: it could go as a request meanwhile.
    unqueue(item.id);
    if (!(await steer(item.text))) changeQueue([item, ...queueRef.current]);
  }

  /** The panel knows when nothing else has to end before it, and reads the attachments. */
  function sendNext(item: QueuedRequest, mock: boolean, { request, privateContext }: Prepared) {
    const [next, ...rest] = queueRef.current;
    // It can leave the queue while its attachments are read.
    if (next !== item || active.current || busy || needsVerification) return;
    changeQueue(rest);
    void send(request, next.target, mock, next.reference, next.taskKind, { privateContext, images: next.images, confirmed: true });
  }

  function takeQueue(): QueuedRequest[] {
    const items = queueRef.current;
    changeQueue([]);
    return items;
  }

  async function setConfigOption(configId: string, value: string | boolean) {
    if (busy) return;
    const revision = sessionRevision.current;
    const update = await api.acpSetConfigOption(mode, configId, value);
    if (revision === sessionRevision.current) changeSession(update.session);
    if (update.config) onConfigChange?.(update.config);
  }

  async function cancel() {
    if (phase === "installing") void api.cancelAdapterInstall().catch((err) => notify(String(err)));
    const turn = active.current;
    if (!turn) return;
    setPhase("cancelling");
    // There is no turn to cancel on the provider until the prompt has been sent.
    if (!turn.sent) {
      turn.cancelled = true;
      const cancelledTurns = commitTurns((turns) => turns.map((item) =>
        item.id === turn.id ? { ...item, error: CANCELLED_BEFORE_SEND } : item));
      await persistTurns(cancelledTurns);
      return;
    }
    turn.stopping = true;
    try {
      await api.acpCancelTurn(mode);
      if (active.current === turn) clearAsks();
    } catch (err) {
      notify(String(err));
      turn.stopping = false;
      if (active.current === turn) setPhase("working");
    }
  }

  return {
    mode,
    access,
    saveAccess,
    confirmSend,
    session,
    turns,
    permissions,
    questions,
    /** How many answers of the person the agent waits for. */
    asks: permissions.length + questions.length,
    logs,
    busy,
    phase,
    /** The agent is reasoning, with nothing to show yet. */
    thinking,
    startedAt,
    history,
    historyLoading,
    activeChatId,
    activeChatTitle,
    needsHistoryContext,
    /** The open conversation can go on in the session where it was, and not with its summary. */
    resumable: !!activeMetaRef.current?.session,
    /** What was written and not sent, by folder. The panel starts over in each one. */
    unsent: unsent.current,
    respond,
    answer,
    queue,
    queuePaused,
    pauseQueue: () => setQueuePaused(true),
    resumeQueue: () => setQueuePaused(false),
    enqueue,
    unqueue,
    steer,
    steerQueued,
    sendNext,
    takeQueue,
    toggleConnection: () => changeConnection(),
    /** A new session, with what the project has now. The caller shows why it failed. */
    reconnect: (onError: (err: unknown) => void) => changeConnection(true, { onError }),
    /** The one of `requestReconnection`, until it connects. Another project or agent forgets it. */
    reconnection: ownReconnection,
    requestReconnection: () => setReconnection({ scope, state: "waiting", error: "" }),
    /** Only the panel knows what else has to end before it. */
    startReconnection,
    /** Codex refused the account of the app. */
    needsSignIn: needsSignIn && !retry,
    dismissSignIn: () => setNeedsSignIn(false),
    /** The refused request stays in the chat: the person decides whether to send it again. */
    connectAfterSignIn: () => setRetry({}),
    /** The repository configures Devin, which waits for the person. A new number is a new question. */
    devinRefusals: retry ? 0 : devinRefusals,
    dismissDevin: () => setDevinRefusals(0),
    /** `hash` is what the person accepted only for this connection, if that is the case. */
    connectAfterDevin: (hash?: string) => setRetry({ acceptedDevin: hash }),
    setConfigOption,
    wholePrototype,
    setWholePrototype,
    send,
    needsVerification,
    verifyTurn,
    resumeProblem,
    resume,
    activeTurnId: active.current?.id,
    cancelRequest,
    requestCancel: () => {
      if (phase === "installing") void cancel();
      else if (active.current) setCancelRequest(active.current.id);
    },
    dismissCancel: () => setCancelRequest(null),
    cancel,
    refreshHistory,
    startNewChat,
    selectChat,
    renameChat,
    deleteChat,
  };
}

export type AgentController = ReturnType<typeof useAgent>;
