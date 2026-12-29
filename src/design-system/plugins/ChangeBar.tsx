import { useEffect, useId, useState } from "react";
import { isCodexSignIn, isDevinRepository } from "../../agent/providers";
import { plainError } from "../../agent/runProject";
import type { AgentController } from "../../agent/useAgent";
import { pendingChanges, reconnectNote } from "../../lib/agentSetup";
import type { Delivery } from "../../types";
import { primary } from "../registryUi";
import { ActionButton, Foreign } from "./controls";

interface Props {
  agent: AgentController;
  /** Without it there is nothing to compare, and the view of the agent says why. */
  delivery: Delivery | undefined;
  /** Also with the other agent at work, or with a change on its way. */
  locked: boolean;
  /** The open session started before a key changed, and what it was sent does not tell. */
  hasOldKeys: boolean;
}

/** These two wait for an answer that only the chat can ask for. */
function reasonOf(error: unknown) {
  if (isCodexSignIn(error)) return "Use Entrar no Codex, no chat de Desenvolvedor, para conectar o agente.";
  if (isDevinRepository(error)) return "Este repositório configura o Devin. Confirme no chat de Desenvolvedor para conectar o agente.";
  return plainError(error);
}

/** What the open session still does not have. It is always there, so that a screen reader hears what changes. */
export function ChangeBar({ agent, delivery, locked, hasOldKeys }: Props) {
  const { session, phase } = agent;
  const [error, setError] = useState("");
  const note = useId();
  useEffect(() => setError(""), [session.connected, session.sessionId]);
  const changes = delivery ? pendingChanges(delivery, session) : null;
  const count = changes ? changes.added.length + changes.removed.length + changes.changed.length : 0;
  const text = !session.connected ? "O agente está desconectado. Ele recebe os itens ligados quando conectar."
    : count === 1 ? "1 mudança ainda não chegou ao agente"
    : count ? `${count} mudanças ainda não chegaram ao agente`
    : hasOldKeys ? "Uma chave mudou, e isso vale a partir da próxima conexão" : "";
  const waits = session.connected && !!text;
  const connecting = phase === "connecting";
  return (
    <div role="status" className={text ? "flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-line bg-panel px-5 py-3 text-xs text-body" : ""}>
      {text && (
        <>
          <div className="min-w-0 flex-1">
            <p className={waits ? "font-medium text-ink" : ""}>{text}</p>
            {waits && <p id={note} className="text-muted">{reconnectNote}</p>}
            {error && <p className="text-danger"><Foreign>{error}</Foreign></p>}
          </div>
          <ActionButton className={primary} locked={locked || connecting} describedBy={waits ? note : undefined} onClick={() => {
            setError("");
            void agent.reconnect((err) => setError(reasonOf(err)));
          }}>
            {connecting ? "Conectando…" : session.connected ? "Reconectar" : "Conectar agente"}
          </ActionButton>
        </>
      )}
    </div>
  );
}
