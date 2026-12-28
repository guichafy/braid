import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Code2, Link2, RefreshCw, Search, SlidersHorizontal } from "lucide-react";
import { filterCards, type LibraryCard } from "../lib/componentLibrary";
import { buildExample } from "../lib/componentExample";
import type { CodeConnectEntry, ScannedComponent } from "../types";
import type { useLibraryIndex } from "./useLibraryIndex";
import type { LibraryView } from "./ComponentExplorer";
import { RegistryExample } from "./RegistryExample";

export const control = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 font-medium hover:border-accent disabled:opacity-50";
export const stage = "braid-canvas-grid relative flex items-center justify-center overflow-hidden text-center text-muted [&>span]:px-3";
const filters = [[null, "Todos"], ["installed", "Instalados"], ["available", "Disponíveis"], ["local", "Locais"]] as const;

export function linksOf(links: CodeConnectEntry[], component: ScannedComponent) {
  return links.filter(entry => entry.componentName === component.name && entry.importPath === component.importPath &&
    entry.exportType === component.exportType);
}

export function Status({ status }: Pick<LibraryCard, "status">) {
  const style = "inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ";
  if (status === "installed") return <span className={style + "bg-success/10 text-success"}><Check size={12} />Instalado</span>;
  if (status === "available") return <span className={style + "bg-selected text-accent"}>Disponível</span>;
  return <span className={style + "bg-component/10 text-component"}><Code2 size={13} />Local</span>;
}

function Thumbnail({ card, preview }: { card: LibraryCard; preview: LibraryView["preview"] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} className={stage + " h-32 border-b border-line text-[11px] @4xl:h-36 [&>button]:relative [&>button]:z-10"}>
    {visible && (card.group ? preview("tile", buildExample(card.group, {}), card.name) : <RegistryExample id={card.key} />)}
  </div>;
}

interface Props extends LibraryView {
  registry: ReturnType<typeof useLibraryIndex>["registry"];
  cards: LibraryCard[];
  links: CodeConnectEntry[];
  partial?: boolean;
  projectName?: string;
  onManage?: () => void;
  onSelectRepo: () => void;
}

