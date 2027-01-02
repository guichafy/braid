import type { AcpUiEvent, AgentResult, AgentMode, AgentTaskKind } from "../types/index.ts";
import { CONTEXT_HEADER } from "./requestContext.ts";

export interface Target {
  docId: string;
  nodeId: string;
  name: string;
}

export interface Turn {
  id: string;
  mode: AgentMode;
  request: string;
  /** What the person wrote to the agent during the request. */
  steers?: string[];
  /** How many went with the request. They are not kept. */
  images?: number | null;
  /** Absent in general requests and in chats saved before it existed. */
  taskKind?: AgentTaskKind | null;
  target: Target | null;
  mock: boolean;
  response: string;
  tools: { id: string; title: string; status: string }[];
  files: string[];
  plan: { content: string; status: string }[];
  /** The message of the last text, and whether a tool was called since; only while it arrives. */
  messageId?: string;
  afterTool?: boolean;
  /** Orders turns across agents. Absent in older histories. */
  sentAt?: number;
  result?: AgentResult;
  error?: string;
}

export const NO_ANSWER = "O modelo encerrou o pedido sem escrever uma resposta.";
export const CANCELLED_BEFORE_SEND = "Pedido cancelado antes do envio.";

/** Only for the latest turn of an idle chat. Missing results need an execution check too. */
export function recoveryStatus(turn: Turn) {
  const reason = turn.result?.stopReason;
  if (reason === "end_turn" || reason === "empty_response") return null;
  return reason === "cancelled" || turn.error === CANCELLED_BEFORE_SEND ? "cancelled" : "interrupted";
}

export function resumeBlock(turn: Turn, current: {
  mode: AgentMode;
  mock: boolean;
  targetAvailable: boolean;
  hasPrivateContext: boolean;
  hasImages: boolean;
  hasReference: boolean;
}) {
  if (turn.mode !== current.mode || turn.mock !== current.mock) return "Volte ao agente original para retomar.";
  // chat_history.rs marks a truncated request. Its missing end may include attachment receipts.
  if (turn.request.endsWith("\n…") && new TextEncoder().encode(turn.request).length > 64 * 1024) {
    return "O pedido salvo está incompleto. Confira o texto antes de enviar um novo pedido.";
  }
  if (turn.target && !current.targetAvailable) return "A camada original não está disponível. Escolha outra em um novo pedido.";
  if (!current.hasPrivateContext && turn.request.includes(CONTEXT_HEADER)) {
    return "A versão original dos anexos não está disponível. Anexe o contexto em um novo pedido.";
  }
  if (!current.hasImages && turn.images) {
    return "As imagens originais não estão disponíveis. Anexe-as em um novo pedido.";
  }
  if (!current.hasReference && turn.taskKind === "design_diff") {
    return "A referência visual original não está disponível. Faça uma nova comparação.";
  }
  return "";
}

/** The session still has everything the model read, so asking again from zero would waste it. */
export const CONTINUE_REQUEST =
  "Continue de onde parou e escreva a resposta final do pedido anterior. Aproveite a análise já feita, sem repetir leituras.";

