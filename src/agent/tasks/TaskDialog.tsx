import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { plainError } from "../runProject";

export const box = "braid-scroll mt-1 max-h-32 overflow-y-auto rounded-lg border border-line px-3 py-1.5 font-mono text-[11px] break-all";

export function Names({ label, names }: { label: string; names: string[] }) {
  return <ul className={box} aria-label={label} tabIndex={0}>{names.map((name, index) => <li key={index}>{name}</li>)}</ul>;
}

/** Why something was not done. It may name many files, so it scrolls in its own box. */
export function Problem({ text, className }: { text: string; className: string }) {
  return <p role="alert" tabIndex={0} className={`braid-scroll max-h-40 overflow-y-auto text-xs wrap-anywhere text-danger ${className}`}>{text}</p>;
}

/** One action at a time, and why the last one failed. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch (err) {
      setProblem(plainError(err));
    }
    setBusy(false);
  }
  return { busy, problem, setProblem, run };
}

/** Time in which nobody has read what an action left on screen, and a second click may still come. */
const UNREAD_MS = 600;

/** What a person confirms about a task, in steps. The title names the step, and the dialog with it. */
export function TaskDialog({ title, about, busy, problem, note, close, action, answers = false, onSubmit, onClose, children }: {
  title: string;
  /** Title of the task. */
  about: string;
  busy: boolean;
  problem: string;
  /** What the person needs to know at the button. */
  note?: string;
  close: string;
  /** `null` when there is nothing to confirm. */
  action: { label: string; running: string; off?: boolean; danger?: boolean } | null;
  /** What opens it is the answer to an action, and not the action itself. */
  answers?: boolean;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const ran = useRef(answers);
  const [unread, setUnread] = useState(false);

  useLayoutEffect(() => {
    if (busy) ran.current = true;
    if (busy || !ran.current) return;
    setUnread(true);
    const timer = setTimeout(() => setUnread(false), UNREAD_MS);
    return () => clearTimeout(timer);
  }, [busy]);
  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.showModal();
    // Leaving the page while open, the dialog does not return the focus on its own.
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus(); };
  }, []);
  // The heading of each step is another element, so that it is read when it takes the focus.
  useEffect(() => heading.current?.focus(), [title]);
  // What had the focus may go away with an answer.
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, [busy]);

  return (
    <dialog
      ref={dialog}
      className="braid-dialog"
      aria-labelledby={id}
      // Kept from closing while something runs: a second Escape would not ask `cancel`.
      onKeyDown={(event) => {
        // Held down, it would confirm the next step too.
        if (event.key === "Enter" && event.repeat) event.preventDefault();
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (!busy) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      // Closed anyway, it comes back while something runs, and otherwise goes away for good.
      onClose={() => { if (busy) dialog.current?.showModal(); else onClose(); }}
    >
      <form className="flex min-h-0 flex-col" onSubmit={(event) => {
        event.preventDefault();
        if (action && !action.off && !unread) onSubmit();
      }} noValidate>
        <header className="shrink-0 border-b border-line px-6 py-4">
          <h2 key={title} ref={heading} id={id} tabIndex={-1} className="text-base font-semibold text-ink outline-hidden">{title}</h2>
          <p className="truncate text-xs text-muted" title={about}>{about}</p>
        </header>
        <div className="braid-scroll min-h-0 flex-auto space-y-4 overflow-y-auto px-6 py-4 text-[13px] leading-relaxed text-body wrap-anywhere">
          {children}
        </div>
        <footer className="shrink-0 border-t border-line px-6 py-4 text-[13px] font-medium">
          {problem && <Problem text={problem} className="mb-2" />}
          {note && <p id={`${id}-note`} className="mb-2 text-xs text-muted">{note}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="rounded-lg px-4 py-2 hover:bg-hover disabled:opacity-50" disabled={busy} onClick={onClose}>
              {close}
            </button>
            {/* Not off while it runs, which would drop the focus. */}
            {action && (
              <button type="submit" disabled={action.off} aria-disabled={busy || unread}
                onClick={(event) => { if (event.detail > 1) event.preventDefault(); }} aria-describedby={note ? `${id}-note` : undefined}
                className={`rounded-lg px-4 py-2 disabled:opacity-50 aria-disabled:opacity-50 ${action.danger
                  ? "border border-danger/40 bg-danger/10 text-danger hover:bg-danger/20" : "bg-action text-white hover:bg-action-hover"}`}>
                {busy ? action.running : action.label}
              </button>
            )}
          </div>
        </footer>
      </form>
    </dialog>
  );
}