export function LibraryGallery({ registry, cards, links, partial, projectName, onManage, onSelectRepo, location, onNavigate, preview, controls }: Props) {
  const grid = useRef<HTMLUListElement>(null);
  const focus = useRef<HTMLButtonElement>(null);
  const { query, status, source } = location;
  const { progress, index, failed } = registry;
  const stale = index.filter(s => s.stale).map(s => s.source);
  const updated = Math.max(0, ...index.map(s => s.updatedAt));
  const sources = [...new Set(cards.map(card => card.source))].sort();
  const matches = filterCards(cards, query, null, source);
  const shown = matches.filter(card => !status || card.status === status);
  useLayoutEffect(() => {
    if (grid.current) grid.current.scrollTop = location.scrollTop;
    focus.current?.focus({ preventScroll: true });
  }, [location.scrollTop, location.focusKey, query, status, source]);
  function filter(patch: Partial<typeof location>) {
    onNavigate({ ...location, ...patch, scrollTop: 0, focusKey: null });
  }
  function open(card: LibraryCard) {
    onNavigate({ ...location, selectedKey: card.key, focusKey: card.key, scrollTop: grid.current?.scrollTop ?? 0 });
  }

  return <>
    <div className="space-y-4 p-4 @4xl:px-6 @4xl:pt-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-ink">Biblioteca de componentes</h1>
          <p className="mt-1 truncate text-muted">{projectName && projectName + " · "}
            {cards.length} {cards.length === 1 ? "componente" : "componentes"}
            {!!registry.sources.length && <> · {registry.sources.length} {registry.sources.length === 1 ? "registry" : "registries"}</>}
            {partial && <span className="text-warning"> · Indexação parcial</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {controls}
          {!!registry.sources.length && <button className={control} onClick={progress ? registry.cancel : registry.refresh}>
            <RefreshCw className={progress ? "animate-spin" : ""} size={14} />
            {progress ? "Cancelar" : "Atualizar registries"}
          </button>}
          <button className={control} disabled={!onManage} onClick={onManage}><SlidersHorizontal size={14} />Gerenciar</button>
        </div>
      </div>
      {projectName && <div className="text-[11px] text-muted" aria-live="polite">
        {registry.examples.generating ? <span>Gerando prévias de {registry.examples.generating}</span> :
          progress ? <span>Consultando {progress.source} · {progress.loaded} componentes</span> :
          failed ? <span role="alert" className="text-warning">Não foi possível salvar a atualização. Reabra a biblioteca.</span> :
          !registry.sources.length ? "Para consultar componentes disponíveis, configure o shadcn na aba Registries." :
          updated ? <span>Última atualização em {new Date(updated).toLocaleString("pt-BR")}</span> :
          "Clique em Atualizar registries para consultar os componentes disponíveis."}
        {!progress && !!stale.length && <span role="alert" className="ml-1 break-words text-warning">
          Falha ao atualizar {stale.join(", ")}. Os dados anteriores podem estar desatualizados.
        </span>}
      </div>}
      <div className="flex flex-wrap items-center gap-2.5">
        <label className="flex h-9 min-w-48 flex-1 items-center gap-2 rounded-lg border border-line bg-panel px-3 text-muted focus-within:border-accent">
          <Search size={15} />
          <input className="min-w-0 flex-1 text-[13px] text-ink outline-none placeholder:text-muted" type="search"
            aria-label="Buscar componente ou parte" placeholder="Buscar componente ou parte…" value={query}
            onChange={e => filter({ query: e.target.value })} />
        </label>
        <div role="group" aria-label="Estado do componente"
          className="order-last flex w-full gap-0.5 rounded-lg border border-line bg-panel p-0.5 @4xl:order-none @4xl:w-auto">
          {filters.map(([value, label]) => <button key={label} aria-pressed={value === status} onClick={() => filter({ status: value })}
            className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md px-2 font-medium text-muted hover:bg-surface aria-pressed:bg-selected aria-pressed:text-accent @4xl:px-3">
            {label}<span className="text-[11px] tabular-nums">{value ? matches.filter(c => c.status === value).length : matches.length}</span>
          </button>)}
        </div>
        <select aria-label="Origem" className={control + " h-9 max-w-44"} value={source ?? ""} onChange={e => filter({ source: e.target.value || null })}>
          <option value="">Origem</option>
          {sources.map(value => <option key={value}>{value}</option>)}
        </select>
      </div>
    </div>

    <ul ref={grid} aria-label="Galeria de componentes"
      className="braid-scroll grid min-h-0 flex-1 auto-rows-max grid-cols-2 content-start gap-3 overflow-y-auto px-4 pt-1 pb-5 @min-[670px]:grid-cols-3 @4xl:px-6 @min-[960px]:grid-cols-4">
      {shown.map(card => {
        const linked = card.group && [card.group.root, ...card.group.parts].some(c => linksOf(links, c).length);
        return <li key={card.key} className="relative overflow-hidden rounded-xl border border-line bg-panel hover:border-accent focus-within:border-accent focus-within:ring-2 focus-within:ring-accent">
          <Thumbnail card={card} preview={preview} />
          <button ref={location.focusKey === card.key ? focus : undefined} onClick={() => open(card)}
            title={card.group?.root.filePath ?? card.item?.id}
            className="flex w-full items-center justify-between gap-2 p-3 text-left after:absolute after:inset-0 focus-visible:outline-none">
            <span className="min-w-0">
              <span className="flex items-center gap-1.5">
                <strong className="truncate text-[13px] font-semibold text-ink">{card.name}</strong>
                {linked && <><Link2 size={13} className="shrink-0 text-component" /><span className="sr-only">Vinculado</span></>}
              </span>
              <span className="mt-0.5 block truncate text-[11px] text-muted">{card.source}</span>
            </span>
            <Status status={card.status} />
          </button>
        </li>;
      })}
      {!shown.length && <li className="col-span-full grid justify-items-center gap-3 p-10 text-center">
        <Search size={24} className="text-accent" />
        {query || source || status ? <>
          <p>Nenhum componente encontrado.</p>
          <button className={control} onClick={() => filter({ query: "", status: null, source: null })}>Limpar filtros</button>
        </> : <>
          <p>Nenhum componente visível. Confira os exports TSX do projeto ou os itens em Gerenciar.</p>
          <button className={control} onClick={onSelectRepo}>Selecionar repositório</button>
        </>}
      </li>}
    </ul>
  </>;
}
