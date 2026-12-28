import { useId, type ReactNode } from "react";
import { api } from "../../lib/tauri";
import type { AgentSetup } from "../../types";
import { button, primary } from "../registryUi";
import { ActionButton, Foreign, Refusal } from "./controls";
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
  const name = setup.packages.find((pkg) => pkg.key === update.key)?.name ?? update.key.replace(/^[^:]*:/, "");
  return (
    <Notice title={<>O plugin <Foreign>{name}</Foreign> mudou neste Braid</>}>
      <p>
        Nada muda até você atualizar o padrão. O que está ligado nele continua ligado, e os itens novos entram desligados,
        para você ligar.
      </p>
      {inProject && (
        <p>
          A mudança vale para todos os projetos deste computador que seguem o padrão do <Foreign>{designSystem}</Foreign>.
          {setup.customized && " Este projeto tem escolhas próprias e só recebe o plugin novo se voltar ao padrão."}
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

/** The default changed after the person customized the project, which has its folder in `project`. */
export function DefaultNotice({ setup, project, locked, changes }: Props & { project: string }) {
  const { defaultUpdate: update, designSystem, profile } = setup;
  if (!update) return null;
  const at = "update";
  const answer = (accept: boolean) => void changes.change(at, () =>
    api.answerDefaultUpdate({ project, profile }, update.digest, accept));
  return (
    <Notice title={<>O padrão do <Foreign>{designSystem}</Foreign> mudou</>}>
      <p>
        Este projeto tem escolhas próprias e continua como está. Atualizar desfaz essas escolhas, também em{" "}
        <code className="whitespace-nowrap">.braid/design-systems.json</code>, que a equipe recebe pelo repositório.
      </p>
      {update.losing.length ? (
        <>
          <p>Ao atualizar, você perde o que escolheu para estes itens, e eles ficam como no padrão:</p>
          <ul className="list-disc space-y-0.5 pl-4 text-ink">
            {/* Two hooks can have the same name. */}
            {update.losing.map((name, index) => <li key={index}><Foreign>{name}</Foreign></li>)}
          </ul>
        </>
      ) : <p>Nenhum item muda agora. Ao atualizar, o projeto passa a acompanhar as mudanças do padrão.</p>}
      <p className="text-muted">Se você mantiver, o Braid só pergunta de novo quando o padrão mudar outra vez.</p>
      <Refusal at={at} failure={changes.failure} />
      <div className="flex flex-wrap gap-2">
        <ActionButton className={primary} locked={locked} onClick={() => answer(true)}>
          {changes.pending === at ? "Aguarde…" : "Atualizar"}
        </ActionButton>
        <ActionButton className={button} locked={locked} onClick={() => answer(false)}>Manter as minhas mudanças</ActionButton>
      </div>
    </Notice>
  );
}
