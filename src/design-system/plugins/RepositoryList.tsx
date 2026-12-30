import { useId } from "react";
import { Anchor, BookOpen, FileText, Plug, SquareArrowOutUpRight } from "lucide-react";
import { coveredBy, distinctNames } from "../../lib/agentSetup";
import { api } from "../../lib/tauri";
import type { EditorLink } from "../../shell/EditorDialog";
import type { RepositoryItem } from "../../types";
import { ActionButton, Foreign, Lines, Refusal, rows, Switch } from "./controls";
import type { SetupChanges } from "./useAgentSetup";
import { ServerKeys, type KeyPlace } from "./ServerKeys";

interface Props {
  items: RepositoryItem[];
  locked: boolean;
  changes: SetupChanges;
  keys: KeyPlace;
  /** Why something that is included stays out, by id. */
  reasons: Map<string, string>;
  editorLink: EditorLink;
  onReview: (item: RepositoryItem) => void;
}

const icons = { skill: BookOpen, mcp: Plug, hook: Anchor, instructions: FileText };

/** What an agent opened outside Braid would find in the repository. Each one waits for the person. */
export function RepositoryList({ items, ...props }: Props) {
  const names = distinctNames(items);
  return (
    <div className={rows}>
      {items.map((item) => <RepositoryRow key={item.id} item={item} name={names.get(item.id)!}
        inside={coveredBy(item, items)?.name} {...props} />)}
    </div>
  );
}

function RepositoryRow({ item, name, inside, locked, changes, keys, reasons, editorLink, onReview }: Omit<Props, "items"> & {
  item: RepositoryItem;
  name: string;
  /** The included file that already brings all of it. */
  inside?: string;
}) {
  const heading = useId();
  const Icon = icons[item.kind];
  const included = item.state === "included";
  const reason = reasons.get(`repository/${item.id}`);
  // A skill is a folder, and an editor opens files.
  const file = item.kind === "skill" ? `${item.path}/SKILL.md` : item.path;
  return (
    <article aria-labelledby={heading} className="space-y-2 p-4">
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 id={heading} className="text-sm font-semibold text-ink"><Foreign>{name}</Foreign></h3>
          <p className="text-muted"><Foreign>{item.path}</Foreign></p>
        </div>
        {item.blocked ? <span className="shrink-0 text-muted">Não pode ser incluído</span> : (
          <Switch label={name} checked={included} locked={locked} busy={changes.pending === item.id}
            onChange={(on) => on ? onReview(item)
              : void changes.change(item.id, () => api.setRepositoryItem(item.id, item.hash, false))} />
        )}
      </div>
      <div className="space-y-2 pl-7">
        <Refusal at={item.id} failure={changes.failure} />
        {item.blocked && <p className="text-warning"><Foreign>{item.blocked}</Foreign></p>}
        {inside && <p>O conteúdo já está em <Foreign>{inside}</Foreign>, que foi incluído.</p>}
        {item.state === "review" && !inside && (
          <p className="text-warning">
            <span className="font-medium">Precisa de revisão.</span> O conteúdo mudou desde a sua escolha, e o agente não o recebe.
          </p>
        )}
        {included && reason && <p className="text-warning">Não vai para o agente: <Foreign>{reason}</Foreign></p>}
        {item.detail && <Lines text={item.detail} />}
        {included && item.server && (
          <ServerKeys key={JSON.stringify([keys.shown, item.hash])} item={item.server} {...{ locked, changes, keys }}
            pkg={{ key: "repository", digest: item.hash, inDefault: false, byHand: false }} />
        )}
        {!(item.blocked && item.kind === "skill") && (
          <ActionButton className="inline-flex items-center gap-1 text-accent hover:underline" label={`Abrir ${file} no editor`}
            icon={<SquareArrowOutUpRight className="size-3" aria-hidden="true" />} onClick={() => editorLink.open({ path: file })}>
            Abrir arquivo
          </ActionButton>
        )}
      </div>
    </article>
  );
}
