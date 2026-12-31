import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { itemName, versionLabel } from "../../lib/agentSetup";
import { eventNote, kindWords, receivedBy, refusalOf, reviewedItems, updateSummary, type ReviewedItem, type UpdateSummary } from "../../lib/pluginReview";
import type { AgentSetup, CustomInput, CustomRefusal, PackageReview, SetupPackage } from "../../types";
import { ActionDialog } from "./ActionDialog";
import { ActionButton, Described, Foreign, PageLink, Switch } from "./controls";
import { ReviewCard } from "./ReviewCard";
import { kindNotes } from "./ReviewDialog";
import { useReveal } from "./useReveal";

interface Props {
  setup: AgentSetup;
  /** Asks for the package, or for the answer of a download that did not end. The same function while it is the same scope. */
  download: Download;
  wanted: Wanted;
  /** What it already answered. */
  first?: PackageReview;
  kind: SetupPackage["kind"];
  /** Until the answer. In the list of a source, a plugin can have another name. */
  name: string;
  /** The way out, when it is not **Cancelar**. */
  dismiss?: string;
  pending: boolean;
  /** An agent is at work, or another change is on its way. */
  locked: boolean;
  /** Why the last approval was refused. */
  error: string;
  /** Said when the approval is for every project. */
  reach: ReactNode;
  onApprove: (review: PackageReview, on: string[]) => void;
  /** Takes `error` away. */
  clearError: () => void;
  onClose: () => void;
}

/** A plugin of a source, or what the person typed. */
export type Wanted = { source: string; name: string } | CustomInput;
export type Download = (wanted: Wanted) => Promise<PackageReview>;

/** Downloads a package and shows all that it brings. It is only installed, or updated, from here. */
export function PluginReview({ setup, download, wanted, first, kind, name, dismiss = "Cancelar", pending, locked, error, reach, onApprove, clearError, onClose }: Props) {
  const [answer, setAnswer] = useState<{ review?: PackageReview; error?: CustomRefusal }>({ review: first });
  const [on, setOn] = useState<ReadonlySet<string>>(new Set(first?.on));
  const [attempt, setAttempt] = useState(0);
  const status = useRef<HTMLParagraphElement>(null);
  const of = JSON.stringify(wanted);
  useEffect(() => {
    if (first && !attempt) return;
    let active = true;
    setAnswer({});
    download(wanted).then(
      (review) => {
        if (!active) return;
        setOn(new Set(review.on));
        setAnswer({ review });
      },
      (failure) => { if (active) setAnswer({ error: refusalOf(failure) }); },
    );
    return () => { active = false; };
  }, [download, of, attempt]);
  const { review } = answer;
  const waiting = !review && !answer.error;
  const usable = !!review?.package.items.length;
  const { the, that } = kindWords[kind];

  function again() {
    clearError();
    // The button that had the focus leaves.
    status.current?.focus();
    setAttempt((value) => value + 1);
  }

  return (
    <ActionDialog title={`Revisar ${itemName({ kind, name: review?.package.name ?? name })}`}
      confirm={!usable ? undefined : review.update ? "Atualizar" : "Instalar"} dismiss={waiting || usable || first ? dismiss : "Fechar"}
      pending={pending} locked={locked} error={answer.error?.message ?? error}
      onConfirm={() => review && onApprove(review, review.package.items.map(({ id }) => id).filter((id) => on.has(id)))} onClose={onClose}>
      <p ref={status} role="status" tabIndex={-1} className={waiting ? "flex items-center gap-2" : "sr-only"}>
        {waiting ? (
          <>
            <LoaderCircle className="size-4 shrink-0 animate-spin text-accent" aria-hidden="true" />
            <span>Baixando e conferindo {the}, sem executar nem instalar nada. Você pode cancelar.</span>
          </>
        ) : review && "Revisão pronta."}
      </p>
      {answer.error && (
        <>
          <p>Não foi possível revisar {that}. Nada foi alterado.</p>
          {answer.error.retry && <ActionButton onClick={again}>Tentar de novo</ActionButton>}
        </>
      )}
      {review && (
        <>
          {/* First, because the person who was refused has to see it without looking for it. */}
          {error && !pending && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-workspace p-3">
              <p className="min-w-0 flex-1">{review.update ? "Nada foi atualizado." : "Nada foi instalado."} Tente outra vez ou revise {the} de novo.</p>
              <ActionButton onClick={again}>Revisar de novo</ActionButton>
            </div>
          )}
          {locked && !pending && <p>Há outra operação em andamento. Você pode {review.update ? "atualizar" : "instalar"} quando ela terminar.</p>}
          <Origin review={review} />
          {usable && (reach || (!setup.customized && <p>Vale só para este projeto, que passa a ter escolhas próprias.</p>))}
          <Contents review={review} on={on} locked={pending} onTurn={(ids, turnOn) => setOn((current) => {
            const next = new Set(current);
            for (const id of ids) if (turnOn) next.add(id); else next.delete(id);
            return next;
          })} />
        </>
      )}
    </ActionDialog>
  );
}

