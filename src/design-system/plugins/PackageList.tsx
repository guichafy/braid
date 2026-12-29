import { useId, useState } from "react";
import { BookOpen, ChevronRight, Package, Plug, Trash2 } from "lucide-react";
import { activeLabel, isOn, itemName, kindLabel, packageOrigin, versionLabel } from "../../lib/agentSetup";
import { api } from "../../lib/tauri";
import type { SetupItem, SetupPackage } from "../../types";
import { ActionButton, Described, Foreign, Lines, PageLink, Refusal, rows, Summary, Switch } from "./controls";
import { ServerKeys, type KeyPlace } from "./ServerKeys";
import type { SetupChanges } from "./useAgentSetup";
import type { Updates } from "./usePackageUpdates";

interface Props {
  packages: SetupPackage[];
  /** Also the ones of other lists, which can have an MCP server with the same name. */
  all: SetupPackage[];
  connected: boolean;
  locked: boolean;
  changes: SetupChanges;
  updates: Updates;
  /** Why something that is on stays out, by `<package>/<item>`. */
  reasons: Map<string, string>;
  keys: KeyPlace;
  /** Whether the default can approve something of it now. */
  isApprovable: (pkg: SetupPackage) => boolean;
  /** Whether **Explorar** has it, for a package that this computer does not know. */
  isOffered: (pkg: SetupPackage) => boolean;
  /** Whether this source can be asked for the plugin again. */
  isEnabled: (source: string) => boolean;
  onExplore: (name: string) => void;
  /** Downloads a plugin of a source, and shows it before anything changes. */
  onPlugin: (pkg: SetupPackage) => void;
  /** Turns these items on after the person sees what they are. Without `ids`, every one that the package has. */
  onReview: (pkg: SetupPackage, ids?: string[]) => void;
  onRemove: (pkg: SetupPackage) => void;
}

const icons = { plugin: Package, skill: BookOpen, mcp: Plug };
const quiet = "inline-flex items-center gap-1 rounded text-muted hover:text-ink";

/** What the project has, each one with its items. */
export function PackageList({ packages, ...props }: Props) {
  return (
    <div className={rows}>
      {packages.map((pkg) => <PackageRow key={pkg.key} pkg={pkg} {...props} />)}
    </div>
  );
}

