import { useState } from "react";
import type { AgentMode } from "../types";
import type { AgentController } from "./useAgent";
import { TaskDialog, useAction } from "./tasks/TaskDialog";

export interface Access {
  readOnly: boolean;
  disableMcp: boolean;
  confirm: boolean;
}

export const agentNames = { code: "Código", presentation: "Apresentação", design: "Design" };

export function readAccess(key: string): Access {
  const defaults = { readOnly: false, disableMcp: false, confirm: false };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!saved) return defaults;
    return { readOnly: saved.readOnly === true, disableMcp: saved.disableMcp === true, confirm: saved.confirm === true };
  } catch {
    return defaults;
  }
}

const scope: Record<AgentMode, string> = {
  design: "Telas, componentes e tokens do Canvas. A edição de slides pertence a Apresentação.",
  presentation: "Slides editáveis no Canvas. Novos arquivos usam a extensão .slides.fig.",
  code: "Arquivos da cópia de trabalho. O MCP do Braid permite consultar o Canvas.",
};

export function AgentAccess({ agent, close, settings }: {
  agent: AgentController;
  close: () => void;
  settings: () => void;
}) {
  const { mode, access } = agent;
  const [write, setWrite] = useState(!access.readOnly);
  const [mcp, setMcp] = useState(!access.disableMcp);
  const [confirm, setConfirm] = useState(access.confirm);
  const { busy, problem, run } = useAction();
  const canWrite = write && (mode === "code" || mcp);
  return (
    <TaskDialog title={`Acessos de ${agentNames[mode]}`} about="Neste projeto" busy={busy} problem={problem} close="Cancelar"
      action={{ label: "Salvar acessos", running: "Salvando…", off: agent.busy }}
      note="Salvar encerra a conexão atual deste agente. Os novos acessos valem na próxima conexão."
      onClose={close} onSubmit={() => void run(async () => {
        await agent.saveAccess({ readOnly: !canWrite, disableMcp: !mcp, confirm });
        close();
      })}>
      <p>{scope[mode]}</p>
      <label className="flex items-center gap-2"><input type="checkbox" checked={canWrite}
        disabled={mode !== "code" && !mcp} onChange={e => setWrite(e.target.checked)} />Permitir edição</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={mcp}
        onChange={e => setMcp(e.target.checked)} />MCP do Braid</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={confirm} disabled={!canWrite}
        onChange={e => setConfirm(e.target.checked)} />Confirmar antes de enviar pedidos de edição</label>
      {!canWrite && <p className="text-xs text-muted">Somente leitura nas ferramentas do Braid. O acesso externo de um executável personalizado ou do Devin depende das restrições do próprio agente.</p>}
      <button type="button" className="text-accent hover:underline" onClick={() => { close(); settings(); }}>Configurar provedor e permissões gerais</button>
    </TaskDialog>
  );
}
