import { useEffect } from "react";
import { itemsOn } from "../../lib/agentSetup";
import type { AgentSetup, SeenItem } from "../../types";
import { ActionDialog } from "./ActionDialog";
import { ReturnChanges, useStandard } from "./ReturnChanges";

interface Props {
  setup: AgentSetup;
  pending: boolean;
  locked: boolean;
  error?: string;
  /** With what the default was seen to have on. */
  onConfirm: (seen: SeenItem[]) => void;
  onClose: () => void;
}

/** Asks before a project goes back to the default. */
export function ReturnDialog({ setup, pending, locked, error, onConfirm, onClose }: Props) {
  const reading = useStandard(setup.defaultKey);
  const { standard, load } = reading;
  // The default may be why it was refused.
  useEffect(() => error ? load() : undefined, [error, load]);
  return (
    <ActionDialog title={`Voltar ao padrão do ${setup.designSystem}?`} confirm="Voltar ao padrão" pending={pending} locked={locked || !standard}
      error={error} onConfirm={() => standard && onConfirm(itemsOn(standard))} onClose={onClose}>
      <ReturnChanges {...reading} setup={setup} lead="Ao voltar, isto muda no projeto:" />
      <p>
        As escolhas saem de <code>.braid/design-systems.json</code>, que a equipe recebe pelo repositório. Os itens
        encontrados no repositório e o MCP do Braid continuam como estão.
      </p>
    </ActionDialog>
  );
}