function PackageRow({ pkg, connected, locked, changes, updates, isApprovable, isOffered, isEnabled, onExplore, onPlugin, onRemove, ...rest }: Omit<Props, "packages"> & { pkg: SetupPackage }) {
  const heading = useId();
  const list = useId();
  const plugin = pkg.kind === "plugin";
  const [open, setOpen] = useState(() => pkg.items.some((item) => !["on", "off"].includes(item.state)));
  if (!open && rest.keys.wanted.startsWith(`${pkg.key}/`)) setOpen(true);
  const Icon = icons[pkg.kind];
  const active = pkg.items.some(isOn);
  const turn = useTurn(pkg, changes, rest.onReview);
  const item = pkg.items[0];
  const canTurn = connected && pkg.known;
  const inDefault = changes.scope.kind === "default";
  // Its source and its name there are known, and only the files are missing.
  const lost = connected && !pkg.known && pkg.entry !== null;
  const canReviewAgain = lost && isEnabled(pkg.source);
  const offered = !lost && !pkg.byHand && isOffered(pkg);
  const itemProps = { pkg, connected, locked, changes, all: rest.all, reasons: rest.reasons, keys: rest.keys, onReview: rest.onReview };
  return (
    <article aria-labelledby={heading} className="space-y-2 p-4">
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 id={heading} className="text-sm font-semibold text-ink"><Foreign>{pkg.name}</Foreign></h3>
          <p className="text-muted">
            {kindLabel(pkg.kind)} · <Foreign>{packageOrigin(pkg)}</Foreign>
            {plugin && connected && pkg.known && activeLabel(pkg) && <> · {activeLabel(pkg)}</>}
          </p>
        </div>
        {!connected ? <span className="shrink-0 text-muted">Não enviado</span> : canTurn && (plugin
          ? !!pkg.items.length && (
            <Switch label={pkg.name} checked={active} locked={locked} busy={changes.pending === pkg.key}
              onChange={(on) => turn(pkg.key, on)} />
          ) : (
            <Switch label={itemName(pkg)} checked={active} locked={locked} busy={changes.pending === pkg.key}
              onChange={(on) => turn(pkg.key, on)} />
          ))}
      </div>
      <div className="space-y-2 pl-7">
        <Refusal at={pkg.key} failure={changes.failure} />
        {pkg.summary && <Described text={pkg.summary} />}
        {!plugin && item && <ItemNotes {...itemProps} item={item} skipSummary={pkg.summary} />}
        {!pkg.known && <Unknown pkg={pkg} connected={connected} offered={offered} approvable={isApprovable(pkg)} inDefault={inDefault} lost={lost} canReviewAgain={canReviewAgain} />}
        {connected && pkg.known && pkg.entry !== null && <Update pkg={pkg} updates={updates} onPlugin={onPlugin} />}
        {!!pkg.unsupported.length && (
          <p className="text-muted">Nenhum agente recebe: <Foreign>{pkg.unsupported.join(", ")}</Foreign>.</p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {plugin && !!pkg.items.length && (
            <button type="button" aria-expanded={open} aria-controls={list} aria-label={`Itens de ${pkg.name}`}
              className={quiet} onClick={() => setOpen(!open)}>
              <ChevronRight className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden="true" />
              {pkg.items.length === 1 ? "1 item" : `${pkg.items.length} itens`}
            </button>
          )}
          {canReviewAgain && (
            <ActionButton className="text-accent hover:underline" label={`Revisar ${pkg.name} de novo`}
              onClick={() => onPlugin(pkg)}>Revisar de novo</ActionButton>
          )}
          {connected && !pkg.known && offered && (
            <ActionButton className="text-accent hover:underline" label={`Revisar ${pkg.name} em Explorar`}
              onClick={() => onExplore(pkg.name)}>Revisar em Explorar</ActionButton>
          )}
          {pkg.docs && <PageLink label="Documentação" name={pkg.name} url={pkg.docs} />}
          {inDefault && pkg.builtin && !pkg.known && (
            <ActionButton className="text-accent hover:underline" label={`Usar o plugin deste Braid: ${pkg.name}`} locked={locked}
              onClick={() => void changes.change(pkg.key, () => api.acceptBuiltin(changes.scope, pkg.key))}>Usar o plugin deste Braid</ActionButton>
          )}
          {connected && !(pkg.builtin && (pkg.known || inDefault)) && (
            <ActionButton className={quiet + " hover:text-danger"} label={`Remover ${pkg.name}`} locked={locked}
              icon={<Trash2 className="size-3.5" aria-hidden="true" />} onClick={() => onRemove(pkg)}>Remover</ActionButton>
          )}
        </div>
        {plugin && (
          <ul id={list} hidden={!open} className="space-y-3 border-l border-line pl-4 pt-1">
            {pkg.items.map((it) => <ItemRow key={it.id} {...itemProps} item={it} />)}
          </ul>
        )}
      </div>
    </article>
  );
}

/** What the source says about a newer version. Nothing when it is the current one. */
function Update({ pkg, updates, onPlugin }: Pick<Props, "updates" | "onPlugin"> & { pkg: SetupPackage }) {
  const { version, unchecked } = updates.of(pkg.key);
  if (updates.checking) return <p className="text-muted">Conferindo se há uma versão nova…</p>;
  if (version) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-accent px-3 py-2">
        <p className="min-w-0 flex-1 text-ink">Há uma atualização: <Foreign>{versionLabel(version)}</Foreign>.</p>
        <ActionButton label={`Revisar atualização de ${pkg.name}`} onClick={() => onPlugin(pkg)}>Revisar atualização</ActionButton>
      </div>
    );
  }
  return unchecked && (
    <p className="text-muted">
      Não foi possível conferir se há uma versão nova. <Foreign>{unchecked}</Foreign>{" "}
      <ActionButton className="text-accent hover:underline" label={`Conferir ${pkg.name} de novo`} onClick={updates.again}>Conferir de novo</ActionButton>
    </p>
  );
}

