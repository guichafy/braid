import { useEffect, useRef, useState, type ReactNode } from "react";
import { BookOpen, Check, Plug, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { plainError } from "../agent/runProject";
import { marketResource } from "../agent/toolkit";
import { api } from "../lib/tauri";
import type { DesignToolkit, MarketplaceItem, MarketplacePreview, ToolkitSkill } from "../types";
import { button, field, literal, primary } from "./registryUi";

interface Props {
  toolkit: DesignToolkit;
  disabled: boolean;
  confirming?: string;
  confirm: (id: string) => void;
  installation: (skill: ToolkitSkill) => ReactNode;
  docs: (label: string, url: string) => ReactNode;
  update: (value: DesignToolkit) => void;
  change: (kind: "skills" | "servers", id: string, active: boolean, item?: MarketplaceItem) => void;
}

export function ToolkitMarketplace({ toolkit, disabled: locked, update, confirming, confirm, installation, docs, change }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("Todos");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [source, setSource] = useState("");
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState("");
  const [preview, setPreview] = useState<MarketplacePreview>();
  const [removing, setRemoving] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [approval, setApproval] = useState<string>();
  const { sources, items } = toolkit.market;
  const enabled = sources.filter((s) => s.enabled).map((s) => s.id);
  const disabled = locked || saving || loading;
  const enabledKey = enabled.join(",");
  const lastQuery = useRef<{ revision: number; sources: string[] } | null>(null);

  useEffect(() => {
    if (saving) return;
    const next = enabledKey ? enabledKey.split(",") : [];
    const previous = lastQuery.current;
    if (!next.length || (previous?.revision === revision && next.every((id) => previous.sources.includes(id)))) {
      lastQuery.current = { revision, sources: next };
      setFailed((current) => current.filter((id) => next.includes(id)));
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void api.refreshMarketplace().then(
        (result) => {
          if (!active) return;
          lastQuery.current = { revision, sources: next };
          update(result.toolkit);
          setFailed(result.failed);
        },
        () => { if (active) setFailed(enabledKey.split(",")); },
      ).finally(() => { if (active) setLoading(false); });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [revision, enabledKey, update, saving]);

  async function toggle(id: string, checked: boolean) {
    setSaving(true);
    setApproval(undefined);
    setError(false);
    try {
      update(await api.setMarketplaceSources(checked ? [...enabled, id] : enabled.filter((key) => key !== id)));
      if (!checked && source === id) setSource("");
    } catch {
      setError(true);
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
        return;
      }
      const id = preview?.source ?? removing;
      const next = await api.changeMarketplaceSource(id, !!preview);
      if (preview) {
        lastQuery.current?.sources.push(id);
        setQuery("");
        setFilter("Todos");
        setSource(id);
      } else if (source === id) setSource("");
      setApproval(undefined);
      update(next);
      resetForm();
    } catch (err) {
      setSourceError(plainError(err));
    } finally {
      setSaving(false);
    }
  }

  const catalog = [...toolkit.skills, ...toolkit.servers, ...items.filter((item) => !item.pinned).map(marketResource)]
    .filter((item) => enabled.includes(item.source));
  const entries = catalog.filter((item) => {
    const type = "package" in item ? "MCPs" : "Skills";
    return (!source || item.source === source)
      && (filter === "Todos" || filter === type || (filter === "No perfil" && item.active))
      && [item.id, item.source, sources.find((s) => s.id === item.source)?.name, item.summary, "package" in item ? item.package : ""].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });

  return (
    <section aria-label="Marketplace" className="space-y-3">
      <details open className="rounded-lg border border-line bg-panel p-3">
        <summary className="cursor-pointer font-semibold text-ink">Fontes confiáveis · {enabled.length} de {sources.length} ativas</summary>
        <p className="mt-2 text-muted">Escolha os catálogos deste projeto. Desativar uma fonte oculta suas ofertas e preserva o perfil e a sessão.</p>
        <div className="mt-2 grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr))]">
          {sources.map(({ id, name, enabled: on, custom }) => {
            const count = catalog.filter((item) => item.source === id).length;
            return (
              <div key={id} className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-workspace p-2">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input type="checkbox" aria-label={name} className="accent-accent" checked={on} disabled={locked || saving}
                    onChange={(e) => void toggle(id, e.target.checked)} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-ink">{name}</span>
                    <span className="block break-all text-muted">{id}</span>
                  </span>
                  <span className="text-muted">{!on ? "Inativa" : loading ? "…" : (failed.includes(id) ? "Local · " : "") + count}</span>
                </label>
                {custom && <button type="button" className="p-1 text-muted hover:text-danger" disabled={locked || saving}
                  aria-label={`Remover ${id}`} onClick={() => { resetForm(); setRemoving(id); }}>
                  <Trash2 className="size-3.5" />
                </button>}
              </div>
            );
          })}
        </div>
        {!adding && !removing ? (
          <button type="button" className={button + " mt-3"} disabled={locked || saving} onClick={() => setAdding(true)}>
            <Plus className="size-3.5" />Adicionar marketplace
          </button>
        ) : (
          <form className="mt-3 space-y-2 rounded-lg border border-line bg-workspace p-3"
            onSubmit={(e) => { e.preventDefault(); if (!saving && !locked) void manageSource(); }}>
            {removing ? (
              <p className="break-words">Remover <strong>{removing}</strong> das fontes confiáveis? O perfil, as instalações e a sessão atual serão preservados.</p>
            ) : (
              <>
                <label className="block font-medium text-ink">Repositório público do GitHub
                  <input className={field + " mt-1 block w-full"} {...literal} placeholder="autor/repositório ou https://github.com/autor/repositório"
                    value={address} required maxLength={180} disabled={saving}
                    onChange={(e) => { setAddress(e.target.value); setPreview(undefined); setSourceError(""); }} />
                </label>
                {!preview && <p className="text-muted">Buscamos skills em skills/ e pacotes MCP publicados no npm na raiz, em src/ ou packages/.</p>}
                {preview && (
                  <div className="space-y-2 break-words">
                    <p className="font-medium">{docs(preview.source, "https://github.com/" + preview.source)}</p>
                    <ul className="max-h-36 overflow-auto">
                      {preview.skills.map((id) => <li key={"skill-" + id}>Skill · {id}</li>)}
                      {preview.servers.map((pkg) => <li key={"mcp-" + pkg}>MCP · {pkg}</li>)}
                    </ul>
                    <p>Confira o autor antes de confiar nesta fonte. Adicioná-la permite novas consultas neste projeto. Cada instalação ou ativação exige sua escolha.</p>
                  </div>
                )}
              </>
            )}
            {sourceError && <p role="alert" className="text-danger">{sourceError}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={primary} disabled={locked || saving || (!removing && !address.trim())}>
                {saving ? "Aguarde…" : removing ? "Remover fonte" : preview ? "Confiar e adicionar" : "Verificar fonte"}
              </button>
              <button type="button" className={button} disabled={saving} onClick={resetForm}>Cancelar</button>
            </div>
          </form>
        )}
        {error && <p role="alert" className="mt-2 text-danger">Não foi possível salvar as fontes deste projeto.</p>}
      </details>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="relative min-w-48 flex-1">
          <Search className="absolute left-3 top-2.5 size-3.5 text-muted" aria-hidden="true" />
          <input type="search" className={field + " w-full pl-9"} aria-label="Buscar no marketplace"
            placeholder="Buscar por nome, autor ou função" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <select aria-label="Filtrar por fonte" className={field} value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">Todas as fontes</option>
          {sources.filter((s) => s.enabled).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select aria-label="Filtrar marketplace" className={field} value={filter} onChange={(e) => setFilter(e.target.value)}>
          {["Todos", "Skills", "MCPs", "No perfil"].map((value) => <option key={value}>{value}</option>)}
        </select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-muted">
          {!enabled.length ? "Ative uma fonte para ver os recursos." : loading ? "Consultando GitHub e npm…" :
            `${entries.length} de ${catalog.length} recursos` + (failed.length ? " · Fontes indisponíveis usam o catálogo local." : "")}
        </p>
        {!!enabled.length && <button className={button} disabled={disabled} onClick={() => {
          setLoading(true);
          setRevision((value) => value + 1);
        }}>
          <RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />Atualizar online
        </button>}
      </div>
      {!!enabled.length && !loading && !entries.length && <p>Nenhum recurso encontrado. Tente outro nome ou filtro.</p>}
      <div className="divide-y divide-line border-y border-line">
        {entries.map((item) => {
          const skill = "installed" in item ? item : null;
          const kind = skill ? "skills" : "servers";
          const Icon = skill ? BookOpen : Plug;
          const needsInstall = skill && skill.installed !== "yes";
          return (
            <article key={kind + item.id} aria-label={`${skill ? "Skill" : "MCP"} ${item.id}`} className="flex gap-3 py-4">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-panel text-accent">
                <Icon className="size-4" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="break-words text-sm font-semibold text-ink">{item.id}</h3>
                    <p className="break-all text-muted">{"package" in item ? `MCP · ${item.package}` : `Skill · ${item.source} · ${item.commit.slice(0, 7)}`}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {item.active && <span className="inline-flex items-center gap-1 text-success"><Check className="size-3.5" />No perfil</span>}
                    {needsInstall && confirming !== item.id && (
                      <button className={primary} disabled={disabled} onClick={() => confirm(item.id)}>
                        {item.active ? "Instalar" : "Instalar e ativar"}
                      </button>
                    )}
                    {(!needsInstall || item.active) && (
                      <button className={item.active ? button : primary} disabled={disabled}
                        onClick={() => !skill && item.marketItem && !item.marketItem.pinned ? setApproval(item.id) : change(kind, item.id, !item.active)}>
                        {item.active ? "Retirar do perfil" : "Adicionar ao perfil"}
                      </button>
                    )}
                  </div>
                </div>
                <p>{item.summary} {docs("Documentação", item.docs)}</p>
                {"package" in item && approval === item.id && !item.marketItem?.pinned && (
                  <div className="space-y-2 rounded-lg border border-line bg-workspace p-3">
                    <p>Na próxima conexão local, o npx poderá baixar e executar <code>{item.package}</code> com acesso ao projeto.</p>
                    <div className="flex gap-2">
                      <button className={primary} disabled={disabled} onClick={() => {
                        setApproval(undefined);
                        change("servers", item.id, true, item.marketItem);
                      }}>Confirmar MCP</button>
                      <button className={button} onClick={() => setApproval(undefined)}>Cancelar</button>
                    </div>
                  </div>
                )}
                {skill && skill.installed === "yes" && <p className="text-muted">{skill.verified ? (skill.marketItem ? "Cópia conferida com a fonte" : "Versão oficial verificada") : "Cópia local diferente da versão do catálogo"}</p>}
                {item.warning && <p className="text-danger">{item.warning}</p>}
                {skill && confirming === item.id && <fieldset disabled={disabled}>{installation(skill)}</fieldset>}
              </div>
            </article>
          );
        })}
      </div>
      <p className="text-muted">O npx baixa e executa os MCPs selecionados na conexão local. Retirar um recurso do perfil preserva arquivos e sessões abertas.</p>
    </section>
  );
}