const noNews = (
  <p className="text-muted">O Braid não procura versões novas do que você adiciona. Para atualizar, adicione de novo.</p>
);

function Origin({ review }: { review: PackageReview }) {
  const { package: pkg, repository, commit, listedAs } = review;
  // A server in another computer has no page, and its item says where it is.
  if (!repository || !commit) {
    return pkg.docs && (
      <div className="space-y-1">
        <p><Foreign>{`${pkg.source} · ${versionLabel(pkg.version)}`}</Foreign> <PageLink label="Ver página" name={pkg.name} url={pkg.docs} /></p>
        {noNews}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      {pkg.summary && <Described text={pkg.summary} />}
      <p>
        <Foreign>{`github.com/${repository} · ${versionLabel(commit)}`}</Foreign>
        {pkg.version && pkg.version !== commit && <> · <Foreign>{versionLabel(pkg.version)}</Foreign></>}
        {" "}{pkg.docs && <PageLink label="Ver arquivos" name={pkg.name} url={pkg.docs} />}
      </p>
      {repository !== pkg.source && <p>Lista de plugins: <Foreign>{pkg.source}</Foreign></p>}
      {listedAs && <p>Na fonte, este plugin se chama <Foreign className="font-medium text-ink">{listedAs}</Foreign>.</p>}
      <p className="text-muted">O Braid não sabe quem fez este commit.</p>
      {pkg.byHand && noNews}
    </div>
  );
}

const Heading = ({ id, title, count }: { id: string; title: string; count?: number }) => (
  <h3 id={id} className="font-semibold text-ink">{title}{count ? ` · ${count}` : ""}</h3>
);

function Section({ title, count, note, children }: { title: string; count?: number; note?: ReactNode; children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="space-y-2">
      <Heading id={heading} title={title} count={count} />
      {note && <p>{note}</p>}
      {children}
    </section>
  );
}

const changeNames = { new: "Novo", edited: "Editado", removed: "Saiu" };
const changeColors = { new: "border-accent text-accent", edited: "border-warning text-warning", removed: "border-edge text-muted" };

const Change = ({ of }: { of: keyof typeof changeNames }) => (
  <span className={`inline-block shrink-0 rounded border px-1.5 text-[11px] font-medium leading-4 ${changeColors[of]}`}>{changeNames[of]}</span>
);

/** The first texts, and the others after a click. */
function Texts({ texts, label }: { texts: string[]; label?: string }) {
  const { list, count, more } = useReveal<HTMLUListElement>(8);
  return (
    <>
      <ul ref={list} aria-label={label} className="list-disc space-y-0.5 pl-4">
        {texts.slice(0, count).map((text, index) => <li key={index}><Foreign>{text}</Foreign></li>)}
      </ul>
      {texts.length > count && <More rest={texts.length - count} onClick={more} />}
    </>
  );
}

const More = ({ rest, note = "", onClick }: { rest: number; note?: string; onClick: () => void }) => (
  <ActionButton className="font-medium text-accent hover:underline" onClick={onClick}>
    {rest === 1 ? "Mostrar mais 1" : `Mostrar os outros ${rest}`}{note}
  </ActionButton>
);

/** What this version has that the approved one does not. */
function Update({ update, repository, of }: { update: UpdateSummary; repository: string | null; of: string }) {
  const { items, files, total } = update;
  const { list, count, more } = useReveal<HTMLUListElement>(12);
  const several = total !== 1;
  return (
    <div className="rounded-lg border border-accent p-3">
      <Section title="O que muda">
        {update.unknown && (
          <p>
            Não dá para comparar, porque os arquivos que você aprovou mudaram ou não estão mais neste computador. Confira
            tudo de novo.
          </p>
        )}
        {update.nothing && <p>Nada mudou no conteúdo {of}.</p>}
        {update.previousRepository && repository && (
          <p className="text-warning">
            O plugin vinha de <Foreign>{update.previousRepository}</Foreign> e agora vem de <Foreign>{repository}</Foreign>.
          </p>
        )}
        {/* A hook that was edited has another id, and without the files nobody can tell it from one that left. */}
        {update.unknown && !!items.length && <p>Estes itens estavam ligados e não existem mais, ou não do mesmo jeito:</p>}
        {!!items.length && (
          <ul ref={list} aria-label="Itens" className="space-y-1">
            {items.slice(0, count).map(({ key, label, change }) => (
              <li key={key} className="flex items-baseline gap-2">{!update.unknown && <><Change of={change} />{" "}</>}<Foreign className="min-w-0">{label}</Foreign></li>
            ))}
          </ul>
        )}
        {items.length > count && <More rest={items.length - count} onClick={more} />}
        {!!total && (
          <details open={total <= 10}>
            <summary className="cursor-pointer font-medium text-ink">
              {total} {items.length ? several ? "outros arquivos mudaram" : "outro arquivo mudou" : several ? "arquivos mudaram" : "arquivo mudou"}
            </summary>
            <p className="mt-1">Um hook ou MCP pode usar um arquivo sem que isso apareça no comando dele.</p>
            <ul aria-label="Arquivos" className="mt-1 space-y-1">
              {files.map(({ path, change }) => (
                <li key={path} className="flex items-baseline gap-2"><Change of={change} />{" "}<Foreign className="min-w-0 font-mono text-xs">{path}</Foreign></li>
              ))}
            </ul>
            {total > files.length && <p className="mt-1">Só os primeiros {files.length} aparecem aqui.</p>}
          </details>
        )}
      </Section>
    </div>
  );
}

interface ContentsProps {
  review: PackageReview;
  on: ReadonlySet<string>;
  /** The choices were sent, and stay as they went until the answer. */
  locked: boolean;
  onTurn: (ids: string[], on: boolean) => void;
}

function Contents({ review, ...choice }: ContentsProps) {
  const { package: pkg, leftOut } = review;
  const groups = useMemo(() => reviewedItems(review), [review]);
  const update = useMemo(() => updateSummary(review), [review]);
  const { hooks, local, remote, skills, commands, agents } = groups;
  const usable = !!pkg.items.length;
  const words = kindWords[pkg.kind];
  const out = !!(pkg.unsupported.length || leftOut.length) && (
    <Section title="O que fica de fora">
      {!!pkg.unsupported.length && <><p>Nenhum agente recebe:</p><Texts texts={pkg.unsupported} label="Nenhum agente recebe" /></>}
      {!!leftOut.length && <><p>Pastas de outros plugins da mesma fonte:</p><Texts texts={leftOut} label="Pastas de outros plugins" /></>}
    </Section>
  );
  if (!usable) {
    return (
      <>
        <p className="font-medium text-ink">
          {words.This} não tem nada que o Braid possa usar.{update && !update.unknown && " A versão que você aprovou continua em uso."}
        </p>
        {out}
      </>
    );
  }
  return (
    <>
      {update && <Update update={update} repository={review.repository} of={words.of} />}
      <Items title="Hooks" note="Os hooks rodam sem passar pela aprovação do agente." items={hooks} {...choice} />
      <Items title="MCPs neste computador" note="Cada um executa um programa neste computador, com acesso ao projeto." items={local} {...choice} />
      {hooks.length || local.length ? (
        <p>
          O Braid não confere o que estes programas e scripts baixam ou executam. As dependências de um pacote não têm
          versão fixa, e o Braid não avisa quando um pacote com versão fixa ganha uma versão nova.
        </p>
      ) : pkg.kind === "plugin" && <p>Nenhum hook ou MCP deste plugin vai rodar neste computador.</p>}
      <Items title="MCPs em outro servidor" note="O servidor recebe o que o agente envia a ele." items={remote} {...choice} />
      <Items title="Skills" note={kindNotes.skill} items={skills} {...choice} />
      <Items title="Comandos" note={kindNotes.command} items={commands} {...choice} />
      <Items title="Subagentes" note={kindNotes.agent} items={agents} {...choice} />
      <Section title="O que cada agente recebe" note={`${choice.on.size} de ${pkg.items.length} ${pkg.items.length === 1 ? "item ligado" : "itens ligados"}.`}>
        <ul className="space-y-1">
          {receivedBy(review, choice.on).map(({ name, receives, misses, waits }) => (
            <li key={name} className="flex gap-3">
              <span className="w-28 shrink-0 font-medium text-ink">{name}</span>
              <span className="min-w-0">{receives || (waits ? "Nada até você informar a chave" : "Nada")}.{misses && ` Não recebe ${misses}.`}</span>
            </li>
          ))}
        </ul>
        {pkg.items.some(({ id, state }) => state === "needsKey" && choice.on.has(id)) && <p>Um MCP que precisa de chave só vai para o agente depois que você a informar.</p>}
        {!!remote.length && <p>O agente Personalizado só recebe um MCP de outro servidor se aceitar esse tipo.</p>}
      </Section>
      {out}
    </>
  );
}

/** One kind of item, each with its switch. A long list starts with what changed and with what has a warning. */
function Items({ title, note, items, on, locked, onTurn }: Omit<ContentsProps, "review"> & { title: string; note: string; items: ReviewedItem[] }) {
  const heading = useId();
  // What runs on this computer is already on, so none of it can be below a button.
  const isLocal = items.some(({ kind, remote }) => kind === "hook" || (kind === "mcp" && !remote));
  const isRemote = items.some(({ remote }) => remote);
  const { list, count, more } = useReveal<HTMLUListElement>(isLocal ? items.length : isRemote ? 8 : 3);
  if (!items.length) return null;
  const rest = items.slice(count);
  const [changed, warned] = [rest.filter(({ change }) => change).length, rest.filter(({ warnings }) => warnings.length).length];
  const isAnyOn = items.some(({ id }) => on.has(id));
  // The others have a consequence of their own, which the person has to see beside the switch.
  const plain = items.filter(({ takes, state, keyRefusal }) => takes === undefined && !(state === "needsKey" && keyRefusal));
  return (
    <section aria-labelledby={heading} className={`space-y-2 ${items[0].kind === "hook" ? "rounded-lg border border-warning p-3" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <Heading id={heading} title={title} count={items.length} />
        {items.length > 1 && (isAnyOn || !!plain.length) && (
          <ActionButton className="shrink-0 text-accent hover:underline" label={`${isAnyOn ? "Desligar" : "Ligar"} todos: ${title}`} locked={locked}
            onClick={() => onTurn((isAnyOn ? items : plain).map(({ id }) => id), !isAnyOn)}>{isAnyOn ? "Desligar todos" : "Ligar todos"}</ActionButton>
        )}
      </div>
      <p>{note}</p>
      <ul ref={list} className="space-y-2">
        {items.slice(0, count).map((item) => <Item key={item.id} item={item} on={on} locked={locked} onTurn={onTurn} />)}
      </ul>
      {!!rest.length && (
        <More rest={rest.length} onClick={more}
          note={[changed && `, ${changed} com mudança`, warned && `, ${warned} com aviso`].filter(Boolean).join("")} />
      )}
    </section>
  );
}

function Item({ item, on, locked, onTurn }: Omit<ContentsProps, "review"> & { item: ReviewedItem }) {
  const isOn = on.has(item.id);
  const event = item.kind === "hook" && eventNote(item.name);
  const lacking = isOn ? item.depends.filter(({ id }) => !on.has(id)) : [];
  return (
    <ReviewCard item={item} label={item.label} badge={item.change && <>{" "}<Change of={item.change} /></>}
      control={<Switch label={item.label} checked={isOn} locked={locked} busy={false} onChange={(turnOn) => onTurn([item.id], turnOn)} />}>
      {event && <p>Roda {event}.</p>}
      {item.remote && <p>Este servidor não tem versão. O conteúdo pode mudar sem aviso.</p>}
      {item.state === "needsKey" && (
        <p className="text-warning">
          <span className="font-medium">Precisa de chave.</span>{" "}
          {item.keyRefusal ? <Foreign>{item.keyRefusal}</Foreign> : "Depois de instalar, você a informa em Instalados."}
          {" "}Sem ela, o agente não recebe este MCP.
        </p>
      )}
      {item.takes !== undefined && (
        <p>Já existe um MCP com este nome ligado, em <Foreign>{item.takes}</Foreign>. Ligar este desliga o outro.</p>
      )}
      {lacking.map(({ id, label }) => (
        <p key={id} className="text-warning">Usa arquivos de <Foreign>{label}</Foreign>, que está desligado. Pode não funcionar.</p>
      ))}
    </ReviewCard>
  );
}
