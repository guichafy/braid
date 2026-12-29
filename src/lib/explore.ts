import type { AgentSetup, MarketplaceItem, MarketplacePlugin, UnavailableSource } from "../types/index.ts";
import { itemName, marketState } from "./agentSetup.ts";

/** One row of **Explorar**. */
export type Offer = {
  key: string;
  /** With its kind, because a skill and a plugin can have the same name, and with its source when it repeats. */
  label: string;
  isRepeated: boolean;
  name: string;
  source: string;
  /** What the search looks at. */
  text: string;
  installed: boolean;
  /** Braid cannot install it. */
  blocked: boolean;
} & ({ kind: "skill" | "mcp"; item: MarketplaceItem } | { kind: "plugin"; plugin: MarketplacePlugin });

export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const { compare } = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

/** By source and name in the list, because the plugin can have another name in its own files. */
export const pluginOf = (setup: AgentSetup, { source, name }: Pick<MarketplacePlugin, "source" | "name">) =>
  setup.connected ? setup.packages.find((pkg) => pkg.kind === "plugin" && pkg.source === source && pkg.entry === name) : undefined;

/** What the sources offer and what is already there, by name. What cannot be installed comes last. */
export function offersOf(setup: AgentSetup): Offer[] {
  const { sources, items, plugins } = setup.market;
  const isEnabled = (id: string) => sources.some((source) => source.id === id && source.enabled);
  const row = (kind: Offer["kind"], name: string, source: string, summary: string, ...more: string[]) => ({
    key: `${kind}:${name} ${source}`, label: itemName({ kind, name }), isRepeated: false, name, source,
    text: fold([name, summary, source, sources.find(({ id }) => id === source)?.name, ...more].join(" ")),
  });
  // What was installed stays in the list when its source is off, or does not have it anymore.
  const kept = setup.packages.flatMap((pkg): MarketplacePlugin[] =>
    pkg.entry === null || !setup.connected || !pkg.known || plugins.some((it) => it.source === pkg.source && it.name === pkg.entry) ? [] : [{
      name: pkg.entry, source: pkg.source, version: pkg.version, summary: pkg.summary, docs: pkg.docs ?? "", blocked: null,
    }]);
  const all: Offer[] = [
    ...items.map((item): Offer => {
      const kind = item.server ? "mcp" : "skill";
      const installed = marketState(setup, item) === "installed";
      return { ...row(kind, item.id, item.source, item.summary, item.package ?? ""), kind, item, installed, blocked: false };
    }).filter((offer) => offer.installed || isEnabled(offer.source)),
    ...[...plugins, ...kept].map((plugin): Offer => {
      const installed = !!pluginOf(setup, plugin)?.known;
      return {
        ...row("plugin", plugin.name, plugin.source, plugin.summary), kind: "plugin", plugin, installed,
        blocked: !!plugin.blocked && !installed,
      };
    }),
  ];
  const times = new Map<string, number>();
  for (const { label } of all) times.set(fold(label), (times.get(fold(label)) ?? 0) + 1);
  for (const offer of all) {
    offer.isRepeated = times.get(fold(offer.label))! > 1;
    if (offer.isRepeated) offer.label += ` de ${offer.source}`;
  }
  return all.sort((a, b) => Number(a.blocked) - Number(b.blocked) || compare(a.name, b.name));
}

export interface Search {
  query: string;
  /** Empty for all of them. */
  source: string;
  kind: "all" | "installed" | Offer["kind"];
}

/** The ones with every word. A name that starts with the query comes first, and then the ones that have it. */
export function searchOffers(offers: Offer[], { query, source, kind }: Search): Offer[] {
  const wanted = fold(query.trim());
  const words = wanted.split(/\s+/);
  const rank = (offer: Offer) => {
    const name = fold(offer.name);
    return name.startsWith(wanted) ? 0 : words.every((word) => name.includes(word)) ? 1 : 2;
  };
  const found = offers.filter((offer) => (!source || offer.source === source)
    && (kind === "all" || (kind === "installed" ? offer.installed : offer.kind === kind))
    && words.every((word) => offer.text.includes(word)));
  if (!wanted) return found;
  const ranks = new Map(found.map((offer) => [offer, rank(offer)]));
  return found.sort((a, b) => Number(a.blocked) - Number(b.blocked) || ranks.get(a)! - ranks.get(b)!);
}

/** Each reason once, with the sources that have it. */
export function failuresByReason(failed: UnavailableSource[], names: Map<string, string>): { reason: string; sources: string }[] {
  const reasons = new Map<string, string[]>();
  for (const { source, reason } of failed) reasons.set(reason, [...reasons.get(reason) ?? [], names.get(source) ?? source]);
  return [...reasons].map(([reason, sources]) => ({ reason, sources: sources.join(", ") }));
}
