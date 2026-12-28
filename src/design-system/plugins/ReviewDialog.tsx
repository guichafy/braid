import type { ReactNode } from "react";
import { itemName } from "../../lib/agentSetup";
import { ActionDialog } from "./ActionDialog";
import { Foreign, Lines, Summary } from "./controls";

export interface ReviewItem {
  id: string;
  kind: string;
  name: string;
  /** Where it comes from, when it is not in the title. */
  origin?: string;
  summary?: string;
  /** What runs or is read, as the backend tells. It can have several lines. */
  detail?: string | null;
  /** An MCP that runs in another computer. */
  remote?: boolean;
  warnings?: string[];
  links?: ReactNode;
}

interface Props {
  title: string;
  /** What the person saw. The caller confirms exactly these. */
  items: ReviewItem[];
  confirm?: string;
  children?: ReactNode;
  pending?: boolean;
  locked?: boolean;
  error?: string;
  onConfirm: () => void;
  onClose: () => void;
}

const notes: [string, string][] = [
  ["hook", "Um hook roda sozinho, no evento dele, sem a aprovação do agente nem a sua."],
  ["mcp", "Um MCP local executa um programa neste computador, com acesso ao projeto."],
  ["remote", "Um MCP remoto roda em outro servidor, que recebe o que o agente envia a ele."],
  ["skill", "Uma skill orienta o agente e pode pedir que ele execute comandos."],
  ["command", "Um comando de plugin orienta o agente e pode pedir que ele execute outros comandos."],
  ["agent", "Um subagente trabalha com as instruções do plugin."],
  ["instructions", "As instruções entram em toda sessão de Desenvolvedor."],
];

const noteOf = ({ kind, remote }: ReviewItem) => kind === "mcp" && remote ? "remote" : kind;

/** What will run or be read, before the person approves it. */
export function ReviewDialog({ title, items, confirm = "Aprovar e ligar", children, pending = false, locked, error, onConfirm, onClose }: Props) {
  return (
    <ActionDialog title={title} confirm={confirm} pending={pending} locked={locked} error={error} onConfirm={onConfirm} onClose={onClose}>
      {notes.filter(([kind]) => items.some((item) => noteOf(item) === kind)).map(([kind, note]) => <p key={kind}>{note}</p>)}
      {children}
      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item.id}
            className={`space-y-1.5 rounded-lg border bg-workspace p-3 ${item.kind === "hook" ? "border-warning" : "border-line"}`}>
            <p className="font-semibold text-ink"><Foreign>{itemName(item)}</Foreign></p>
            {item.origin && <p className="text-xs text-muted"><Foreign>{item.origin}</Foreign></p>}
            {item.summary && <Summary kind={item.kind} text={item.summary} />}
            {item.detail && (
              <Lines text={item.detail} className="rounded-md border border-line bg-panel px-2.5 py-2 font-mono text-xs text-ink" />
            )}
            {!!item.warnings?.length && (
              <ul className="list-disc space-y-1 pl-4 text-warning">
                {item.warnings.map((warning, index) => <li key={index}><Foreign>{warning}</Foreign></li>)}
              </ul>
            )}
            {item.links && <div className="flex flex-wrap gap-3 text-xs">{item.links}</div>}
          </li>
        ))}
      </ul>
    </ActionDialog>
  );
}
