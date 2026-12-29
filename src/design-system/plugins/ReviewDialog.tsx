import type { ReactNode } from "react";
import { ActionDialog } from "./ActionDialog";
import { ReviewCard, type ReviewItem } from "./ReviewCard";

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

export const kindNotes = {
  hook: "Um hook roda sozinho, no evento dele, sem a aprovação do agente nem a sua.",
  mcp: "Um MCP local executa um programa neste computador, com acesso ao projeto.",
  remote: "Um MCP remoto roda em outro servidor, que recebe o que o agente envia a ele.",
  skill: "Uma skill orienta o agente e pode pedir que ele execute comandos.",
  command: "Um comando de plugin orienta o agente e pode pedir que ele execute outros comandos.",
  agent: "Um subagente trabalha com as instruções do plugin.",
  instructions: "As instruções entram em toda sessão de Desenvolvedor.",
};

const noteOf = ({ kind, remote }: ReviewItem) => kind === "mcp" && remote ? "remote" : kind;

/** What will run or be read, before the person approves it. */
export function ReviewDialog({ title, items, confirm = "Aprovar e ligar", children, pending = false, locked, error, onConfirm, onClose }: Props) {
  return (
    <ActionDialog title={title} confirm={confirm} pending={pending} locked={locked} error={error} onConfirm={onConfirm} onClose={onClose}>
      {Object.entries(kindNotes).filter(([kind]) => items.some((item) => noteOf(item) === kind)).map(([kind, note]) => <p key={kind}>{note}</p>)}
      {children}
      <ul className="space-y-2">{items.map((item) => <ReviewCard key={item.id} item={item} />)}</ul>
    </ActionDialog>
  );
}
