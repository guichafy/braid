import { useEffect, useState } from "react";
import { File, Layers, MessageSquare, X } from "lucide-react";
import type { WorkspaceSnapshot } from "../types";
import { api } from "../lib/tauri";
import { TaskDialog } from "./tasks/TaskDialog";
import { captureContext, type Attachment } from "./requestContext";

function VersionDialog({ item, workspace, agent, apply, close }: {
  item: Attachment;
  workspace: WorkspaceSnapshot;
  agent: string;
  apply: (version: Attachment["version"]) => void;
  close: () => void;
}) {
  const [version, setVersion] = useState(item.version);
  const [current, setCurrent] = useState<string>();
  useEffect(() => {
    let active = true;
    void captureContext(item.source, workspace, api.readRepositoryFile)
      .then(latest => { if (active) setCurrent(latest.digest); })
      .catch(() => { if (active) setCurrent(""); });
    return () => { active = false; };
  }, [item, workspace]);

  return (
    <TaskDialog title="Qual versão enviar?" about={item.label}
      busy={false} problem="" close="Cancelar"
      action={{ label: "Aplicar ao pedido", running: "Aplicando…", off: version === "send" && !current }}
      note={`Só o agente de ${agent} recebe este contexto. A versão registrada no histórico fica fixa após o envio.`}
      onSubmit={() => apply(version)} onClose={close}>
      <fieldset className="grid gap-2 text-xs">
        <label className="flex items-center gap-2 rounded-lg border border-line p-3">
          <input type="radio" name="version" checked={version === "attach"} onChange={() => setVersion("attach")} />
          <span><strong>Fixar ao anexar</strong><br />Versão escolhida · {item.digest}</span>
        </label>
        <label className="flex items-center gap-2 rounded-lg border border-line p-3">
          <input type="radio" name="version" checked={version === "send"} disabled={!current} onChange={() => setVersion("send")} />
          <span><strong>Atualizar até o envio</strong><br />
            {current === undefined ? "Conferindo…" : !current ? "Origem indisponível"
              : current === item.digest ? "Sem alterações desde o anexo" : "Versão alterada · " + current}
          </span>
        </label>
      </fieldset>
    </TaskDialog>
  );
}

export function RequestAttachments({ items, workspace, agent, disabled, change }: {
  items: Attachment[];
  workspace: WorkspaceSnapshot;
  agent: string;
  disabled: boolean;
  change: (items: Attachment[]) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const edited = items.find(item => item.key === selected);
  return (
    <div className="request-attachments braid-scroll" role="group" aria-label="Anexos do pedido">
      {items.map(item => {
        const Icon = item.source.kind === "message" ? MessageSquare : item.source.kind === "layer" ? Layers : File;
        const name = item.source.kind === "message" ? "Mensagem · " + item.digest.slice(0, 6) : item.label;
        return (
          <div className="task-context" key={item.key}>
            <Icon />
            {item.source.kind === "message" ? <span className="truncate">{name}</span> : (
              <button type="button" title={name} className="min-w-0" aria-label={"Escolher versão de " + name}
                disabled={disabled} onClick={() => setSelected(item.key)}>
                <span className="truncate">{name}</span>
                <small className="shrink-0 text-muted">{item.version === "send" ? "Ao enviar" : "Fixa"}</small>
              </button>
            )}
            <button type="button" aria-label={"Remover " + name} disabled={disabled} onClick={() => change(items.filter(other => other !== item))}><X /></button>
          </div>
        );
      })}
      {edited && (
        <VersionDialog item={edited} workspace={workspace} agent={agent} close={() => setSelected(undefined)}
          apply={version => {
            change(items.map(item => item === edited ? { ...item, version } : item));
            setSelected(undefined);
          }} />
      )}
    </div>
  );
}
