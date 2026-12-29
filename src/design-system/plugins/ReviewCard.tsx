import type { ReactNode } from "react";
import { itemName } from "../../lib/agentSetup";
import { Foreign, Lines, Summary } from "./controls";

export interface ReviewItem {
  id: string;
  kind: string;
  name: string;
  /** Where it comes from, when it is not in the title. */
  origin?: string;
  summary?: string;
  /** What runs or is read, as the backend tells. It can have several lines. */
  detail?: string | null;
  /** An MCP that runs in another computer. */
  remote?: boolean;
  warnings?: string[];
  links?: ReactNode;
}

interface Props {
  item: ReviewItem;
  /** To tell it apart from another one with the same name. */
  label?: string;
  badge?: ReactNode;
  /** With it, the hooks are together in a panel that already stands out. */
  control?: ReactNode;
  /** What the app says about it, after what runs. */
  children?: ReactNode;
}

/** What one item is and what it runs, before the person approves it. */
export function ReviewCard({ item, label = itemName(item), badge, control, children }: Props) {
  const title = <p className="min-w-0 flex-1 font-semibold text-ink"><Foreign>{label}</Foreign>{badge}</p>;
  return (
    <li className={`space-y-1.5 rounded-lg border bg-workspace p-3 ${item.kind === "hook" && !control ? "border-warning" : "border-line"}`}>
      {control ? <div className="flex items-start gap-3">{title}{control}</div> : title}
      {item.origin && <p className="text-xs text-muted"><Foreign>{item.origin}</Foreign></p>}
      {item.summary && <Summary kind={item.kind} text={item.summary} />}
      {item.detail && (
        <Lines text={item.detail} className="rounded-md border border-line bg-panel px-2.5 py-2 font-mono text-xs text-ink" />
      )}
      {children}
      {!!item.warnings?.length && (
        <ul className="list-disc space-y-1 pl-4 text-warning">
          {item.warnings.map((warning, index) => <li key={index}><Foreign>{warning}</Foreign></li>)}
        </ul>
      )}
      {item.links && <div className="flex flex-wrap gap-3 text-xs">{item.links}</div>}
    </li>
  );
}
