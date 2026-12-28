import { useEffect, useState } from "react";
import { Plus, Settings2 } from "lucide-react";
import { api } from "../lib/tauri";
import type { ComponentCatalog, DetectedShadcnConfig, ShadcnAddOutcome, ShadcnProject, ShadcnRegistry } from "../types";
import { queueRegistryIndex } from "./useLibraryIndex";
import { RegistryCatalog } from "./RegistryCatalog";
import { RegistryDirectory } from "./RegistryDirectory";
import { RegistryProject } from "./RegistryProject";
import { RegistryInstallReview } from "./RegistryInstallReview";
import { button, primary, useAction } from "./registryUi";

const official = "@shadcn";

type View = { page: "start" | "directory" | "project" } | { page: "items"; source: string | null };

interface Props {
  contextKey: string;
  project: DetectedShadcnConfig | null;
  hasRepo: boolean;
  busy: boolean;
  onDraft: (text: string) => void;
  onInstalled: (result: ShadcnAddOutcome) => boolean;
  onUpdate: (project: DetectedShadcnConfig | null, catalog?: ComponentCatalog) => void;
}

export function ShadcnRegistries({ contextKey, project, hasRepo, busy, onDraft, onUpdate, onInstalled }: Props) {
  const [view, setView] = useState<View>({ page: "start" });
  const [listings, setListings] = useState<ShadcnRegistry[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [plan, setPlan] = useState<string[]>();
  const [installs, setInstalls] = useState(0);
  const [summary, setSummary] = useState("");
  const [removing, setRemoving] = useState<string>();
  const [cli, setCli] = useState<ShadcnProject>();
  const action = useAction();
  const { pending, run, message } = action;
  // Reading registries is fine while the agent works. Changing the project is not.
  const disabled = busy || !!pending || !hasRepo;
  const source = view.page === "items" ? view.source : undefined;

  useEffect(() => {
    if (!hasRepo) return;
    let current = true;
    // Without it, only the actions that depend on the CLI are missing.
    api.inspectShadcnProject().then((data) => current && setCli(data), () => {});
    return () => { current = false; };
  }, [hasRepo, project]);

  function show(next: View) {
    setPlan(undefined);
    setSummary("");
    setRemoving(undefined);
    setView(next);
  }

  const use = (name: string) => run("use", async () => {
    const config = await api.useShadcnRegistry(name);
    queueRegistryIndex(contextKey, name);
    onUpdate(config);
    return `${name} agora faz parte do projeto. Ao abrir No projeto, a biblioteca vai gerar as prévias disponíveis. Reconecte se o agente ainda usar a configuração anterior.`;
  });

  const remove = (name: string) => run("remove", async () => {
    onUpdate(await api.removeShadcnRegistry(name));
    show({ page: "start" });
    setChosen((ids) => ids.filter((id) => !id.startsWith(name + "/")));
    return `${name} saiu do projeto. Os componentes instalados foram mantidos.`;
  });

  function review(items: string[]) {
    setSummary("");
    setPlan(items);
  }

  if (!hasRepo) return <p className="p-5 text-xs text-body">Selecione o repositório do projeto.</p>;

  const projectPage = (
    <RegistryProject project={project} cli={cli} disabled={disabled} action={action} onCli={setCli} onDraft={onDraft} onUpdate={onUpdate} />
  );
  if (!project) {
    return (
      <div className="braid-scroll min-h-0 flex-1 overflow-y-auto text-xs text-body">
        {message && <div className="p-3 pb-0">{message}</div>}
        {projectPage}
      </div>
    );
  }

  const others = project.registries.filter((name) => name !== official);
  const entry = (label: string, value: string | null) => (
    <button key={label} aria-pressed={source === value} onClick={() => show({ page: "items", source: value })}
      className="w-full truncate rounded-lg px-2.5 py-2 text-left font-mono hover:bg-hover aria-pressed:bg-selected aria-pressed:text-accent">
      {label}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 text-xs text-body">
      <aside className="flex w-48 shrink-0 flex-col gap-3 border-r border-line bg-panel p-3">
        <h2 className="font-semibold text-ink">Registries do projeto</h2>
        <div className="braid-scroll min-h-0 flex-1 overflow-y-auto" role="group" aria-label="Registries do projeto">
          {others.length > 0 && entry("Todos", null)}
          {entry(official, official)}
          {others.map((name) => entry(name, name))}
        </div>
        <button className={button} aria-pressed={view.page === "directory"} onClick={() => show({ page: "directory" })}>
          <Plus className="size-3.5" />Adicionar registry
        </button>
        <button className={button} aria-pressed={view.page === "project"} onClick={() => show({ page: "project" })}>
          <Settings2 className="size-3.5" />Configuração
        </button>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {message && <div className="p-3 pb-0">{message}</div>}

        {source !== undefined && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
            <h2 className="mr-auto break-all font-mono text-sm font-semibold text-ink">{source ?? "Todos os registries"}</h2>
            {source && source !== official && (others.includes(source) ? (removing === source ? (
              <div role="group" aria-label={`Remover ${source}`} className="flex flex-wrap items-center gap-2">
                <span>Remover de components.json? Os componentes instalados ficam no projeto.</span>
                <button className={button} disabled={disabled} onClick={() => void remove(source)}>Remover registry</button>
                <button className={button} onClick={() => setRemoving(undefined)}>Cancelar</button>
              </div>
            ) : <button className={button} disabled={disabled} onClick={() => setRemoving(source)}>Remover</button>
            ) : <button className={primary} disabled={disabled} onClick={() => void use(source)}>{pending === "use" ? "Salvando…" : "Usar no projeto"}</button>)}
          </div>
        )}

        {chosen.length > 0 && !plan && (
          <div role="group" aria-label="Itens selecionados" className="flex flex-wrap items-center gap-2 border-b border-line p-3">
            <span className="min-w-0 flex-1 break-all font-mono">{chosen.join(" ")}</span>
            <button className={primary} disabled={disabled} onClick={() => review(chosen)}>
              Revisar seleção ({chosen.length})
            </button>
            <button className={button} onClick={() => setChosen([])}>Limpar</button>
          </div>
        )}

        {summary && <p role="status" className="break-words p-3">{summary}</p>}
        {plan && <RegistryInstallReview items={plan} busy={disabled} stylesheet={project.tailwindCss}
          onCancel={() => setPlan(undefined)} onInstalled={(result, text, current) => {
            if (!onInstalled(result)) return;
            setSummary(text);
            if (!result.partial) setChosen(ids => ids.filter(id => !plan.includes(id)));
            if (!current) return;
            setPlan(undefined);
            setInstalls(count => count + 1);
          }} />}

        {/* Hidden instead of removed: closing the review goes back to the same item. */}
        {source !== undefined && (
          <div className={plan ? "hidden" : "flex min-h-0 flex-1"}>
            <RegistryCatalog key={String(source)} source={source} project={project} chosen={chosen} reviewing={disabled} installs={installs}
              onChoose={(id, on) => setChosen((ids) => on ? [...ids, id] : ids.filter((other) => other !== id))}
              onReview={review} onDraft={onDraft} />
          </div>
        )}
        {source === undefined && !plan && (
          <div className="braid-scroll min-h-0 flex-1 overflow-y-auto">
            {view.page === "start" && (
              <p className="p-5 leading-relaxed text-muted">Escolha um registry para ver os itens, ou adicione outros do diretório do shadcn.
                {" "}As consultas usam a CLI do shadcn, baixada pelo npx.</p>
            )}
            {view.page === "directory" && (
              <RegistryDirectory project={project} listings={listings} disabled={disabled} action={action} onList={setListings}
                onBrowse={(name) => show({ page: "items", source: name })} onUse={(name) => void use(name)}
                onSaved={(config, name) => { queueRegistryIndex(contextKey, name); onUpdate(config); show({ page: "items", source: name }); }} />
            )}
            {view.page === "project" && projectPage}
          </div>
        )}
      </div>
    </div>
  );
}
