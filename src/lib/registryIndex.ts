import type { ShadcnItem, ShadcnSearchPage } from "../types";

type Search = (source: string, query: string, kind: null, offset: number) => Promise<ShadcnSearchPage>;

// Match library_store::validate_items before asking the backend to commit a source.
const MAX_SOURCE_ITEMS = 50_000;

export function sourceReader(search: Search) {
  return async function refreshSource(source: string, signal: AbortSignal, progress: (loaded: number) => void): Promise<ShadcnItem[]> {
    const items = new Map<string, ShadcnItem>();
    let offset = 0;
    while (true) {
      signal.throwIfAborted();
      const page = await search(source, "", null, offset);
      signal.throwIfAborted();
      if (page.failed.includes(source)) throw new Error("O registry não respondeu.");
      for (const { id, kind, description } of page.items) {
        if (kind !== "ui" && kind !== "component") continue;
        const slug = id.startsWith(source + "/") ? id.slice(source.length + 1) : id;
        const key = source + "/" + slug;
        if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(slug) || slug.includes("..") || slug.endsWith(".json") || key.length > 200) continue;
        if (items.has(key)) continue;
        if (items.size >= MAX_SOURCE_ITEMS) throw new Error("O registry excedeu o limite de componentes.");
        items.set(key, { id: key, kind, description });
      }
      progress(items.size);
      if (page.next === null) return [...items.values()];
      if (!Number.isSafeInteger(page.next) || page.next <= offset || page.next > 0xffffffff) {
        throw new Error("Paginação inválida.");
      }
      offset = page.next;
    }
  };
}

export async function refreshIndex(sources: string[], signal: AbortSignal,
  progress: (source: string, loaded: number) => void, read: ReturnType<typeof sourceReader>,
  save: (source: string, items: ShadcnItem[] | null) => Promise<void>) {
  for (const source of new Set(sources)) {
    if (signal.aborted) return;
    progress(source, 0);
    // Only a complete response replaces the previous index. Storage errors abort the whole run.
    const items = await read(source, signal, loaded => progress(source, loaded)).catch(() => null);
    if (signal.aborted) return;
    await save(source, items);
  }
}
