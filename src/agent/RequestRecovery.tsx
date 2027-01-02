import { useState } from "react";
import type { WorkspaceSnapshot } from "../types";
import { Names, TaskDialog, useAction } from "./tasks/TaskDialog";
import { recoveryStatus, type Turn } from "./turn";
import type { AgentController } from "./useAgent";

type Props = { agent: AgentController; workspace: WorkspaceSnapshot; blocked?: string };

export function RequestRecovery(props: Props) {
  const { agent, workspace } = props;
  const turn = agent.turns.at(-1);
  if (!turn || agent.phase === "installing" || agent.needsSignIn || agent.devinRefusals) return null;
  const active = agent.activeTurnId === turn.id;
  if (active ? !!turn.result : agent.busy || !recoveryStatus(turn)) return null;
  // A late verification can only open the review of the turn it checked.
  const key = JSON.stringify([workspace.task?.id, agent.mode, agent.activeChatId, turn.id, active]);
  return <Request key={key} {...props} turn={turn} active={active} />;
}

function Request({ agent, workspace, blocked, turn, active }: Props & { turn: Turn; active: boolean }) {
  const [review, setReview] = useState(false);
  const check = useAction();
  const cancelled = recoveryStatus(turn) === "cancelled";
  const cancelling = agent.phase === "cancelling";
  const managing = active && !agent.needsVerification;
  const label = !active ? (cancelled ? "Pedido cancelado" : "Pedido interrompido")
    : agent.needsVerification ? "Conexão perdida" : cancelling ? "Cancelando…" : "Em andamento";
  const mode = agent.mode === "code" ? "Código" : agent.mode === "design" ? "Design" : "Apresentação";
  const problem = review ? blocked || agent.resumeProblem(turn, workspace) : "";
  const files = [...new Set([...turn.files, ...(turn.result?.task?.files ?? []).map((file) => file.path)])];

  function verify() {
    void check.run(async () => {
      if (!await agent.verifyTurn(turn)) {
        check.setProblem("A tarefa ainda está ocupada. Verifique novamente.");
        return;
      }
      setReview(true);
    });
  }

  return (
    <div className="shrink-0 border-b border-line bg-panel px-3 py-1.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="text-muted">{label}</span>
        {(!cancelling || agent.needsVerification) && (
          <button type="button" className="font-medium text-accent hover:underline disabled:opacity-50"
            disabled={check.busy} onClick={managing ? agent.requestCancel : verify}>
            {managing ? "Gerenciar pedido" : check.busy ? "Verificando…" : cancelled ? "Revisar e retomar" : "Verificar execução"}
          </button>
        )}
      </div>
      {check.problem && <p className="mt-1 text-danger" role="alert">{check.problem}</p>}
      {((active && agent.cancelRequest === turn.id) || review) && (
        <TaskDialog
          title={active ? "Pedido em andamento" : "Retomar pedido"}
          about={`${workspace.task?.title ?? "Conversa livre"} · ${mode}`}
          busy={check.busy}
          problem={problem}
          close={active ? "Continuar executando" : "Voltar"}
          note={active
            ? "As alterações já feitas serão mantidas. As outras tarefas continuam em execução."
            : "O agente vai conferir o que já foi feito e continuar com o contexto deste pedido. Seu rascunho será preservado."}
          action={active
            ? { label: "Cancelar pedido", running: "Cancelando…", danger: true }
            : { label: "Retomar pedido", running: "Retomando…", off: !!problem }}
          onClose={() => active ? agent.dismissCancel() : setReview(false)}
          onSubmit={() => {
            if (active) {
              agent.dismissCancel();
              void agent.cancel();
            } else {
              setReview(false);
              agent.resume(turn, workspace);
            }
          }}
        >
          <p className="whitespace-pre-wrap">{turn.request}</p>
          {turn.target && <p>Camada · {turn.target.name}</p>}
          {!!turn.plan.length && (
            <ul aria-label="Progresso do pedido">{turn.plan.map((step, index) =>
              <li key={index}>{step.status === "completed" ? "✓" : "·"} {step.content}</li>)}</ul>
          )}
          {files.length > 0 && <div>Arquivos alterados<Names label="Arquivos alterados" names={files} /></div>}
          {turn.response && <details><summary>Resposta parcial</summary><p className="whitespace-pre-wrap">{turn.response}</p></details>}
        </TaskDialog>
      )}
    </div>
  );
}
