import type { CustomRefusal, PackageReview, SetupItem, SetupItemKind, SetupPackage } from "../types/index.ts";
import { plainError } from "../agent/runProject.ts";
import { itemName, itemNames } from "./agentSetup.ts";

/** How to talk about a package of each kind. */
export const kindWords: Record<SetupPackage["kind"], Record<"the" | "that" | "This" | "of", string>> = {
  plugin: { the: "o plugin", that: "este plugin", This: "Este plugin", of: "do plugin" },
  skill: { the: "a skill", that: "esta skill", This: "Esta skill", of: "da skill" },
  mcp: { the: "o MCP", that: "este MCP", This: "Este MCP", of: "do MCP" },
};

/** The names and arguments of a field with one in each line. */
export const typedLines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

/** Why a review was refused, also when it is about no field. */
export function refusalOf(error: unknown): CustomRefusal {
  const { field, message, retry } = (typeof error === "object" && error || {}) as Partial<CustomRefusal>;
  if (error instanceof Error || typeof message !== "string") return { field: null, message: plainError(error) };
  return { field: field ?? null, message, ...(retry === true && { retry }) };
}

export interface ReviewedItem extends SetupItem {
  /** Not the one of another item of the plugin. */
  label: string;
  change?: "new" | "edited";
  previous?: string;
  /** Items that it uses. */
  depends: { id: string; label: string }[];
  /** The package whose server is turned off when this one is on. */
  takes?: string;
}

/** What runs without anybody asking comes first. */
const order: SetupItemKind[] = ["hook", "mcp", "skill", "command", "agent"];

/** The items of a review by what they do. In each group, what changed comes first, and then what has a warning. */
export function reviewedItems({ package: pkg, changes, depends, taken }: PackageReview) {
  const labels = itemNames(pkg.items);
  const changed = new Map(changes?.items.map((edit) => [edit.id, edit]));
  const items = pkg.items.map((item): ReviewedItem => ({
    ...item,
    label: labels.get(item.id)!,
    ...changed.get(item.id),
    depends: depends.filter(({ id }) => id === item.id).map((link) => ({ id: link.with, label: labels.get(link.with) ?? link.with })),
    takes: taken.find(({ id }) => id === item.id)?.with,
  }));
  const weight = ({ change, warnings }: ReviewedItem) => (change ? 0 : 2) + (warnings.length ? 0 : 1);
  const of = (kind: SetupItemKind, remote = false) =>
    items.filter((item) => item.kind === kind && item.remote === remote).sort((a, b) => weight(a) - weight(b));
  return { hooks: of("hook"), local: of("mcp"), remote: of("mcp", true), skills: of("skill"), commands: of("command"), agents: of("agent") };
}

export interface UpdateSummary {
  /** The approved files were lost, and there is nothing to compare with. */
  unknown: boolean;
  /** Nothing in the package changed. */
  nothing: boolean;
  previousRepository: string | null;
  items: { key: string; label: string; change: "new" | "edited" | "removed" }[];
  files: { path: string; change: "new" | "edited" | "removed" }[];
  /** `files` only has the first ones. */
  total: number;
}

/** `null` in the first installation. */
export function updateSummary({ update, changes, previousRepository, removed, package: pkg }: PackageReview): UpdateSummary | null {
  if (!update) return null;
  const labels = itemNames(pkg.items);
  const items = [
    ...(changes?.items ?? []).map(({ id, change }) => ({
      key: id, kind: pkg.items.find((item) => item.id === id)?.kind ?? "skill", label: labels.get(id) ?? id, change,
    })),
    ...removed.map((item, index) => ({ key: `removed-${index}`, kind: item.kind, label: itemName(item), change: "removed" as const })),
  ].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const { files, total } = changes ?? { files: [], total: 0 };
  return {
    unknown: !changes, nothing: !!changes && !items.length && !files.length && !total && !previousRepository,
    previousRepository, items: items.map(({ key, label, change }) => ({ key, label, change })), files, total,
  };
}

const plural: Record<SetupItemKind, [string, string]> = {
  hook: ["hook", "hooks"], mcp: ["MCP", "MCPs"], skill: ["skill", "skills"], command: ["comando", "comandos"], agent: ["subagente", "subagentes"],
};

/** Such as `1 hook, 2 MCPs e 1 skill`. Empty without items. */
export function counted(items: Pick<SetupItem, "kind">[]): string {
  const parts = order.flatMap((kind) => {
    const count = items.filter((item) => item.kind === kind).length;
    return count ? [`${count} ${plural[kind][count === 1 ? 0 : 1]}`] : [];
  });
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)}`;
}

/** What each agent gets of what is on now. A server without its key goes to none of them, and `waits` tells that
 *  the agent will get one. */
export function receivedBy({ agents, package: pkg }: PackageReview, on: ReadonlySet<string>) {
  const isWaiting = (item: SetupItem) => item.state === "needsKey";
  const chosen = pkg.items.filter((item) => on.has(item.id));
  const sent = chosen.filter((item) => !isWaiting(item));
  return agents.map(({ name, receives }) => ({
    name,
    receives: counted(sent.filter((item) => receives.includes(item.id))),
    misses: counted(sent.filter((item) => !receives.includes(item.id))),
    waits: chosen.some((item) => isWaiting(item) && receives.includes(item.id)),
  }));
}

const events: Record<string, string> = {
  SessionStart: "quando a sessão começa ou é retomada",
  SessionEnd: "quando a sessão termina",
  UserPromptSubmit: "a cada pedido enviado ao agente",
  PreToolUse: "antes de o agente usar uma ferramenta",
  PostToolUse: "depois que o agente usa uma ferramenta",
  PostToolUseFailure: "quando uma ferramenta falha",
  PermissionRequest: "quando o agente pede uma permissão",
  Notification: "quando o agente envia um aviso",
  Stop: "quando o agente termina uma resposta",
  SubagentStart: "quando um subagente começa",
  SubagentStop: "quando um subagente termina",
  PreCompact: "antes de o agente resumir a conversa",
};

/** When a hook runs, in plain words. Empty for an event that nobody here knows. */
export const eventNote = (event: string) => Object.hasOwn(events, event) ? events[event] : "";
