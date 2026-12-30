import type {
  AcpSessionInfo,
  AgentSetup,
  Delivery,
  DesignSystemProfile,
  MarketplaceItem,
  RepositoryItem,
  SeenItem,
  SetupItem,
  SetupPackage,
  ToolkitDefault,
} from "../types/index.ts";

const kinds: Record<string, string> = {
  skill: "Skill", mcp: "MCP", command: "Comando", agent: "Subagente", hook: "Hook", instructions: "Instruções", plugin: "Plugin",
};

/** Empty for what has no kind to show, such as the personal configuration. */
export const kindLabel = (kind: string) => kinds[kind] ?? "";

export const itemName = ({ kind, name }: { kind: string; name: string }) => [kindLabel(kind), name].filter(Boolean).join(" ");

/** Without its variable, an item is still on: it goes as soon as the person fills it in. */
export const isOn = ({ state }: SetupItem) => state === "on" || state === "needsKey";

/** Whether a server has the key of `variable`. A value that is not in the vault is of the server itself, or was given
 *  to the agent, and only a server that is on tells that it has one. */
export const keyState = ({ savedKeys, state }: Pick<SetupItem, "savedKeys" | "state">, variable: string) =>
  savedKeys.includes(variable) ? "saved" : state === "on" ? "optional" : "missing";

/** The first server of a package that only waits for its key. */
export const waitingForKey = ({ packages }: AgentSetup, key: string) =>
  packages.find((pkg) => pkg.key === key)?.items.find(({ state, keyRefusal }) => state === "needsKey" && !keyRefusal)?.id;

/** A key that changed in a default, of the server `<package>/<item>`. */
export interface DefaultKey {
  default: string;
  server: string;
}

/** Whether the sessions of this project use it. One with its own choices has its own copy. */
export const usesKey = ({ connected, defaultKey, packages }: AgentSetup, key: DefaultKey) =>
  connected && defaultKey === key.default && packages.some((pkg) =>
    pkg.inDefault && pkg.items.some((item) => `${pkg.key}/${item.id}` === key.server && isOn(item)));

/** Going back to the default takes the keys of the project out of the vault. */
export const hasOwnKeys = ({ packages }: AgentSetup) =>
  packages.some(({ inDefault, items }) => !inDefault && items.some(({ savedKeys }) => savedKeys.length));

/** The key of the default of a profile, as in `default_key` of the backend. */
export const defaultKeyOf = ({ id, spec }: Pick<DesignSystemProfile, "id" | "spec">) => spec === "shadcn-registry" ? "shadcn" : id;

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
export function packageOrigin({ known, builtin, source, version, byHand = false }:
  Pick<SetupPackage, "known" | "builtin" | "source" | "version"> & { byHand?: boolean }): string {
  if (!known && !source && !version && !byHand) return "Só o nome é conhecido neste computador";
  if (byHand) return [source, versionLabel(version), source ? "adicionado por você" : "Adicionado por você"].filter(Boolean).join(" · ");
  const from = builtin ? "Acompanha o Braid" : source || "A origem não aparece porque pode ser privada";
  return [from, versionLabel(version)].filter(Boolean).join(" · ");
}

/** The id of a hook has the digits of what it runs, so one that changed is another item of the same event. */
export const isReplaced = ({ items }: SetupPackage, ids: string[]) =>
  items.some(({ id, kind, name }) => kind === "hook" && !ids.includes(id) && ids.some((old) => old.startsWith(`hook:${name}:`)));

/** What is on in the setup that the person is looking at, to approve that and nothing else. */
export const itemsOn = ({ packages }: AgentSetup): SeenItem[] => packages.flatMap((pkg) =>
  pkg.items.filter(isOn).map((item) => ({ id: `${pkg.key}/${item.id}`, digest: pkg.digest })));

/** What connecting does in a project with the choices of a team. */
export const teamChoice = "A equipe escolheu itens neste repositório, e as escolhas dela continuam. O Braid só pode aprovar neste computador os que o padrão já tem.";
export const reconnectNote = "Reconectar inicia uma nova sessão e mantém o chat visível.";
export const nothingShared = "O padrão não tem nenhum desses itens. Conecte o projeto e revise cada um.";

const officialPlugin = "plugin:shadcn";

/** Not every agent takes these. */
const claudeOnly = ["command", "agent", "hook"];

/** What the chat says before **Conectar**: what comes from shadcn, and the names of everything else that would be
 *  turned on, each list with its label. `null` when there is nothing to offer. The choice is for every agent, so one
 *  that only takes servers has the names of the rest too, in a list apart. It can also refuse a remote server.
 *  `usesShadcn` is about the project: its default is the one of shadcn/ui also when nobody chose a profile. */
export function toolkitOffer(
  { defaultKey, connected, dismissed, customized, connects, packages }: AgentSetup,
  usesShadcn: boolean,
  onlyServers = false,
): { text: string; names: [label: string, items: string[]][] } | null {
  if (defaultKey !== "shadcn" || connected || dismissed) return null;
  if (!customized && (!usesShadcn || !connects.length)) return null;
  const plugin = packages.find((pkg) => pkg.key === officialPlugin && pkg.builtin);
  const isOfficial = ({ id }: SeenItem) => !!plugin && id.startsWith(`${plugin.key}/`);
  const taken = connects.filter(({ kind }) => !onlyServers || kind === "mcp");
  const others = taken.filter((item) => !isOfficial(item));
  const rest = connects.filter((item) => !taken.includes(item));
  const has = (kind: string) => taken.some((item) => isOfficial(item) && item.kind === kind);
  const what = has("skill") && has("mcp") ? "a skill e o MCP oficiais" : has("skill") ? "a skill oficial" : has("mcp") ? "o MCP oficial" : "";
  return {
    text: !connects.length ? nothingShared
      : !what ? "Conecte o projeto ao padrão do shadcn/ui."
      : `Conecte ${what} para o agente consultar componentes e registries.${has("mcp") ? ` O npx baixa shadcn@${plugin?.version}.` : ""}`,
    names: ([
      [onlyServers || others.some(({ kind }) => claudeOnly.includes(kind)) ? "Também entram, se o agente os aceitar:" : "Também entram:", others],
      ["Este agente só recebe MCPs. Ficam ligados só para os outros agentes:", rest],
    ] as const).filter(([, items]) => items.length).map(([label, items]) => [label, items.map(itemName)]),
  };
}

