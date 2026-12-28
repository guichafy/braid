import { useCallback, useEffect, useState } from "react";
import { plainError } from "../../agent/runProject";
import { itemsOn, returnChanges } from "../../lib/agentSetup";
import { api } from "../../lib/tauri";
import type { AgentSetup, SeenItem } from "../../types";
import { ActionDialog } from "./ActionDialog";
import { ActionButton, Foreign } from "./controls";

interface Props {
  setup: AgentSetup;
  pending: boolean;
  locked: boolean;
  error?: string;
  /** With what the default was seen to have on. */
  onConfirm: (seen: SeenItem[]) => void;
  onClose: () => void;
}

/** What the person loses by going back to the default. */
export function ReturnDialog({ setup, pending, locked, error, onConfirm, onClose }: Props) {
  const [standard, setStandard] = useState<AgentSetup>();
  const [loadError, setLoadError] = useState("");
  const load = useCallback(() => {
    let active = true;
    setLoadError("");
    setStandard(undefined);
    void api.getAgentSetup({ kind: "default", key: setup.defaultKey }).then(
      (answer) => { if (active) setStandard(answer); },
      (err) => { if (active) setLoadError(plainError(err)); },
    );
    return () => { active = false; };
  }, [setup.defaultKey]);
  useEffect(load, [load]);
  // The default may be why it was refused.
  useEffect(() => error ? load() : undefined, [error, load]);
  const lost = standard && returnChanges(setup, standard);
  return (
    <ActionDialog title={`Voltar ao padrão do ${setup.designSystem}?`} confirm="Voltar ao padrão" pending={pending} locked={locked || !lost}
      error={error} onConfirm={() => standard && onConfirm(itemsOn(standard))} onClose={onClose}>
      {loadError ? (
        <div role="alert" className="space-y-2">
          <p className="text-danger wrap-anywhere">Não foi possível ler o padrão. {loadError}</p>
          <ActionButton onClick={load}>Tentar novamente</ActionButton>
        </div>
      ) : !lost ? <p role="status">Comparando com o padrão…</p> : lost.length ? (
        <>
          <p>Estas escolhas do projeto se perdem:</p>
          <ul className="list-disc space-y-1 pl-4">
            {lost.map((item) => (
              <li key={item.id}><Foreign className="font-medium text-ink">{item.name}</Foreign>: {item.change}</li>
            ))}
          </ul>
        </>
      ) : <p>Nenhum item muda agora. O projeto passa a acompanhar as mudanças do padrão.</p>}
      <p>
        As escolhas saem de <code>.braid/design-systems.json</code>, que a equipe recebe pelo repositório. Os itens
        encontrados no repositório e o MCP do Braid continuam como estão.
      </p>
    </ActionDialog>
  );
}
