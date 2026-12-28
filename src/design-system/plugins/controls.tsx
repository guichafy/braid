import { useId, useState, type ReactNode, type Ref } from "react";
import { ExternalLink } from "lucide-react";
import { plainError } from "../../agent/runProject";
import { api } from "../../lib/tauri";
import { button } from "../registryUi";
import type { SetupChanges } from "./useAgentSetup";

/** What a repository or a package says. It keeps its own direction, and its end is always visible. */
export function Foreign({ children, className = "" }: { children: string; className?: string }) {
  return <bdi className={`wrap-anywhere ${className}`}>{children}</bdi>;
}

/** The lines of a detail. Each one is apart, and what wraps is set in, so that a long text does not pass for the next line. */
export function Lines({ text, className = "" }: { text: string; className?: string }) {
  return (
    <ul className={`space-y-1 ${className}`}>
      {text.split("\n").map((line, index) => <li key={index} className="pl-4 -indent-4"><Foreign>{line}</Foreign></li>)}
    </ul>
  );
}

/** What the author says about it. With the label and set in, it does not pass for a sentence of the app. */
export const Described = ({ text }: { text: string }) => <p className="pl-4 -indent-4">Descrição: <Foreign>{text}</Foreign></p>;

/** The one of a hook already comes with the labels of the app, one in each line. */
export const Summary = ({ kind, text }: { kind: string; text: string }) =>
  kind === "hook" ? <Lines text={text} /> : <Described text={text} />;

interface ActionProps {
  children?: ReactNode;
  onClick: () => void;
  /** Keeps the focus, unlike `disabled`, which would lose it while the answer does not come. */
  locked?: boolean;
  className?: string;
  label?: string;
  describedBy?: string;
  icon?: ReactNode;
}

export function ActionButton({ children, onClick, locked = false, className = button, label, describedBy, icon }: ActionProps) {
  return (
    <button type="button" aria-label={label} aria-describedby={describedBy} aria-disabled={locked || undefined}
      className={`${className} aria-disabled:cursor-default aria-disabled:opacity-50`}
      onClick={() => { if (!locked) onClick(); }}>
      {icon}{children}
    </button>
  );
}

interface SwitchProps {
  label: string;
  checked: boolean;
  locked: boolean;
  busy: boolean;
  onChange: (on: boolean) => void;
  describedBy?: string;
}

/** Shows what was saved, and never what was only asked for. */
export function Switch({ label, checked, locked, busy, onChange, describedBy }: SwitchProps) {
  return (
    <button type="button" role="switch" aria-label={label} aria-checked={checked} aria-busy={busy || undefined}
      aria-disabled={locked || undefined} aria-describedby={describedBy}
      onClick={() => { if (!locked) onChange(!checked); }}
      className="relative h-5 w-9 shrink-0 rounded-full border border-edge bg-hover transition-colors aria-checked:border-action aria-checked:bg-action aria-disabled:cursor-default aria-disabled:opacity-50">
      <span aria-hidden="true"
        className={`absolute left-0.5 top-0.5 size-3.5 rounded-full bg-white shadow-control transition-transform ${checked ? "translate-x-4" : ""}`} />
    </button>
  );
}

/** Why the last change was refused, only in the place where the person asked for it. */
export function Refusal({ at, failure }: { at: string; failure: SetupChanges["failure"] }) {
  if (failure?.at !== at) return null;
  return <p role="alert" className="text-danger wrap-anywhere">{failure.message}</p>;
}

export function PageLink({ label, name, url }: { label: string; name: string; url: string }) {
  const [error, setError] = useState("");
  return (
    <>
      <button type="button" aria-label={`${label} de ${name}`} className="inline-flex items-center gap-1 text-accent hover:underline"
        onClick={() => {
          setError("");
          api.openExternalPage(url).catch((err) => setError(plainError(err)));
        }}>
        {label}<ExternalLink className="size-3" aria-hidden="true" />
      </button>
      {error && <span role="alert" className="text-danger wrap-anywhere">{error}</span>}
    </>
  );
}

/** A region with a heading, a note about what it has, and its rows. With `ref`, it can receive the focus. */
export function Group({ title, note, children, ref }: { title: string; note?: ReactNode; children: ReactNode; ref?: Ref<HTMLElement> }) {
  const heading = useId();
  return (
    <section ref={ref} tabIndex={ref ? -1 : undefined} aria-labelledby={heading} className="space-y-2 outline-none">
      <div>
        <h2 id={heading} className="text-sm font-semibold text-ink">{title}</h2>
        {note && <p className="text-muted">{note}</p>}
      </div>
      {children}
    </section>
  );
}

export const rows = "divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel";
