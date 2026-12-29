import { useCallback, useEffect, useState } from "react";
import { plainError } from "../../agent/runProject";
import { hasOwnKeys, returnChanges } from "../../lib/agentSetup";
import { api } from "../../lib/tauri";
import type { AgentSetup } from "../../types";
import { ActionButton, Foreign } from "./controls";

/** The default with this key, to compare a project with it. It is read again when `digest`, the one that the project
 *  was told about, is another one. */
export function useStandard(key: string, digest = "") {
  const [read, setRead] = useState<{ digest: string; setup?: AgentSetup; error?: string }>();
  const load = useCallback(() => {
    let active = true;
    setRead(undefined);
    void api.getAgentSetup({ kind: "default", key }).then(
      (setup) => { if (active) setRead({ digest, setup }); },
      (error) => { if (active) setRead({ digest, error: plainError(error) }); },
    );
    return () => { active = false; };
  }, [key, digest]);
  useEffect(load, [load]);
  const current = read?.digest === digest ? read : undefined;
  return { standard: current?.setup, error: current?.error, load };
}

interface Props extends ReturnType<typeof useStandard> {
  setup: AgentSetup;
  /** Before the list. */
  lead: string;
}

/** What going back to the default does to each item of a project. */
export function ReturnChanges({ setup, standard, error, load, lead }: Props) {
  if (error !== undefined) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-danger wrap-anywhere">Não foi possível ler o padrão. {error}</p>
        <ActionButton onClick={load}>Tentar novamente</ActionButton>
      </div>
    );
  }
  if (!standard) return <p role="status">Comparando com o padrão…</p>;
  const changes = returnChanges(setup, standard);
  const lost = hasOwnKeys(setup) && (
    <p className="text-warning">As chaves informadas neste projeto saem do cofre do sistema. As do padrão continuam.</p>
  );
  if (!changes.length) return <><p>Nenhum item muda agora. O projeto passa a acompanhar as mudanças do padrão.</p>{lost}</>;
  return (
    <>
      <p>{lead}</p>
      <ul className="list-disc space-y-1 pl-4">
        {/* A package can change its version and be turned on, with the same id. */}
        {changes.map(({ id, name, change }) => (
          <li key={`${id} ${change}`}><Foreign className="font-medium text-ink">{name}</Foreign>: {change}</li>
        ))}
      </ul>
      {lost}
    </>
  );
}
