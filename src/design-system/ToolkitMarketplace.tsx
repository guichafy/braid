import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Check, Package, Plug, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { plainError } from "../agent/runProject";
import { isOn, marketKey, marketState, packageOrigin } from "../lib/agentSetup";
import { failuresByReason, offersOf, pluginOf, searchOffers, type Offer, type Search as Wanted } from "../lib/explore";
import { marketReads } from "../lib/marketReads";
import { api } from "../lib/tauri";
import type { AgentSetup, MarketplacePreview, SetupScope } from "../types";
import { ActionButton, Described, Foreign, PageLink } from "./plugins/controls";
import { useReveal } from "./plugins/useReveal";
import { button, field, literal, primary } from "./registryUi";

interface Props {
  setup: AgentSetup;
  /** Where **Instalar** goes. */
  scope: SetupScope;
  hasRepo: boolean;
  locked: boolean;
  initialQuery: string;
  /** The sources or what they offer changed, and the setup has to be read again. */
  onChanged: () => Promise<void>;
  onInstall: (offer: Offer) => void;
  /** The person asked for the form that adds a source. */
  toSource: boolean;
  /** It is open. */
  onSource: () => void;
}

/** For all the screens with **Explorar**, while the app is open. */
const reads = marketReads(async (sources) => {
  try {
    return await api.refreshMarketplace(sources);
  } catch (error) {
    return sources.map((source) => ({ source, reason: plainError(error) }));
  }
});

/** The official source alone has hundreds of plugins. */
const pageSize = 40;
const ofScope = ({ kind }: SetupScope) => kind === "default" ? "No padrão" : "No projeto";

