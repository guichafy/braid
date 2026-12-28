import { readProjectValue, saveProjectValue } from "../lib/projectMemory.ts";
import type { AcpSessionInfo, AgentInventory, DesignToolkit, MarketplaceItem, ToolkitServer, ToolkitSkill } from "../types";
import { isSkillCommand, sentServers } from "./session.ts";

const key = "braid.autoDesignMcps";

export const autoMcps = (repo: string | null) => !!repo && readProjectValue(key, repo) === true;
export const setAutoMcps = (repo: string, enabled: boolean) => saveProjectValue(key, repo, enabled);

export function sessionResources(session: AcpSessionInfo, inventory: AgentInventory | null, toolkit?: DesignToolkit) {
  const entries = new Map<string, { name: string; kind: string; sources: Set<string> }>();
  function add(kind: string, raw: string, source: string) {
    const name = raw.replace(/^[$/]/, "");
    const id = kind + "/" + name.toLowerCase();
    const item = entries.get(id) ?? { name, kind, sources: new Set<string>() };
    item.sources.add(source);
    entries.set(id, item);
  }
  if (session.mcpAttached) add("MCP", "braid", session.mcpLive ? "Ao vivo" : "Snapshot");
  if (session.devtoolsAttached) add("MCP", "chrome-devtools", "Prévia compartilhada");
  for (const id of sentServers(session)) add("MCP", id, "Enviado pelo Braid");
  for (const skill of toolkit?.skills ?? []) {
    if (skill.active && skill.installed !== "no") add("Skill", skill.id, "Perfil do projeto");
  }
  for (const cmd of session.details.commands?.filter(isSkillCommand) ?? []) add("Skill", cmd.name, "Anunciada pelo agente");
  for (const plugin of session.details.plugins ?? []) {
    for (const skill of plugin.skills) add("Skill", skill, plugin.name);
  }
  for (const skill of inventory?.skills ?? []) add("Skill", skill.name, skill.provider || "Configuração local");
  for (const server of inventory?.servers ?? []) {
    add("MCP", server.name, server.enabled === false ? "Desativado no provedor" : server.enabled ? "Habilitado no provedor" : "Configuração local");
  }
  return [...entries.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

export function marketResource(item: MarketplaceItem): ToolkitServer | ToolkitSkill {
  const { id, source, summary, active, folder, version, pinned, verified } = item;
  const base = { id, source, summary, active, marketItem: item, warning: null };
  const tree = `https://github.com/${source}/tree/`;
  if (item.server) return {
    ...base, package: (item.npm ?? "@modelcontextprotocol/server-" + id) + "@" + version,
    docs: item.npm ? "https://github.com/" + source : tree + "main/src/" + folder,
  };
  return {
    ...base, commit: version, docs: tree + version + "/skills/" + folder, audit: "",
    installed: pinned ? "yes" : "no", offline: false, verified,
  };
}

// Only approved resources belong in the profile editor and connection settings.
export function withMarketplace(toolkit: DesignToolkit) {
  for (const item of toolkit.market.items) {
    if (!item.pinned) continue;
    const resource = marketResource(item);
    if ("package" in resource) toolkit.servers.push(resource);
    else toolkit.skills.push(resource);
  }
  return toolkit;
}
