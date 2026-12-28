import type {
  ComponentCatalog, DesignSystemProfile, DetectedShadcnConfig, ExportFacts, ExportKey, LibraryState, ScannedComponent, LibraryItem,
} from "../types/index.ts";
import { providerKey } from "./previewContext.ts";

export interface LocalGroup {
  key: ExportKey;
  root: ScannedComponent;
  base?: DetectedShadcnConfig["base"];
  parts: ScannedComponent[];
  visible: boolean;
  reason: string;
}

// Exact compound exports from the shadcn recipes. Never infer a relationship from a common stem.
import compounds from "./componentParts.json" with { type: "json" };
const knownParent = new Map<string, string>();
for (const [root, suffixes] of Object.entries(compounds)) {
  for (const suffix of suffixes.split(" ")) knownParent.set(root + suffix, root);
}

function candidate(c: ScannedComponent, facts: ExportFacts | undefined) {
  if (!c.id.startsWith("repo-") || !c.filePath.endsWith(".tsx")
    || /(^|\/)(node_modules|dist|build|__tests__|tests?|stories|pages|routes|screens)(\/|$)|\.(test|spec|stories)\.tsx$/.test(c.filePath)) return false;
  return facts ? facts.react : !/(^|\/)(page|layout|main|route|App)\.tsx$/.test(c.filePath);
}

function automatic(
  c: ScannedComponent, facts: ExportFacts | undefined, profile: DesignSystemProfile | null,
  config: DetectedShadcnConfig | null,
) {
  const section = facts?.role === "section" || (!facts && c.name.endsWith("Section")) ||
    /(^|\/)(landing|sections)\//i.test(c.filePath);
  if (section && !facts?.publicEntry && (facts?.consumerCount ?? 0) < 2) return null;
  const scopes = [profile?.packageScope, config?.uiAlias, config?.componentsAlias];
  if (facts?.componentAlias && scopes.includes(facts.componentAlias)) return "No escopo de componentes do projeto";
  if (scopes.some(scope => {
    const prefix = scope?.replace(/\/(\*)?$/, "");
    return prefix && (c.importPath === prefix || c.importPath.startsWith(prefix + "/"));
  })) return "No escopo de componentes do projeto";
  if (/(^|\/)(components|ui|shared|widgets|primitives|design-system)\//i.test(c.filePath)) return "Em pasta de componentes";
  if (facts?.publicEntry) return "Exportado pela biblioteca";
  if (profile?.catalogComponents.some(item => item.name === c.name && item.importPath === c.importPath
    && item.exportType === c.exportType)) return "Cadastrado no perfil";
  if (facts && facts.consumerCount >= 2) return "Usado em vários módulos";
  return null;
}

const byName = (a: ScannedComponent, b: ScannedComponent) =>
  a.name.localeCompare(b.name, "pt-BR") || a.filePath.localeCompare(b.filePath, "pt-BR");

export function localGroups(
  catalog: ComponentCatalog, profile: DesignSystemProfile | null, config: DetectedShadcnConfig | null,
  choices: LibraryState["choices"],
): LocalGroup[] {
  const facts = catalog.discovery?.byId;
  const candidates = catalog.localComponents.filter(c => (!facts || facts[c.id]) && candidate(c, facts?.[c.id]));
  const byId = new Map(candidates.map(c => [c.id, c]));
  const byExport = new Map(candidates.map(c => [c.filePath + "\0" + c.name, c]));
  const parts = new Map<string, ScannedComponent[]>();
  const roots = candidates.filter(c => {
    const info = facts?.[c.id];
    const rootName = knownParent.get(c.name);
    const parent = info?.parentId ? byId.get(info.parentId)
      : rootName && byExport.get(c.filePath + "\0" + rootName);
    if (parent && parent.filePath === c.filePath && parent !== c) {
      if (!parts.has(parent.id)) parts.set(parent.id, []);
      parts.get(parent.id)!.push(c);
      return false;
    }
    // BreadcrumbPage is a known part, even though the independent export would be a page.
    if (info) return info.role === "control" || info.role === "unknown" || info.role === "section";
    return !/^(App|RootLayout)$|(?:Page|Screen|Route|Provider)$/.test(c.name);
  });

  return roots.sort(byName).map(root => {
    const key = providerKey(root);
    const choice = choices[key];
    const detected = automatic(root, facts?.[root.id], profile, config);
    // A registry may use a different primitive from the project's default.
    const bases = catalog.libraries?.byFile[root.filePath];
    return {
      key, root, parts: (parts.get(root.id) ?? []).sort(byName),
      base: bases?.length === 1 ? bases[0] : config?.base,
      visible: choice ? choice === "include" : !!detected,
      reason: choice === "include" ? "Incluído manualmente" : choice === "hide" ? "Oculto manualmente"
        : detected ?? "Sem evidência suficiente de uso compartilhado",
    };
  });
}

export type { LibraryItem } from "../types/index.ts";

export interface LibraryCard {
  key: string;
  name: string;
  source: string;
  status: "installed" | "available" | "local";
  group: LocalGroup | null;
  item: LibraryItem | null;
  conflict: boolean;
}

const sourceOf = (id: string) => id.slice(0, id.lastIndexOf("/"));

export function libraryCards(
  groups: LocalGroup[], items: LibraryItem[], installs: LibraryState["installs"],
): LibraryCard[] {
  const available = new Map(items.map(item => [item.id, item]));
  const consumed = new Set<string>();
  const files = new Set(groups.map(group => group.root.filePath));
  const cards: LibraryCard[] = [];
  for (const group of groups) {
    const owner = installs[group.key];
    // One item may install several independent roots, including hidden ones.
    if (owner) consumed.add(owner);
    if (!group.visible) continue;
    cards.push({
      key: group.key, name: group.root.name, source: owner ? sourceOf(owner) : "Projeto",
      status: owner ? "installed" : "local", group, item: available.get(owner) ?? null, conflict: false,
    });
  }
  for (const [key, item] of available) {
    if (consumed.has(key)) continue;
    const slug = key.slice(key.lastIndexOf("/") + 1);
    const name = slug.split(/[-_.]/).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join("");
    cards.push({
      key, name, source: sourceOf(key), status: "available", group: null, item,
      conflict: item.destinations?.some(path => files.has(path)) ?? false,
    });
  }
  return cards.sort((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.source.localeCompare(b.source, "pt-BR"));
}

export function filterCards(
  cards: LibraryCard[], query: string, status: LibraryCard["status"] | null, source: string | null,
): LibraryCard[] {
  const search = query.trim().toLocaleLowerCase("pt-BR");
  return cards.filter(card => {
    if (status && card.status !== status || source && card.source !== source) return false;
    if (!search) return true;
    const { name, group, item } = card;
    const fields = [name, card.source, item?.id, ...item?.parts ?? [], group?.root.importPath,
      ...group?.parts.flatMap(part => [part.name, part.importPath]) ?? []];
    return fields.some(field => field?.toLocaleLowerCase("pt-BR").includes(search));
  });
}

export function installedTargets(itemId: string, groups: LocalGroup[], installs: LibraryState["installs"]): LocalGroup[] {
  return groups.filter(group => installs[group.key] === itemId);
}