/** **Explorar**: what the sources of this computer have. */
export function ToolkitMarketplace({ setup, scope, hasRepo, locked, initialQuery, onChanged, onInstall, toSource, onSource }: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<Wanted["kind"]>("all");
  const [ready, setReady] = useState(false);
  /** How many reads this screen waits for. */
  const [waiting, setLoading] = useState(0);
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState("");
  const [preview, setPreview] = useState<MarketplacePreview>();
  const [removing, setRemoving] = useState("");
  const [sourceError, setSourceError] = useState("");
  const { sources, damaged, sourceLimit } = setup.market;
  const full = sources.filter((source) => source.custom).length >= sourceLimit;
  const enabled = sources.filter((s) => s.enabled).map((s) => s.id);
  const enabledKey = enabled.join(",");
  const loading = !ready || waiting > 0;
  const failed = reads.failures(enabled);
  // A default is always connected, with or without a project.
  const canInstall = setup.connected && (hasRepo || scope.kind === "default");
  const { list, count: shown, more, reset } = useReveal<HTMLDivElement>(pageSize, pageSize);
  const manage = useRef<HTMLDetailsElement>(null);
  const editing = adding || !!removing;
  useEffect(() => {
    // The form had the focus, and it is gone.
    if (!editing && document.activeElement === document.body && manage.current?.open) manage.current.querySelector("summary")?.focus();
  }, [editing]);

  const visited = useRef(false);
  const load = useCallback(async (wanted: string[], again = false) => {
    setLoading((count) => count + 1);
    try {
      await reads.read(wanted, again);
      // Also when the person has left, because the screen around this one can still be there.
      await onChanged();
    } finally {
      setLoading((count) => count - 1);
    }
  }, [onChanged]);

  useEffect(() => {
    if (saving) return;
    const isFirst = !visited.current;
    visited.current = true;
    setReady(true);
    // An update starts a damaged file again, without what was read, so the person has to ask for it.
    if (damaged) return reads.clear();
    const wanted = enabledKey ? enabledKey.split(",") : [];
    if (!reads.isRecent(wanted)) void load(wanted);
    // Another screen may have read them after this one got its list.
    else if (isFirst) void onChanged();
  }, [enabledKey, damaged, load, onChanged, saving]);

  async function toggle(id: string, checked: boolean) {
    setSaving(true);
    setError("");
    try {
      await api.setMarketplaceSources(checked ? [...enabled, id] : enabled.filter((key) => key !== id));
      await onChanged();
      if (!checked) {
        reads.forget(id);
        if (source === id) setSource("");
      }
    } catch (err) {
      setError(plainError(err));
    } finally {
      setSaving(false);
    }
  }

  function resetForm() {
    setAdding(false);
    setAddress("");
    setPreview(undefined);
    setRemoving("");
    setSourceError("");
  }

  useEffect(() => {
    if (!toSource) return;
    if (manage.current) manage.current.open = true;
    resetForm();
    // The field takes the focus.
    setAdding(!full);
    onSource();
  }, [toSource, full]);

  async function manageSource() {
    setSaving(true);
    setSourceError("");
    try {
      if (!preview && !removing) {
        setPreview(await api.previewMarketplaceSource(address.trim()));
        // Looking at a source is enough to start a damaged file again.
        if (damaged) await onChanged();
        return;
      }
      const id = preview?.source ?? removing;
      await api.changeMarketplaceSource(id, !!preview);
      if (preview) {
        reads.record(id, preview.problem ?? undefined);
        setQuery("");
        setFilter("all");
        setSource(id);
        reset();
      } else {
        reads.forget(id);
        if (source === id) setSource("");
      }
      await onChanged();
      resetForm();
    } catch (err) {
      setSourceError(plainError(err));
    } finally {
      setSaving(false);
    }
  }

  const offers = useMemo(() => offersOf(setup), [setup]);
  // Typing does not wait for the rows.
  const wanted = useDeferredValue(query);
  const found = useMemo(() => searchOffers(offers, { query: wanted, source, kind: filter }), [offers, wanted, source, filter]);
  const names = useMemo(() => new Map(sources.map(({ id, name }) => [id, name])), [sources]);
  const total = offers.length;

  return (
    <>
      {hasRepo && !setup.connected && (
        <p className="rounded-xl border border-line bg-panel p-4 text-ink">Use o padrão do {setup.designSystem} para instalar.</p>
      )}
      <section aria-label="Explorar" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="relative min-w-48 flex-1">
            <Search className="absolute left-3 top-2.5 size-3.5 text-muted" aria-hidden="true" />
            <input type="search" className={field + " w-full pl-9"} aria-label="Buscar em Explorar" {...literal}
              placeholder="Buscar por nome, autor ou função" value={query} onChange={(e) => { setQuery(e.target.value); reset(); }} />
          </label>
          <select aria-label="Filtrar por fonte" className={field} value={source} onChange={(e) => { setSource(e.target.value); reset(); }}>
            <option value="">Todas as fontes</option>
            {sources.filter((s) => s.enabled).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select aria-label="Filtrar por tipo" className={field} value={filter}
            onChange={(e) => { setFilter(e.target.value as Wanted["kind"]); reset(); }}>
            {Object.entries({ all: "Todos", plugin: "Plugins", skill: "Skills", mcp: "MCPs", installed: ofScope(scope) })
              .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-muted">
            {!enabled.length && !total ? "Ative uma fonte para ver os recursos." : loading ? "Consultando GitHub e npm…" :
              `${found.length} de ${total} ${total === 1 ? "recurso" : "recursos"}`
                + (found.length > shown ? ` · mostrando ${shown}` : "")
                + (failed.length ? " · nem todas as fontes foram lidas" : "")}
          </p>
          {!!enabled.length && (
            <ActionButton locked={locked || saving || loading} onClick={() => void load(enabled, true)}
              icon={<RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden="true" />}>
              Atualizar online
            </ActionButton>
          )}
        </div>
        {!!failed.length && !loading && (
          <div className="space-y-1 rounded-lg border border-warning bg-panel p-3">
            <p className="font-medium text-ink">Algumas fontes não foram lidas por inteiro. O que já era conhecido delas continua na lista.</p>
            <ul aria-label="Fontes com problema" className="list-disc space-y-1 pl-4">
              {failuresByReason(failed, names).map((it) => (
                <li key={it.reason}><Foreign className="font-medium text-ink">{it.sources}</Foreign>: <Foreign>{it.reason}</Foreign></li>
              ))}
            </ul>
            <ActionButton className="font-medium text-accent hover:underline" locked={locked || saving}
              onClick={() => void load(failed.map((it) => it.source), true)}>Tentar de novo</ActionButton>
          </div>
        )}
        {/* Before the rows, which can be hundreds. */}
        <details ref={manage} className="rounded-xl border border-line bg-panel p-4">
          <summary className="cursor-pointer font-semibold text-ink">Gerenciar fontes · {enabled.length} de {sources.length} ativas</summary>
          <p className="mt-2 text-muted">Escolha os catálogos deste computador. Eles valem para todos os projetos. Desativar uma fonte oculta o que ela oferece e preserva o que já está nos projetos.</p>
          <div className="mt-2 grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr))]">
            {sources.map(({ id, name, enabled: on, custom }) => {
              const offered = offers.filter((offer) => offer.source === id).length;
              return (
                <div key={id} className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-workspace p-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input type="checkbox" aria-label={name} className="accent-accent" checked={on} aria-disabled={locked || saving || undefined}
                      onChange={(e) => { if (!locked && !saving) void toggle(id, e.target.checked); }} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-ink">{name}</span>
                      <span className="block break-all text-muted">{id}</span>
                    </span>
                    <span className="text-muted">{!on ? "Inativa" : loading ? "…" : (failed.some((it) => it.source === id) ? "Com falha · " : "") + offered}</span>
                  </label>
                  {custom && (
                    <ActionButton className="p-1 text-muted hover:text-danger" label={`Remover ${id}`} locked={locked || saving}
                      icon={<Trash2 className="size-3.5" aria-hidden="true" />} onClick={() => { resetForm(); setRemoving(id); }} />
                  )}
                </div>
              );
            })}
          </div>
          {full && !removing ? (
            <p className="mt-3 text-muted" role="status">Limite de {sourceLimit} fontes adicionadas. Remova uma fonte para adicionar outra.</p>
          ) : !editing ? (
            <ActionButton className={button + " mt-3"} locked={locked || saving} onClick={() => setAdding(true)}
              icon={<Plus className="size-3.5" aria-hidden="true" />}>Adicionar fonte</ActionButton>
          ) : (
            <form className="mt-3 space-y-2 rounded-lg border border-line bg-workspace p-3"
              onSubmit={(e) => { e.preventDefault(); if (!saving && !locked) void manageSource(); }}>
              {removing ? (
                <p className="break-words">Remover <strong>{removing}</strong> das suas fontes? O que já está nos projetos continua.</p>
              ) : (
                <>
                  <label className="block font-medium text-ink">Repositório público do GitHub
                    <input className={field + " mt-1 block w-full"} {...literal} placeholder="autor/repositório ou https://github.com/autor/repositório"
                      value={address} required autoFocus maxLength={180} readOnly={saving}
                      onChange={(e) => { setAddress(e.target.value); setPreview(undefined); setSourceError(""); }} />
                  </label>
                  {!preview && <p className="text-muted">Buscamos a lista de plugins do repositório, skills em skills/ e pacotes MCP publicados no npm na raiz, em src/ ou packages/.</p>}
                  {preview && (
                    <div className="space-y-2 break-words">
                      <p className="font-medium"><Foreign>{preview.source}</Foreign>{" "}
                        <PageLink label="Ver repositório" name={preview.source} url={"https://github.com/" + preview.source} /></p>
                      {preview.problem && <p className="text-warning">Só uma parte da fonte foi lida. <Foreign>{preview.problem}</Foreign></p>}
                      <ul className="max-h-36 overflow-auto">
                        {preview.plugins.map((name) => <li key={"plugin-" + name}>Plugin · <Foreign>{name}</Foreign></li>)}
                        {preview.skills.map((id) => <li key={"skill-" + id}>Skill · <Foreign>{id}</Foreign></li>)}
                        {preview.servers.map((pkg) => <li key={"mcp-" + pkg}>MCP · <Foreign>{pkg}</Foreign></li>)}
                      </ul>
                      <p>Confira o autor antes de confiar nesta fonte. Adicioná-la permite novas consultas em todos os projetos deste computador. Cada instalação exige sua escolha.</p>
                    </div>
                  )}
                </>
              )}
              {sourceError && <p role="alert" className="text-danger">{sourceError}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={primary + " aria-disabled:opacity-50"} autoFocus={!!removing}
                  aria-disabled={locked || saving || undefined}>
                  {saving ? "Aguarde…" : removing ? "Remover fonte" : preview ? "Confiar e adicionar" : "Verificar fonte"}
                </button>
                <ActionButton locked={saving} onClick={resetForm}>Cancelar</ActionButton>
              </div>
            </form>
          )}
          {error && <p role="alert" className="mt-2 text-danger wrap-anywhere">Não foi possível salvar as fontes deste computador. {error}</p>}
        </details>
        {!!total && !loading && !found.length && <p>Nenhum recurso encontrado. Tente outro nome ou filtro.</p>}
        {!!found.length && (
          <div ref={list} className="divide-y divide-line border-y border-line">
            {found.slice(0, shown).map((offer) => <OfferRow key={offer.key} offer={offer} setup={setup} scope={scope}
              canInstall={canInstall} locked={locked || saving} onInstall={onInstall} />)}
          </div>
        )}
        {found.length > shown && (
          <ActionButton className={button + " w-full justify-center"} onClick={more}>
            Mostrar mais {Math.min(pageSize, found.length - shown)}
          </ActionButton>
        )}
      </section>
    </>
  );
}

interface OfferProps extends Pick<Props, "setup" | "scope" | "locked" | "onInstall"> {
  offer: Offer;
  canInstall: boolean;
}

const icons = { plugin: Package, skill: BookOpen, mcp: Plug };
const kinds = { plugin: "Plugin", skill: "Skill", mcp: "MCP" };

function OfferRow({ offer, setup, scope, canInstall, locked, onInstall }: OfferProps) {
  const { kind, label, name, source, installed, blocked, isRepeated } = offer;
  const { version: offered, summary, docs } = offer.kind === "plugin" ? offer.plugin : offer.item;
  const isTaken = offer.kind !== "plugin" && marketState(setup, offer.item) === "taken";
  const pkg = offer.kind === "plugin" ? pluginOf(setup, offer.plugin) : setup.packages.find((it) => it.key === marketKey(offer.item));
  // Beside **No projeto**, the source can already have another one.
  const version = installed && pkg ? pkg.version : offered;
  const Icon = icons[kind];
  return (
    <article aria-label={label} className="flex gap-3 py-4">
      <Icon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-ink"><Foreign>{name}</Foreign></h3>
            <p className="text-muted">
              {kinds[kind]} · <Foreign>{packageOrigin({ source, version: version ?? "", known: true, builtin: false })}</Foreign>
            </p>
          </div>
          {installed ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-success">
              <Check className="size-3.5" aria-hidden="true" />{ofScope(scope)}{pkg?.items.some(isOn) ? "" : " · desligado"}
            </span>
          ) : canInstall && !blocked && !isTaken && (
            <ActionButton className={primary} label={`Instalar ${label}`} locked={locked} onClick={() => onInstall(offer)}>Instalar</ActionButton>
          )}
        </div>
        {summary && <Described text={summary} />}
        {offer.kind === "plugin"
          ? blocked && <p className="text-muted">Não compatível com o Braid: <Foreign>{offer.plugin.blocked!}</Foreign>.</p>
          : offer.item.warning && <p className="text-warning"><Foreign>{offer.item.warning}</Foreign></p>}
        {isTaken && (
          <p className="text-muted">
            {scope.kind === "default" ? "O padrão" : "O projeto"} já tem {kind === "mcp" ? "um MCP" : "uma skill"} com este nome, de outra fonte. Remova em Instalados para instalar este recurso.
          </p>
        )}
        {docs && <PageLink label="Documentação" name={isRepeated ? label : name} url={docs} />}
      </div>
    </article>
  );
}
