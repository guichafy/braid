import { RefreshCw } from "lucide-react";
import { isDevinCloud, isDevinSandbox, resolveProvider } from "../../agent/providers";
import { deliveryNames, itemName } from "../../lib/agentSetup";
import type { AcpHarnessConfig, AcpSessionInfo, Delivery, DeliveryEntry, RepositoryItem } from "../../types";
import { ActionButton, Foreign, Group, rows } from "./controls";

interface Props {
  delivery: Delivery | undefined;
  repository: RepositoryItem[];
  error: string;
  loading: boolean;
  config: AcpHarnessConfig;
  session: AcpSessionInfo;
  onReload: () => void;
}

/** What the next session of Desenvolvedor gets, and why the rest stays out. */
export function DeliveryView({ delivery, repository, error, loading, config, session, onReload }: Props) {
  const names = delivery && deliveryNames(delivery, repository);
  const reload = (
    <ActionButton locked={loading} onClick={onReload}
      icon={<RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden="true" />}>
      {error ? "Tentar novamente" : "Atualizar lista"}
    </ActionButton>
  );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1">
          {delivery
            ? <>Na próxima conexão de Desenvolvedor, o agente é: <strong className="text-ink">{delivery.agent}</strong>.</>
            : "A próxima conexão de Desenvolvedor define o que o agente recebe."}
        </p>
        {reload}
      </div>
      {error && (
        <div role="alert" className="rounded-xl border border-line bg-panel p-4">
          <p className="font-semibold text-ink">Não foi possível montar a lista do que o agente recebe.</p>
          <p className="text-danger"><Foreign>{error}</Foreign></p>
          <p>Suas escolhas em Instalados continuam salvas.</p>
        </div>
      )}
      {!delivery && !error && <p role="status">Montando a lista…</p>}
      {delivery && names && (
        <>
          <Limits delivery={delivery} config={config} />
          <Group title="Vai para o agente" note={!delivery.sent.length && "Nenhum item vai para este agente."}>
            {!!delivery.sent.length && <Entries entries={delivery.sent} names={names} />}
          </Group>
          {session.devtoolsAttached && (
            <p>Nesta sessão, o agente também usa o MCP <strong className="text-ink">chrome-devtools</strong>, porque você compartilhou a prévia com ele.</p>
          )}
          <Group title="Fica de fora" note={!delivery.left.length && "Nada do que o Braid conhece fica de fora."}>
            {!!delivery.left.length && <Entries entries={delivery.left} names={names} />}
          </Group>
        </>
      )}
    </>
  );
}

/** What Braid cannot promise about this agent. */
function Limits({ delivery, config }: { delivery: Delivery; config: AcpHarnessConfig }) {
  const custom = !config.useMockAgent && resolveProvider(config) === "custom";
  if (!delivery.partial && !custom) return null;
  return (
    <p className="rounded-xl border border-line bg-panel p-4">
      {custom
        ? "O Braid não controla a configuração deste agente. Ele pode usar skills, MCPs e instruções que não aparecem aqui."
        : isDevinCloud(config) || isDevinSandbox(config)
          ? "O Braid não envia itens ao Devin neste modo. O que é da sua conta do Devin pode chegar a ele mesmo assim."
          : "Skills e subagentes de ~/.agents, regras de ~/.devin e plugins da sua conta do Devin podem chegar a este agente mesmo sem aparecer aqui."}
    </p>
  );
}

const Entries = ({ entries, names }: { entries: DeliveryEntry[]; names: Map<string, string> }) => (
  <ul className={rows}>
    {entries.map((entry) => (
      <li key={entry.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-4 py-2.5">
        <span className="min-w-40 flex-1">
          <Foreign className="font-medium text-ink">{names.get(entry.id) ?? itemName(entry)}</Foreign>
          <span className="block text-muted"><Foreign>{entry.from}</Foreign></span>
        </span>
        {entry.reason && <span className="min-w-40 flex-1"><Foreign>{entry.reason}</Foreign></span>}
      </li>
    ))}
  </ul>
);
