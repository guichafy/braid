import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, Package, Plug, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { plainError } from "../agent/runProject";
import { isOn, itemName, marketKey, marketState, packageOrigin } from "../lib/agentSetup";
import { api } from "../lib/tauri";
import type { AgentSetup, MarketplaceItem, MarketplacePlugin, MarketplacePreview, SetupScope } from "../types";
import { ActionButton, Described, Foreign, PageLink } from "./plugins/controls";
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
  onInstall: (item: MarketplaceItem) => void;
}

const kindOf = (item: MarketplaceItem) => item.server ? "mcp" : "skill";
const ofScope = ({ kind }: SetupScope) => kind === "default" ? "No padrão" : "No projeto";

/** **Explorar**: what the sources of this computer have. Only skills and MCP servers can be installed yet. */
export function ToolkitMarketplace({ setup, scope, hasRepo, locked, initialQuery, onChanged, onInstall }: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState("Todos");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState("");
  const [preview, setPreview] = useState<MarketplacePreview>();
  const [removing, setRemoving] = useState("");
  const [sourceError, setSourceError] = useState("");
  const { sources, items, plugins, damaged } = setup.market;
  const enabled = sources.filter((s) => s.enabled).map((s) => s.id);
  const enabledKey = enabled.join(",");
  const lastQuery = useRef<{ revision: number; sources: string[] } | null>(null);
  // A default is always connected, with or without a project.
  const canInstall = setup.connected && (hasRepo || scope.kind === "default");
  const installed = ofScope(scope);
  const manage = useRef<HTMLDetailsElement>(null);
  const editing = adding || !!removing;
  useEffect(() => {
    // The form had the focus, and it is gone.
    if (!editing && document.activeElement === document.body && manage.current?.open) manage.current.querySelector("summary")?.focus();
  }, [editing]);

  useEffect(() => {
    if (saving) return;
    const next = enabledKey ? enabledKey.split(",") : [];
    const previous = lastQuery.current;
    // An update starts a damaged file again, so the person has to ask for it.
    const waits = damaged && !revision;
    if (waits || !next.length || (previous?.revision === revision && next.every((id) => previous.sources.includes(id)))) {
      if (!waits) lastQuery.current = { revision, sources: next };
      setFailed((current) => current.filter((id) => next.includes(id)));
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void api.refreshMarketplace().then(
        async (unavailable) => {
          if (!active) return;
          lastQuery.current = { revision, sources: next };
          await onChanged();
          if (active) setFailed(unavailable);
        },
        () => { if (active) setFailed(next); },
      ).finally(() => { if (active) setLoading(false); });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [revision, enabledKey, damaged, onChanged, saving]);

  async function toggle(id: string, checked: boolean) {
    setSaving(true);
    setError("");
    try {
      await api.setMarketplaceSources(checked ? [...enabled, id] : enabled.filter((key) => key !== id));
      await onChanged();
      if (!checked && source === id) setSource("");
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
        lastQuery.current?.sources.push(id);
        setQuery("");
        setFilter("Todos");
        setSource(id);
      } else if (source === id) setSource("");
      await onChanged();
      resetForm();
    } catch (err) {
      setSourceError(plainError(err));
    } finally {
      setSaving(false);
    }
  }

  const inProject = (item: MarketplaceItem) => marketState(setup, item) === "installed";
  // What is in the project stays, even when its source is off.
  const catalog = items.filter((item) => enabled.includes(item.source) || inProject(item));
  const matches = (from: string, ...texts: string[]) =>
    (!source || from === source)
    && [...texts, from, sources.find((s) => s.id === from)?.name]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const entries = catalog.filter((item) =>
    (filter === "Todos" || (filter === installed ? inProject(item) : filter === (item.server ? "MCPs" : "Skills")))
    && matches(item.source, item.id, item.summary, item.package ?? ""));
  const listed = plugins.filter((plugin) => ["Todos", "Plugins"].includes(filter) && matches(plugin.source, plugin.name, plugin.summary));
  const [shown, total] = [entries.length + listed.length, catalog.length + plugins.length];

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
              placeholder="Buscar por nome, autor ou função" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <select aria-label="Filtrar por fonte" className={field} value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">Todas as fontes</option>
            {sources.filter((s) => s.enabled).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select aria-label="Filtrar por tipo" className={field} value={filter} onChange={(e) => setFilter(e.target.value)}>
            {["Todos", "Plugins", "Skills", "MCPs", installed].map((value) => <option key={value}>{value}</option>)}
          </select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-muted">
            {!enabled.length && !total ? "Ative uma fonte para ver os recursos." : loading ? "Consultando GitHub e npm…" :
              `${shown} de ${total} ${total === 1 ? "recurso" : "recursos"}`
                + (failed.length ? " · Fontes indisponíveis usam o catálogo local." : "")}
          </p>
          {!!enabled.length && (
            <ActionButton locked={locked || saving || loading} onClick={() => setRevision((value) => value + 1)}
              icon={<RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden="true" />}>
              Atualizar online
            </ActionButton>
          )}
        </div>
        {!!total && !loading && !shown && <p>Nenhum recurso encontrado. Tente outro nome ou filtro.</p>}
        <div className="divide-y divide-line border-y border-line">
          {entries.map((item) => <Offer key={`${marketKey(item)} ${item.source}`} item={item} setup={setup} scope={scope}
            canInstall={canInstall} locked={locked || saving} onInstall={onInstall} />)}
          {listed.map((plugin) => <PluginOffer key={`plugin:${plugin.name} ${plugin.source}`} plugin={plugin} />)}
        </div>
      </section>
      <details ref={manage} className="rounded-xl border border-line bg-panel p-4">
        <summary className="cursor-pointer font-semibold text-ink">Gerenciar fontes · {enabled.length} de {sources.length} ativas</summary>
        <p className="mt-2 text-muted">Escolha os catálogos deste computador. Eles valem para todos os projetos. Desativar uma fonte oculta o que ela oferece e preserva o que já está nos projetos.</p>
        <div className="mt-2 grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr))]">
          {sources.map(({ id, name, enabled: on, custom }) => {
            const count = [...items, ...plugins].filter((item) => item.source === id).length;
            return (
              <div key={id} className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-workspace p-2">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input type="checkbox" aria-label={name} className="accent-accent" checked={on} aria-disabled={locked || saving || undefined}
                    onChange={(e) => { if (!locked && !saving) void toggle(id, e.target.checked); }} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-ink">{name}</span>
                    <span className="block break-all text-muted">{id}</span>
                  </span>
                  <span className="text-muted">{!on ? "Inativa" : loading ? "…" : (failed.includes(id) ? "Local · " : "") + count}</span>
                </label>
                {custom && (
                  <ActionButton className="p-1 text-muted hover:text-danger" label={`Remover ${id}`} locked={locked || saving}
                    icon={<Trash2 className="size-3.5" aria-hidden="true" />} onClick={() => { resetForm(); setRemoving(id); }} />
                )}
              </div>
            );
          })}
        </div>
        {!editing ? (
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
    </>
  );
}

interface OfferProps extends Pick<Props, "setup" | "scope" | "locked" | "onInstall"> {
  item: MarketplaceItem;
  canInstall: boolean;
}

function Offer({ item, setup, scope, canInstall, locked, onInstall }: OfferProps) {
  const state = marketState(setup, item);
  const name = itemName({ kind: kindOf(item), name: item.id });
  const isActive = state === "installed" && !!setup.packages.find((pkg) => pkg.key === marketKey(item))?.items.some(isOn);
  const Icon = item.server ? Plug : BookOpen;
  return (
    <article aria-label={name} className="flex gap-3 py-4">
      <Icon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-ink"><Foreign>{item.id}</Foreign></h3>
            <p className="text-muted">
              {item.server ? "MCP" : "Skill"} · <Foreign>{packageOrigin({ ...item, known: true, builtin: false })}</Foreign>
            </p>
          </div>
          {state === "installed" ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-success">
              <Check className="size-3.5" aria-hidden="true" />{ofScope(scope)}{isActive ? "" : " · desligado"}
            </span>
          ) : state === "available" && canInstall && (
            <ActionButton className={primary} label={`Instalar ${name}`} locked={locked} onClick={() => onInstall(item)}>Instalar</ActionButton>
          )}
        </div>
        {item.summary && <Described text={item.summary} />}
        {item.warning && <p className="text-warning"><Foreign>{item.warning}</Foreign></p>}
        {state === "taken" && (
          <p className="text-muted">
            {scope.kind === "default" ? "O padrão" : "O projeto"} já tem {item.server ? "um MCP" : "uma skill"} com este nome, de outra fonte. Remova em Instalados para instalar este recurso.
          </p>
        )}
        <PageLink label="Documentação" name={item.id} url={item.docs} />
      </div>
    </article>
  );
}

/** Without a button, because no screen shows its review yet. */
function PluginOffer({ plugin }: { plugin: MarketplacePlugin }) {
  const { name, source, version, summary, docs, blocked } = plugin;
  return (
    <article aria-label={itemName({ kind: "plugin", name })} className="flex gap-3 py-4">
      <Package className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <h3 className="text-sm font-semibold text-ink"><Foreign>{name}</Foreign></h3>
        <p className="text-muted">
          Plugin · <Foreign>{packageOrigin({ source, version: version ?? "", known: true, builtin: false })}</Foreign>
        </p>
        {summary && <Described text={summary} />}
        {blocked && <p className="text-muted">Não compatível com o Braid: {blocked}.</p>}
        <PageLink label="Documentação" name={name} url={docs} />
      </div>
    </article>
  );
}
