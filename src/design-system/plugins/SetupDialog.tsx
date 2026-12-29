import { isReplaced, itemName, marketKey, packageOrigin } from "../../lib/agentSetup";
import type { Offer } from "../../lib/explore";
import { api } from "../../lib/tauri";
import type { AgentSetup, MarketplaceItem, PackageReview, SetupPackage, SetupScope } from "../../types";
import { ActionDialog } from "./ActionDialog";
import { AddDialog } from "./AddDialog";
import { Foreign, PageLink } from "./controls";
import { PluginReview, type Download } from "./PluginReview";
import { ReturnDialog } from "./ReturnDialog";
import { ReviewDialog } from "./ReviewDialog";

/** `shown` is what the person is looking at. It only changes in front of them, after a refusal. */
export type Asked = { shown: AgentSetup } & (
  | { kind: "items"; key: string; ids?: string[] }
  | { kind: "repository"; id: string }
  | { kind: "install"; item: MarketplaceItem }
  | { kind: "plugin"; source: string; name: string }
  /** `blocked`: why only a source can be added now. */
  | { kind: "add"; blocked: string }
  | { kind: "remove"; pkg: SetupPackage }
  | { kind: "return"; project: string });

/** What **Instalar** opens in a row of **Explorar**. */
export const toInstall = (shown: AgentSetup, offer: Offer): Asked => offer.kind === "plugin"
  ? { kind: "plugin", shown, source: offer.source, name: offer.name } : { kind: "install", shown, item: offer.item };

interface Props {
  asked: Asked;
  scope: SetupScope;
  pending: boolean;
  locked: boolean;
  error: string;
  /** With `installed`, the package that the task installs, the person goes to what is still missing in it. */
  confirm: (task: () => Promise<AgentSetup>, installed?: string) => void;
  download: Download;
  /** Takes `error` away. */
  clearError: () => void;
  onSource: () => void;
  onClose: () => void;
}

/** Everything that waits for a confirmation. Sends exactly what is on the screen. */
export function SetupDialog({ asked, scope, locked, confirm, download, clearError, onSource, ...rest }: Props) {
  const { shown } = asked;
  const inDefault = scope.kind === "default";
  const reach = inDefault && <p>Isso vale para todos os projetos deste computador que seguem o padrão.</p>;
  if (asked.kind === "return") {
    return (
      <ReturnDialog {...rest} locked={locked} setup={shown}
        onConfirm={(seen) => confirm(() => api.followDefault({ project: asked.project, profile: shown.profile }, seen))} />
    );
  }
  if (asked.kind === "remove") {
    const { pkg } = asked;
    return (
      <ActionDialog {...rest} title={`Remover ${itemName(pkg)}?`} confirm="Remover" locked={locked}
        onConfirm={() => confirm(() => api.removePackage(scope, pkg.key))}>
        {reach}
        <p>
          {pkg.kind === "plugin" && pkg.items.length
            ? <>O agente deixa de receber: <Foreign>{pkg.items.map(itemName).join(", ")}</Foreign>.</>
            : "O agente deixa de receber este item."}
          {" "}Para usar de novo, é preciso instalar e revisar.
          {pkg.items.some((item) => item.savedKeys.length) && " As chaves informadas aqui saem do cofre do sistema."}
        </p>
      </ActionDialog>
    );
  }
  const review = {
    ...rest, setup: shown, download, locked, reach, clearError,
    onApprove: ({ token, package: pkg }: PackageReview, on: string[]) => confirm(() => api.approvePackage(scope, token, on), pkg.key),
  };
  if (asked.kind === "add") return <AddDialog {...review} blocked={asked.blocked} onSource={onSource} />;
  if (asked.kind === "plugin") return <PluginReview {...review} wanted={{ source: asked.source, name: asked.name }} kind="plugin" name={asked.name} />;
  if (asked.kind === "install") {
    const { id, server, source } = asked.item;
    // After a refusal, it is what **Explorar** has now.
    const item = shown.market.items.find((it) => marketKey(it) === marketKey(asked.item) && it.source === source);
    const kind = server ? "mcp" : "skill";
    const title = `Instalar ${itemName({ kind, name: id })}`;
    if (!item) {
      return (
        <ReviewDialog {...rest} title={title} confirm="Instalar" locked items={[]} onConfirm={() => {}}>
          <p>Este recurso não está mais em Explorar.</p>
        </ReviewDialog>
      );
    }
    const { summary, warning } = item;
    return (
      <ReviewDialog {...rest} title={title} confirm="Instalar" locked={locked}
        items={[{
          id, kind, name: id, summary, origin: packageOrigin({ ...item, known: true, builtin: false }),
          detail: item.package && `npx --yes ${item.package}`,
          warnings: warning ? [warning] : [],
          links: (
            <>
              <PageLink label="Documentação" name={id} url={item.docs} />
              {item.audit && <PageLink label="Auditoria" name={id} url={item.audit} />}
            </>
          ),
        }]}
        onConfirm={() => confirm(() => api.approveMarketplaceItem(item, scope))}>
        {reach}
        <p>{server
          ? "O Braid fixa esta versão. O npx baixa e executa o pacote quando o agente conecta."
          : "O Braid baixa a skill do GitHub neste commit, confere o conteúdo e guarda nos dados do app. Os arquivos do repositório não mudam."}</p>
      </ReviewDialog>
    );
  }
  if (asked.kind === "repository") {
    const item = shown.repository.find((it) => it.id === asked.id && !it.blocked);
    return (
      <ReviewDialog {...rest} title={item ? `Incluir ${itemName(item)}` : "Incluir item do repositório"} confirm="Incluir"
        items={item ? [{ ...item, origin: item.path }] : []} locked={locked || !item}
        onConfirm={() => item && confirm(() => api.setRepositoryItem(item.id, item.hash, true))}>
        <p>{item
          ? "A escolha vale para o conteúdo de agora. Se ele mudar, o Braid pede uma nova revisão."
          : "Este item não está mais no repositório ou não pode ser incluído."}</p>
      </ReviewDialog>
    );
  }
  const pkg = shown.packages.find((it) => it.key === asked.key && it.known);
  const items = pkg?.items.filter((item) => !asked.ids || asked.ids.includes(item.id)) ?? [];
  // The only thing to say, in the place of the refusal: there is nothing here to look at again.
  const gone = pkg && asked.ids && isReplaced(pkg, asked.ids)
    ? "Este item mudou. Feche e revise de novo na lista, que já mostra o atual."
    : `Este item não está mais no ${inDefault ? "padrão" : "projeto"}.`;
  return (
    <ReviewDialog {...rest} error={items.length ? rest.error : gone} title={items.length === 1 ? `Revisar ${itemName(items[0])}` : pkg ? `Revisar ${pkg.name}` : "Revisar itens"}
      items={items.map((item) => ({ ...item, origin: pkg && packageOrigin(pkg) }))} locked={locked || !items.length}
      onConfirm={() => pkg && confirm(() => api.setPackageItems(scope, pkg, items.map((item) => item.id), true))}>
      {reach}
    </ReviewDialog>
  );
}