/** For Tarefas, with a frame attached. `braid` tells whether its session has the tools of Braid. */
export function colorReviewRequest(braid: boolean): string {
  const review = braid
    ? "Revise os desvios de cor do frame em tokenDrift, de get_implementation_context."
    : "Revise as cores sem token no frame anexado e compare-as com os tokens do projeto.";
  return `${review} Aplique os tokens corretos à implementação, preserve os valores visuais e sinalize cores sem correspondência.`;
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export function applyUpdate(turn: Turn, event: AcpUiEvent): Turn {
  if (event.eventType === "file_written") {
    return { ...turn, files: [...new Set([...turn.files, event.path])] };
  }
  if (event.eventType !== "session_update") return turn;
  switch (event.update_type) {
    case "agent_message_chunk": {
      const text = event.text ?? "";
      if (!text) return turn;
      const id = event.raw?.messageId;
      const messageId = typeof id === "string" ? id : undefined;
      const newMessage = messageId && turn.messageId ? messageId !== turn.messageId : turn.afterTool;
      // Glued to the last message, a fence that opens this one would not be one.
      const gap = newMessage && turn.response && !turn.response.endsWith("\n") && !text.startsWith("\n") ? "\n" : "";
      return { ...turn, response: turn.response + gap + text, messageId, afterTool: false };
    }
    case "plan": {
      const entries = event.raw?.entries;
      if (!Array.isArray(entries)) return turn;
      return {
        ...turn,
        plan: entries
          .filter((e) => typeof e?.content === "string")
          .map((e) => ({ content: e.content, status: String(e.status ?? "pending") })),
      };
    }
    case "tool_call":
    case "tool_call_update": {
      const tools = [...turn.tools];
      const id = event.tool_call_id ?? String(tools.length);
      const i = tools.findIndex((t) => t.id === id);
      tools[i < 0 ? tools.length : i] = {
        id,
        title: event.tool_title || tools[i]?.title || id,
        status: event.tool_status || tools[i]?.status || "pending",
      };
      return { ...turn, tools, afterTool: turn.afterTool || event.update_type === "tool_call" };
    }
    default:
      return turn;
  }
}

// Only closed fences can become preview documents. Never execute returned TSX.
export function artifacts(text: string) {
  const blocks = [...text.matchAll(/^`{3}([\w+-]*)[^\n]*\n([\s\S]*?)^`{3}[ \t]*\r?$/gm)].map((m) => ({
    language: m[1].toLowerCase(),
    code: m[2].trim(),
  }));
  return {
    html: blocks.filter((b) => b.language === "html").at(-1)?.code,
    code: blocks.filter((b) =>
      /^(tsx|jsx|typescript|ts|css|scss|js|javascript|html|json)$/.test(b.language),
    ),
  };
}

export function responseText(text: string) {
  return text
    .replace(/^`{3}[^\n]*\n[\s\S]*?(?:^`{3}[ \t]*\r?$|(?![\s\S]))/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function outputsFor(turns: Turn[], target: Target | null) {
  return turns.flatMap((turn) => {
    if (
      turn.mode !== "code" ||
      turn.target?.docId !== target?.docId ||
      turn.target?.nodeId !== target?.nodeId ||
      turn.error ||
      (turn.result && turn.result.stopReason !== "end_turn")
    )
      return [];
    const { html, code } = artifacts(turn.response);
    const png = turn.result?.screenshot;
    return html || png || code.length ? [{ turn, html, png, code }] : [];
  });
}

// Live mode is opt-in, scoped to a project and never inferred from model output.
export function localPreviewUrl(input: string, appOrigin: string): string | null {
  try {
    const url = new URL(input.trim());
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      !url.port || url.port === "0" || url.port === "1420" ||
      url.username ||
      url.password ||
      url.origin === appOrigin
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

export function deriveChatTitle(request: string, maxChars = 72): string {
  const collapsed = request.replace(/\s+/g, " ").trim();
  if (!collapsed) return "Nova conversa";
  const chars = Array.from(collapsed);
  if (chars.length <= maxChars) return collapsed;
  return chars.slice(0, maxChars).join("") + "…";
}

function clampText(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(collapsed);
  if (chars.length <= maxChars) return collapsed;
  return chars.slice(0, maxChars).join("") + "…";
}

/**
 * Builds a concise, bounded textual recap of previous turns when continuing a
 * historical chat in a fresh ACP session. Prioritizes the most recent turns.
 */
export function buildHistoryContext(turns: Turn[], maxChars = 6000): string {
  if (!turns.length) return "";
  const selected: string[] = [];
  let total = 0;
  let omitted = false;

  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    const header = turn.target
      ? `[Turno ${i + 1} · Alvo: ${clampText(turn.target.name, 80)}]`
      : `[Turno ${i + 1}]`;
    const lines = [header, `Usuário: ${clampText(turn.request, 600)}`];
    for (const steer of turn.steers ?? []) lines.push(`Usuário, durante o pedido: ${clampText(steer, 300)}`);
    const prose = responseText(turn.response);
    if (prose) {
      lines.push(`Assistente: ${clampText(prose, 800)}`);
    } else if (turn.error) {
      lines.push(`Erro anterior: ${clampText(turn.error, 300)}`);
    } else if (turn.result?.stopReason === "empty_response") {
      lines.push(`Erro anterior: ${NO_ANSWER}`);
    }
    if (turn.files.length) {
      lines.push(`Arquivos: ${turn.files.slice(0, 12).join(", ")}`);
    }
    const block = lines.join("\n");
    const separator = selected.length ? 2 : 0;
    if (total + separator + block.length > maxChars) {
      if (!selected.length) {
        selected.push(clampText(block, maxChars));
        omitted = i > 0;
      } else {
        omitted = true;
      }
      break;
    }
    selected.push(block);
    total += separator + block.length;
  }

  selected.reverse();
  if (omitted) {
    selected.unshift("[Turnos anteriores omitidos por limite de tamanho.]");
  }
  return selected.join("\n\n");
}
