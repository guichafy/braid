import { useId } from "react";
import { itemName } from "../../lib/agentSetup";
import type { AgentSetup } from "../../types";
import { primary } from "../registryUi";
import { ActionButton, Foreign, Refusal } from "./controls";
import type { SetupChanges } from "./useAgentSetup";

interface Props {
  setup: AgentSetup;
  locked: boolean;
  changes: SetupChanges;
  onConnect: () => void;
}

const at = "connect";

/** What following the default would turn on, before the project follows it or when it has more to approve. */
export function DefaultCard({ setup, locked, changes, onConnect }: Props) {
  const heading = useId();
  const { connected, customized, connects, designSystem } = setup;
  if (connected && !connects.length) return null;
  const isEmpty = !connects.length;
  const team = customized
    ? "A equipe escolheu itens neste repositório, e as escolhas dela continuam. O Braid só pode aprovar neste computador os que o padrão já tem."
    : "";
  const text = connected
    ? customized
      ? `${team} Os outros esperam a sua revisão.`
      : `O padrão do ${designSystem} tem itens que ainda não valem aqui.`
    : customized ? team : `Este projeto ainda não segue o padrão do ${designSystem}, e o agente não recebe nenhum item dele.`;
  return (
    <section aria-labelledby={heading} className="space-y-3 rounded-xl border border-accent bg-panel p-4">
      <h2 id={heading} className="text-sm font-semibold text-ink">
        {connected ? customized ? "A equipe escolheu itens para este projeto" : "O padrão tem itens para ligar" : "Ainda não conectado"}
      </h2>
      <p>{text}</p>
      {isEmpty ? (
        <p>{customized
          ? "O padrão não tem nenhum desses itens. Conecte o projeto e revise cada um."
          : "O padrão está com tudo desligado. Conecte o projeto e ligue o que quiser."}</p>
      ) : (
        <>
          <p>{connected ? "Ao aprovar, estes itens ficam ligados:" : "Ao usar o padrão, estes itens ficam ligados e vão para o agente na próxima conexão, se ele os aceitar:"}</p>
          <ul className="list-disc space-y-0.5 pl-4 text-ink">
            {connects.map((item) => (
              <li key={item.id}>
                <Foreign>{itemName(item)}</Foreign>
                {item.id.startsWith("plugin:") && <span className="text-muted">, do plugin <Foreign>{item.from}</Foreign></span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <Refusal at={at} failure={changes.failure} />
      <ActionButton className={primary} locked={locked} onClick={onConnect}>
        {changes.pending === at ? "Aguarde…"
          : connected && customized ? "Aprovar o que o padrão já tem" : `Usar o padrão do ${designSystem}`}
      </ActionButton>
    </section>
  );
}
