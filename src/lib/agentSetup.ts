import type {
  AcpSessionInfo,
  AgentSetup,
  Delivery,
  MarketplaceItem,
  RepositoryItem,
  SeenItem,
  SetupItem,
  SetupPackage,
} from "../types/index.ts";

const kinds: Record<string, string> = {
  skill: "Skill", mcp: "MCP", command: "Comando", agent: "Subagente", hook: "Hook", instructions: "Instruções", plugin: "Plugin",
};

/** Empty for what has no kind to show, such as the personal configuration. */
export const kindLabel = (kind: string) => kinds[kind] ?? "";

export const itemName = ({ kind, name }: { kind: string; name: string }) => [kindLabel(kind), name].filter(Boolean).join(" ");

/** Without its variable, an item is still on: it goes as soon as the person fills it in. */
export const isOn = ({ state }: SetupItem) => state === "on" || state === "needsKey";

export function setupStatus(setup: AgentSetup): string {
  if (!setup.connected) return "Ainda não conectado";
  return setup.customized ? "Personalizado neste projeto" : `Segue o padrão do ${setup.designSystem}`;
}

/** Empty when every item is on. */
export function activeLabel({ items }: SetupPackage): string {
  const on = items.filter(isOn).length;
  if (on === items.length) return "";
  return `${on} de ${items.length} ${items.length === 1 ? "item ativo" : "itens ativos"}`;
}

/** A commit is longer than what helps to compare it. */
export const versionLabel = (version: string) =>
  /^[0-9a-f]{40}$/.test(version) ? `commit ${version.slice(0, 7)}` : version && `versão ${version}`;

/** Where a package comes from, also when that is not known or cannot be shown. */
export function packageOrigin({ known, builtin, source, version }: Pick<SetupPackage, "known" | "builtin" | "source" | "version">): string {
  if (!known && !source && !version) return "Só o nome é conhecido neste computador";
  const from = builtin ? "Acompanha o Braid" : source || "A origem não aparece porque pode ser privada";
  return [from, versionLabel(version)].filter(Boolean).join(" · ");
}

/** The id of a hook has the digits of what it runs, so one that changed is another item of the same event. */
export const isReplaced = ({ items }: SetupPackage, ids: string[]) =>
  items.some(({ id, kind, name }) => kind === "hook" && !ids.includes(id) && ids.some((old) => old.startsWith(`hook:${name}:`)));

/** What is on in the setup that the person is looking at, to approve that and nothing else. */
export const itemsOn = ({ packages }: AgentSetup): SeenItem[] => packages.flatMap((pkg) =>
  pkg.items.filter(isOn).map((item) => ({ id: `${pkg.key}/${item.id}`, digest: pkg.digest })));

/** An entry is `<id>@<digits of its content>`, and a name can have the separator too. */
function contents(entries: string[]) {
  return new Map(entries.map((entry) => {
    const at = entry.lastIndexOf("@");
    return [entry.slice(0, at), entry.slice(at + 1)] as const;
  }));
}

/** What the open session still has in another way. */
export function pendingChanges(
  delivery: Delivery,
  session: Pick<AcpSessionInfo, "connected" | "sent">,
): { added: string[]; removed: string[]; changed: string[] } {
  if (!session.connected) return { added: [], removed: [], changed: [] };
  const next = contents(delivery.sent.map((entry) => entry.id));
  const now = contents(session.sent);
  return {
    added: [...next.keys()].filter((id) => !now.has(id)),
    removed: [...now.keys()].filter((id) => !next.has(id)),
    changed: [...next.keys()].filter((id) => now.has(id) && now.get(id) !== next.get(id)),
  };
}

/** By id, how to call each item so that no two have the same name. */
export function distinctNames(items: Pick<RepositoryItem, "id" | "kind" | "name" | "path">[]): Map<string, string> {
  const names = new Map(items.map((item) => [item.id, itemName(item)]));
  const repeated = (id: string) => {
    const name = names.get(id)?.toLowerCase();
    return [...names].filter(([, other]) => other.toLowerCase() === name).map(([other]) => other);
  };
  for (const suffix of [
    (item: { path: string }) => ` em ${item.path}`,
    (_: unknown, order: number) => `, ${order + 1}`,
  ]) {
    const same = items.map((item) => repeated(item.id));
    items.forEach((item, index) => {
      if (same[index].length > 1) names.set(item.id, names.get(item.id) + suffix(item, same[index].indexOf(item.id)));
    });
  }
  return names;
}

/** By id, how to call each entry of a delivery. The copies of a skill keep the names that the repository list gives them. */
export function deliveryNames({ sent, left }: Delivery, repository: Parameters<typeof distinctNames>[0]): Map<string, string> {
  const own = distinctNames(repository);
  return new Map([...sent, ...left].map((entry) => {
    const id = entry.id.slice(0, entry.id.lastIndexOf("@"));
    const found = id.startsWith("repository/") ? own.get(id.slice("repository/".length)) : undefined;
    return [entry.id, found ?? itemName(entry)];
  }));
}

export const marketKey = ({ id, server }: Pick<MarketplaceItem, "id" | "server">) => `${server ? "mcp" : "skill"}:${id}`;

/** `taken`: another source already gave this name to something here, and a name means one thing in a project. */
export function marketState(
  setup: AgentSetup,
  item: Pick<MarketplaceItem, "id" | "server" | "source">,
): "installed" | "taken" | "available" {
  const known = setup.connected && setup.packages.find((pkg) => pkg.key === marketKey(item) && pkg.known);
  if (!known) return "available";
  return known.source === item.source ? "installed" : "taken";
}

/** What **Voltar ao padrão** changes in a project, one by one. */
export function returnChanges(project: AgentSetup, standard: AgentSetup): { id: string; name: string; change: string }[] {
  const find = ({ packages }: AgentSetup, key: string) => packages.find((pkg) => pkg.key === key);
  const gone = project.packages.filter((pkg) => !find(standard, pkg.key));
  return [
    ...gone.map((pkg) => ({ id: pkg.key, name: itemName(pkg), change: "sai do projeto" })),
    ...standard.packages.flatMap((pkg) => {
      const own = find(project, pkg.key);
      const versions = own?.known && (own.version !== pkg.version || own.digest !== pkg.digest)
        ? [{ id: pkg.key, name: itemName(pkg), change: own.version === pkg.version ? "volta ao conteúdo do padrão" : `volta à versão ${pkg.version}` }]
        : [];
      const items = pkg.items.flatMap((item) => {
        const before = own?.items.find((it) => it.id === item.id);
        if (isOn(item) === !!(before && isOn(before))) return [];
        return [{
          id: pkg.kind === "plugin" ? `${pkg.key}/${item.id}` : pkg.key,
          name: itemName(item) + (pkg.kind === "plugin" ? `, do plugin ${pkg.name}` : ""),
          change: `volta a ficar ${isOn(item) ? "ligado" : "desligado"}`,
        }];
      });
      return [...versions, ...items];
    }),
  ];
}
