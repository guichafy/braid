import { useId, type ReactNode } from "react";
import { api } from "../../lib/tauri";
import type { AgentSetup } from "../../types";
import { button, primary } from "../registryUi";
import { ActionButton, Foreign, Refusal } from "./controls";
import { ReturnChanges, useStandard } from "./ReturnChanges";
import type { SetupChanges } from "./useAgentSetup";

interface Props {
  setup: AgentSetup;
  locked: boolean;
  changes: SetupChanges;
}

function Notice({ title, children }: { title: ReactNode; children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="space-y-3 rounded-xl border border-accent bg-panel p-4">
      <h2 id={heading} className="text-sm font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

/** This version of the app brings a package in another way. What changes is not known, and not even the number of the
 *  version has to be another one. */
export function BuiltinNotice({ setup, locked, changes }: Props) {
  const { builtinUpdate: update, designSystem } = setup;
  if (!update) return null;
  const at = "builtin";
  const inProject = changes.scope.kind === "project";
  const pkg = setup.packages.find(({ key }) => key === update.key);
  const name = pkg?.name ?? update.key.replace(/^[^:]*:/, "");
  return (
    <Notice title={<>O plugin <Foreign>{name}</Foreign> mudou neste Braid</>}>
      <p>
        Nada muda até você atualizar o padrão. O que está ligado nele continua ligado, e os itens novos entram desligados,
        para você ligar.
      </p>
      {inProject && (
        <p>
          A mudança vale para todos os projetos deste computador que seguem o padrão do <Foreign>{designSystem}</Foreign>.
          {/* A choice of the team that nobody accepted here approves nothing yet, and connecting takes the new one. */}
          {setup.customized && pkg?.known && " Este projeto tem escolhas próprias e só recebe o plugin novo se voltar ao padrão."}
        </p>
      )}
      <Refusal at={at} failure={changes.failure} />
      <ActionButton className={primary} locked={locked}
        onClick={() => void changes.change(at, () => api.acceptBuiltin(changes.scope, update.key))}>
        {changes.pending === at ? "Aguarde…" : "Atualizar o padrão"}
      </ActionButton>
    </Notice>
  );
}

/** The default changed after the person customized the project, which has its folder in `project`. `digest` is the one
 *  of `defaultUpdate`. */
export function DefaultNotice({ setup, digest, project, locked, changes }: Props & { digest: string; project: string }) {
  const { designSystem, defaultKey, profile } = setup;
  const reading = useStandard(defaultKey, digest);
  const at = "update";
  const answer = (accept: boolean) => void changes.change(at, () =>
    api.answerDefaultUpdate({ project, profile }, digest, accept));
  return (
    <Notice title={<>O padrão do <Foreign>{designSystem}</Foreign> mudou</>}>
      <p>
        Este projeto tem escolhas próprias e continua como está. Atualizar desfaz essas escolhas, também em{" "}
        <code className="whitespace-nowrap">.braid/design-systems.json</code>, que a equipe recebe pelo repositório.
      </p>
      <ReturnChanges {...reading} setup={setup} lead="Ao atualizar, isto muda no projeto:" />
      <p className="text-muted">Se você mantiver, o Braid só pergunta de novo quando o padrão mudar outra vez.</p>
      <Refusal at={at} failure={changes.failure} />
      <div className="flex flex-wrap gap-2">
        <ActionButton className={primary} locked={locked || !reading.standard} onClick={() => answer(true)}>
          {changes.pending === at ? "Aguarde…" : "Atualizar"}
        </ActionButton>
        <ActionButton className={button} locked={locked} onClick={() => answer(false)}>Manter as minhas mudanças</ActionButton>
      </div>
    </Notice>
  );
}
