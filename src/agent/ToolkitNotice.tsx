import { useEffect, useId, useRef } from "react";
import { ArrowUpRight, LoaderCircle, Plug, TriangleAlert } from "lucide-react";
import { Foreign, Refusal } from "../design-system/plugins/controls";
import { useAgentSetup } from "../design-system/plugins/useAgentSetup";
import { leftOut, reconnectNote, teamChoice, toolkitFailure, toolkitOffer } from "../lib/agentSetup";
import { api } from "../lib/tauri";
import type { AcpHarnessConfig } from "../types";
import { resolveProvider } from "./providers";
import type { AgentController } from "./useAgent";

interface Props {
  agent: AgentController;
  config: AcpHarnessConfig;
  /** The project really has it, and not only the profile that a project starts with. */
  usesShadcn: boolean;
  visible: boolean;
  /** Another number when a default changed in Settings. */
  defaultsRevision: number;
  /** Why the backend would refuse changes and connections now. Empty when it would not. */
  wait: string;
  /** Another card of the chat waits for an answer, without which there is no connection. */
  covered: boolean;
  onPlugins: (toRepository: boolean) => void;
  /** The card left with the focus. */
  onLeave: () => void;
}

const button = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium aria-disabled:cursor-default aria-disabled:opacity-60";
const primary = `${button} bg-action text-white not-aria-disabled:hover:bg-action-hover`;
const secondary = `${button} border border-line bg-panel text-body not-aria-disabled:hover:bg-hover`;

/**
 * What Desenvolvedor says about the items of the project: the offer of the default of shadcn/ui, its server that did
 * not start, and what the repository has that is not included. The parent mounts it again for another project,
 * profile or agent.
 */
export function ToolkitNotice({ agent, config, usesShadcn, visible, defaultsRevision, wait, covered, onPlugins, onLeave }: Props) {
  const { setup, changes } = useAgentSetup({ config, busy: !!wait, visible, revision: defaultsRevision });
  const { session, reconnection } = agent;
  const acted = useRef(false);
  const note = useId();

  const onlyServers = resolveProvider(config) === "custom";
  const offer = setup && toolkitOffer(setup, usesShadcn, onlyServers);
  const missing = session.connected ? session.missingNode : undefined;
  const node = missing?.length
    ? `${missing.length === 1 ? `O MCP ${missing[0]} precisa` : `Os MCPs ${missing.join(", ")} precisam`} do Node.js. Instale em nodejs.org e reconecte o agente.`
    : "";
  const shadcn = setup && session.connected ? toolkitFailure(setup, session) : "";
  const failure = [node, shadcn].filter(Boolean).join(" ");
  // What is on its way comes before the offer of another profile, and a failure does not hide that offer.
  const card = covered ? ""
    : reconnection && reconnection.state !== "failed" ? "connecting"
    : offer ? "offer" : reconnection ? "error" : failure ? "failure" : "";
  const left = setup && !covered ? leftOut(setup, onlyServers) : "";

  useEffect(() => {
    if (card || !acted.current) return;
    acted.current = false;
    if (visible && document.activeElement === document.body) onLeave();
  }, [card, visible]);

  const queued = card === "connecting" && reconnection?.state === "waiting" && !!wait;
  const working = !queued && (card === "connecting" || changes.pending === "connect");
  const waits = !!wait || card === "connecting" || !!changes.pending;
  const reason = working ? undefined : wait || undefined;
  const reconnects = session.connected && (card === "offer" || card === "failure");
  const act = (task: () => void) => () => {
    if (waits) return;
    acted.current = true;
    task();
  };
  const connect = act(() => {
    if (card !== "offer" || !setup) return agent.requestReconnection();
    void changes.change("connect", async () => {
      const next = await api.connectToolkit(setup.connects);
      // Asked for here because this card can be gone by now, with another profile.
      agent.requestReconnection();
      return next;
    });
  });
  const label = {
    offer: usesShadcn ? "Este projeto usa shadcn/ui" : "Plugins escolhidos pela equipe",
    connecting: queued ? "Conexão em espera" : "Conectando o agente",
    error: "O agente não conectou", failure: node ? "Instalar Node.js" : "MCP do shadcn",
  };

  return (
    <>
      {card && (
        <section aria-label={label[card]} data-plain className="shrink-0 space-y-2 border-b border-line px-4 py-3 text-left text-xs text-body">
          {card === "failure" ? (
            <p role="status" className="braid-scroll flex max-h-24 gap-2 overflow-auto text-ink [overflow-wrap:anywhere]">
              <TriangleAlert size={15} className="mt-px shrink-0 text-warning" aria-hidden="true" />{failure}
            </p>
          ) : (
            <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink"><Plug size={15} aria-hidden="true" />{label[card]}</h3>
          )}
          {card === "offer" && offer && (
            <>
              {setup?.customized && <p>{teamChoice}</p>}
              <p>{offer.text}</p>
              {!!offer.names.length && (
                // The keyboard can scroll a long one: every name counts before the choice.
                <div role="group" aria-label="Itens que ficam ligados" tabIndex={0} className="braid-scroll scroll-more max-h-24 space-y-1 overflow-auto">
                  {offer.names.map(([lead, names]) => (
                    <p key={lead}>
                      {lead} {names.map((name, index) => <span key={index}>{index > 0 && ", "}<Foreign>{name}</Foreign></span>)}.
                    </p>
                  ))}
                </div>
              )}
              <Refusal at="connect" failure={changes.failure} />
              <Refusal at="dismiss" failure={changes.failure} />
            </>
          )}
          {card === "connecting" && <p role="status">{queued ? `${wait} A conexão começa em seguida.` : "A conversa continua aqui."}</p>}
          {card === "error" && (
            <>
              <p>A conversa e as escolhas do projeto continuam aqui.</p>
              <p role="alert" className="text-danger"><Foreign>{reconnection?.error ?? ""}</Foreign></p>
            </>
          )}
          {reconnects && <p id={note} className="text-muted">{reconnectNote}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {/* The same button until the end, and not `disabled`, so that it keeps the focus. */}
            <button type="button" aria-disabled={waits || undefined} title={reason} aria-describedby={reconnects && !reason ? note : undefined}
              onClick={connect} className={card === "failure" ? secondary : primary}>
              {working && <LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" />}
              {working ? "Conectando…" : card === "offer" || queued ? "Conectar" : "Tentar de novo"}
            </button>
            {card === "offer" && <button type="button" className={secondary} onClick={() => onPlugins(false)}>Ver detalhes</button>}
            {card === "offer" && (
              <button type="button" className={secondary} aria-disabled={waits || undefined} title={reason}
                onClick={act(() => void changes.change("dismiss", api.dismissToolkit))}>
                Agora não
              </button>
            )}
          </div>
        </section>
      )}
      {left && (
        <div data-plain className="shrink-0 border-b border-line">
          <button type="button" title="Abrir Encontrados no repositório, em Plugins" onClick={() => onPlugins(true)}
            className="flex w-full items-center gap-1.5 px-4 py-1.5 text-left text-[11px] text-muted hover:bg-hover hover:text-ink">
            <Foreign className="min-w-0 flex-1 truncate">{left}</Foreign>
            <ArrowUpRight size={13} className="shrink-0" aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}
