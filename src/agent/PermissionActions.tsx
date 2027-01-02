import { useState } from "react";
import type { AcpUiEvent, PermissionOption } from "../types";

type Permission = Extract<AcpUiEvent, { eventType: "permission_request" }>;

/** Claude Code names the call with the whole command, which the input repeats. The card shows it once. */
export function permissionCard(permission: Permission): { permission: Permission; details: string[] } {
  const { title, description, full_command } = permission;
  try {
    const { command, ...rest } = JSON.parse(description ?? "");
    const start = command.replace(/…$/, "");
    if (start && title.startsWith(start)) {
      return {
        permission: { ...permission, title: "Rodar este comando?", full_command: null },
        details: [full_command ?? command, ...(Object.keys(rest).length ? [JSON.stringify(rest, null, 2)] : [])],
      };
    }
  } catch {
    // Not the input of a command.
  }
  return { permission, details: description ? [description] : [] };
}

export function PermissionActions({ permission, respond }: {
  permission: Permission;
  respond: (optionId: string | null) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const { options } = permission;
  const inputs = [
    { label: "Comando completo", summary: "Ver comando completo", text: permission.full_command },
    { label: "Função JavaScript completa", summary: "Ver função JavaScript completa", text: permission.full_function },
  ];
  const once = options.filter((o) => o.kind.endsWith("_once"));
  const other = options.filter((o) => !o.kind.endsWith("_once"));
  const choose = async (id: string | null) => {
    if (pending) return;
    setPending(true);
    try {
      await respond(id);
    } finally {
      setPending(false);
    }
  };
  const action = (option: PermissionOption) => (
    <button
      key={option.optionId}
      disabled={pending}
      data-permission={option.kind}
      className={option.kind === "allow_once" ? "primary" : "text-left"}
      onClick={() => void choose(option.optionId)}
    >
      {option.kind === "allow_once" && /^(allow( once)?|yes)$/i.test(option.name)
        ? "Permitir uma vez"
        : option.kind === "reject_once" && /^((reject|deny)( once)?|no)$/i.test(option.name)
          ? "Recusar"
          : option.name}
    </button>
  );

  return (
    <>
      {inputs.map(({ label, summary, text }) => text && (
        <details key={label} className="mt-1 text-xs text-body">
          <summary className="py-1 font-medium">{summary}</summary>
          <pre
            role="region"
            aria-label={label}
            tabIndex={0}
            className="braid-scroll my-1 max-h-48 overflow-auto rounded-md border border-line bg-panel p-2 whitespace-pre-wrap wrap-anywhere select-text"
          >{text}</pre>
        </details>
      ))}
      <div className="agent-answers flex flex-wrap gap-1 py-1.5">
        {once.map(action)}
        {!options.some((o) => o.kind === "reject_once") && (
          <button disabled={pending} onClick={() => void choose(null)}>Recusar</button>
        )}
      </div>
      {other.length > 0 && (
        <details className="text-body">
          <summary className="py-1 text-xs">Outras opções de permissão</summary>
          <div className="flex flex-col items-start gap-1">{other.map(action)}</div>
        </details>
      )}
    </>
  );
}