function Unknown({ pkg, connected, offered, approvable, inDefault, lost, canReviewAgain }:
  Record<"connected" | "offered" | "approvable" | "inDefault" | "lost" | "canReviewAgain", boolean> & { pkg: SetupPackage }) {
  if (approvable) return <p>O padrão já tem este item.{connected && " Aprove no começo desta página."}</p>;
  const exit = !connected ? ""
    : canReviewAgain ? " Revise o plugin de novo para voltar a usá-lo."
    : lost ? " Para revisar de novo, ative a fonte dele em Explorar. Você também pode remover o plugin."
    : pkg.byHand ? " Use Adicionar com a mesma origem para revisar de novo. Você também pode remover o item."
    : offered ? " Revise o item em Explorar para instalá-lo aqui."
    : pkg.kind === "plugin" ? inDefault && pkg.builtin ? ""
      // The list of a source can have another name, and only a review tells the one that is here.
      : ` Procure o plugin em Explorar, onde ele pode ter outro nome. Você também pode removê-lo${inDefault ? "" : " ou voltar ao padrão"}.`
    : " Nenhuma fonte ativa oferece este item. Adicione a fonte em Explorar ou remova o item.";
  return (
    <p className="text-warning">
      {pkg.digest
        ? "Os arquivos aprovados mudaram ou não estão mais neste computador, e o agente não os recebe."
        : "O repositório cita este nome, e o Braid não tem o conteúdo neste computador."}
      {exit}
    </p>
  );
}

type ItemProps = Pick<Props, "all" | "connected" | "locked" | "changes" | "reasons" | "keys" | "onReview"> & { pkg: SetupPackage; item: SetupItem };

function ItemRow(props: ItemProps) {
  const { pkg, item, connected, locked, changes } = props;
  const at = `${pkg.key}/${item.id}`;
  const turn = useTurn(pkg, changes, props.onReview);
  return (
    <li className="space-y-1">
      <div className="flex items-start gap-3">
        <p className="min-w-0 flex-1 font-medium text-ink"><Foreign>{itemName(item)}</Foreign></p>
        {!connected ? <span className="shrink-0 text-muted">Não enviado</span> : pkg.known && (
          <Switch label={itemName(item)} checked={isOn(item)} locked={locked} busy={changes.pending === at}
            onChange={(on) => turn(at, on, [item.id])} />
        )}
      </div>
      <ItemNotes {...props} />
      <Refusal at={at} failure={changes.failure} />
    </li>
  );
}

/** What runs, what to look out for, and why it is not simply on or off. */
function ItemNotes({ pkg, item, all, connected, reasons, keys, locked, changes, onReview, skipSummary }: ItemProps & { skipSummary?: string }) {
  const turn = useTurn(pkg, changes, onReview);
  const rival = item.kind === "mcp" && !isOn(item) && all.find((other) => other.key !== pkg.key
    && other.items.some((it) => it.kind === "mcp" && it.name === item.name && isOn(it)));
  return (
    <>
      {item.summary && item.summary !== skipSummary && <Summary kind={item.kind} text={item.summary} />}
      {item.detail && <Lines text={item.detail} className="font-mono text-[11px] text-muted" />}
      {!!item.warnings.length && (
        <ul className="list-disc space-y-0.5 pl-4 text-warning">
          {item.warnings.map((warning, index) => <li key={index}><Foreign>{warning}</Foreign></li>)}
        </ul>
      )}
      {item.state === "review" && pkg.known && (
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-medium text-warning">Precisa de revisão</span>
          <ActionButton className="text-accent hover:underline" label={`Manter desligado: ${itemName(item)}`} locked={locked}
            onClick={() => turn(pkg.kind === "plugin" ? `${pkg.key}/${item.id}` : pkg.key, false, [item.id])}>Manter desligado</ActionButton>
        </p>
      )}
      {item.state === "needsKey" && (
        <p className="text-warning">
          <span className="font-medium">Precisa de chave.</span>{" "}
          <Foreign>{reasons.get(`${pkg.key}/${item.id}`) ?? "Este MCP depende de uma variável que não foi informada."}</Foreign>
          {" "}Sem ela, o agente não recebe este MCP.
        </p>
      )}
      {connected && pkg.known && !!item.variables.length && <ServerKeys {...{ pkg, item, locked, changes, keys }} />}
      {rival && <p className="text-muted">Já existe um MCP com este nome ligado, em <Foreign>{rival.name}</Foreign>. Ligar este desliga o outro.</p>}
    </>
  );
}

/** Changes only `ids`, or every item without them. Hooks, and what is not approved here, go through a review first. */
function useTurn(pkg: SetupPackage, { scope, change }: SetupChanges, onReview: Props["onReview"]) {
  return (at: string, on: boolean, ids?: string[]) => {
    const asked = pkg.items.filter((item) => !ids || ids.includes(item.id));
    if (on && asked.some((item) => !isOn(item) && (item.state === "review" || item.kind === "hook"))) onReview(pkg, ids);
    else void change(at, () => api.setPackageItems(scope, pkg, asked.map((item) => item.id), on));
  };
}
