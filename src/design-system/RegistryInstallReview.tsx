import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../lib/tauri";
import type { ShadcnAddOutcome, ShadcnAddPlan } from "../types";
import { PlanFiles, styleImports } from "./RegistryCatalog";
import { button, consent, primary, useAction } from "./registryUi";

interface Props {
  items: string[];
  busy: boolean;
  stylesheet?: string | null;
  onCancel: () => void;
  onInstalled: (result: ShadcnAddOutcome, summary: string, current: boolean) => void;
}

export function RegistryInstallReview({ items, busy, stylesheet, onCancel, onInstalled }: Props) {
  const [plan, setPlan] = useState<ShadcnAddPlan>();
  const [overwrite, setOverwrite] = useState(false);
  const { pending, run, message } = useAction();
  const mounted = useRef(false);
  // A review is mounted for a single selection. StrictMode can replay its effects.
  const request = useRef<Promise<ShadcnAddPlan>>(undefined);
  useLayoutEffect(() => {
    mounted.current = true;
    if (!request.current) {
      request.current = api.planShadcnAdd(items);
      void run("plan", async () => setPlan(await request.current!));
    }
    return () => { mounted.current = false; };
  }, []);

  const install = () => plan && run("add", async () => {
    const done = await api.addShadcnItems(items, overwrite, plan.revision, plan.pendingInstall?.revision);
    const imports = styleImports(plan, stylesheet);
    const summary = done.warning ?? (`Instalação concluída. Arquivos criados: ${done.created.length}. Substituídos: ${done.replaced.length}. Mantidos: ${done.kept.length}.` +
      (imports.length ? ` Falta acrescentar ${imports.join(" ")} em ${stylesheet ?? "sua folha de estilo principal"}.` : ""));
    // The project still needs the rescan if the user left this review during the write.
    onInstalled(done, summary, mounted.current);
  });
  if (!plan) return <div className="space-y-3 p-5">
    {message || <p role="status">Analisando…</p>}
    <button className={button} onClick={onCancel}>Cancelar</button>
  </div>;
  const existing = plan.files.filter(file => file.action === "overwrite").length;
  return (
    <section aria-label="Revisão da instalação" className="figmify-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-5 leading-relaxed">
      {message}
      <h2 className="text-sm font-semibold text-ink">Revisão da instalação</h2>
      <p><code className="break-all">{plan.command}</code></p>
      <PlanFiles plan={plan} stylesheet={stylesheet} />
      {plan.dependencies.length > 0 && (
        <p className="break-words">Pacotes: <span className="font-mono">{plan.dependencies.join(", ")}</span></p>
      )}
      {plan.other.map((line) => <p key={line} className="break-words">{line}</p>)}
      {existing > 0 && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={overwrite} disabled={!!pending} onChange={(e) => setOverwrite(e.target.checked)} />
          Substituir os arquivos que já existem ({existing}). Desmarcado, eles são mantidos.
        </label>
      )}
      <p className="text-muted">O código vem de terceiros e passa a fazer parte do projeto. Confira a origem antes de instalar.</p>
      {consent(plan.pendingInstall)}
      <div className="flex gap-2">
        <button className={primary} disabled={busy || !!pending} onClick={() => void install()}>
          {pending === "add" ? "Instalando…" : plan.pendingInstall ? "Confiar e instalar" : "Instalar no projeto"}
        </button>
        <button className={button} disabled={pending === "add"} onClick={() => onCancel()}>Cancelar</button>
      </div>
    </section>
  );
}