/** Empty when the MCP of shadcn is off now, or when it did start in the open session. */
export function toolkitFailure({ packages }: AgentSetup, { sent, failed }: Pick<AcpSessionInfo, "sent" | "failed">): string {
  const of = (entries: string[], id: string) => entries.some((entry) => entry.startsWith(`${officialPlugin}/${id}@`));
  const server = packages.find((pkg) => pkg.key === officialPlugin)?.items.find((item) => item.id === "mcp:shadcn");
  if (!server || !isOn(server) || !of(failed, server.id)) return "";
  return `O MCP do shadcn não iniciou. O agente segue com ${of(sent, "skill:shadcn") ? "a skill e a CLI" : "a CLI"}.`;
}

/** The included file that already has all of these instructions, while they stay out by themselves. */
export const coveredBy = ({ state, within }: Pick<RepositoryItem, "state" | "within">, repository: RepositoryItem[]) =>
  state === "included" ? undefined : repository.find((other) => other.state === "included" && within.includes(other.id));

/** What the repository has and the person did not include, or has to review again. Empty when there is nothing.
 *  An agent that only takes servers has no use for the rest, and what another file brings is not missing. */
export function leftOut({ repository }: Pick<AgentSetup, "repository">, onlyServers = false): string {
  const out = repository.filter((item) =>
    item.state !== "included" && (!onlyServers || item.kind === "mcp") && !coveredBy(item, repository));
  if (out.length > 1) return `${out.length} itens do repositório não incluídos`;
  if (!out.length) return "";
  return out[0].kind === "instructions" ? `${out[0].name} não incluído` : "1 item do repositório não incluído";
}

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

/** By id, a name for each item. While two are the same, each suffix is added to both. */
function toldApart<T extends { id: string }>(
  items: T[],
  nameOf: (item: T) => string,
  suffixes: ((item: T, order: number) => string)[],
): Map<string, string> {
  const names = new Map(items.map((item) => [item.id, nameOf(item)]));
  const repeated = (id: string) => {
    const name = names.get(id)?.toLowerCase();
    return [...names].filter(([, other]) => other.toLowerCase() === name).map(([other]) => other);
  };
  for (const suffix of suffixes) {
    const same = items.map((item) => repeated(item.id));
    items.forEach((item, index) => {
      if (same[index].length > 1) names.set(item.id, names.get(item.id) + suffix(item, same[index].indexOf(item.id)));
    });
  }
  return names;
}

const byOrder = (_: unknown, order: number) => `, ${order + 1}`;

/** By id, how to call each item so that no two have the same name. */
export const distinctNames = (items: Pick<RepositoryItem, "id" | "kind" | "name" | "path">[]) =>
  toldApart(items, itemName, [(item) => ` em ${item.path}`, byOrder]);

/** The same for the items of one package. Two hooks can have the same event. */
export const itemNames = (items: Pick<SetupItem, "id" | "kind" | "name">[]) => toldApart(items, itemName, [byOrder]);

/** By key, how to call each default. The name of a profile comes from the repository, which can give the same one to
 *  two of them, or the one of shadcn/ui. */
export const defaultNames = (defaults: ToolkitDefault[]) => toldApart(
  defaults.map(({ key, name }) => ({ id: key, name })),
  ({ id, name }) => name || `Perfil ${id}`,
  [({ id }) => id === "shadcn" ? " · do Braid" : ` · perfil ${id}`, byOrder],
);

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

/** What **Voltar ao padrão**, and **Atualizar** after a change of the default, do in a project, one by one. */
export function returnChanges(project: AgentSetup, standard: AgentSetup): { id: string; name: string; change: string }[] {
  const find = ({ packages }: AgentSetup, key: string) => packages.find((pkg) => pkg.key === key);
  const gone = project.packages.filter((pkg) => !find(standard, pkg.key));
  return [
    ...gone.map((pkg) => ({ id: pkg.key, name: itemName(pkg), change: "sai do projeto" })),
    ...standard.packages.flatMap((pkg) => {
      const own = find(project, pkg.key);
      const versions = own?.known && (own.version !== pkg.version || own.digest !== pkg.digest)
        ? [{ id: pkg.key, name: itemName(pkg), change: own.version === pkg.version ? "passa a ter o conteúdo do padrão" : `passa para a versão ${pkg.version}` }]
        : [];
      const items = pkg.items.flatMap((item) => {
        const before = own?.items.find((it) => it.id === item.id);
        if (isOn(item) === !!(before && isOn(before))) return [];
        return [{
          id: pkg.kind === "plugin" ? `${pkg.key}/${item.id}` : pkg.key,
          name: itemName(item) + (pkg.kind === "plugin" ? `, do plugin ${pkg.name}` : ""),
          change: `passa a ficar ${isOn(item) ? "ligado" : "desligado"}`,
        }];
      });
      return [...versions, ...items];
    }),
  ];
}
