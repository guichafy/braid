import { useEffect, useId, useRef, type ReactNode } from "react";
import { ActionButton } from "./controls";

interface Props {
  title: string;
  children: ReactNode;
  /** Without it there is only the way out. */
  confirm?: string;
  dismiss?: string;
  /** Closing waits for the answer, which is shown here. */
  pending: boolean;
  /** There is still nothing to confirm. */
  locked?: boolean;
  error?: string;
  onConfirm: () => void;
  onClose: () => void;
}

/** Confirms a change and stays open while it can be refused. Escape is the same as **Cancelar**. */
export function ActionDialog({ title, children, confirm, dismiss = "Cancelar", pending, locked = false, error, onConfirm, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.showModal();
    // Leaving the page while open, the dialog does not return the focus on its own.
    return () => { if (before instanceof HTMLElement) before.focus(); };
  }, []);
  return (
    <dialog ref={dialog} className="braid-dialog" aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}>
      <div className="shrink-0 border-b border-line px-6 py-4">
        <h2 id={heading} className="text-base font-semibold text-ink wrap-anywhere">{title}</h2>
      </div>
      {/* The text can be long, and what confirms it stays visible. */}
      <div tabIndex={0} role="group" aria-labelledby={heading}
        className="braid-scroll min-h-0 flex-auto space-y-3 overflow-y-auto px-6 py-4 text-[13px] leading-relaxed text-body">
        {children}
      </div>
      <div className="shrink-0 space-y-3 border-t border-line px-6 py-4 text-[13px]">
        {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 font-medium">
          <ActionButton className="rounded-lg px-4 py-2 hover:bg-hover" locked={pending} onClick={onClose}>{dismiss}</ActionButton>
          {confirm && (
            <ActionButton className="rounded-lg bg-action px-4 py-2 text-white hover:bg-action-hover"
              locked={pending || locked} onClick={onConfirm}>
              {pending ? "Aguarde…" : confirm}
            </ActionButton>
          )}
        </div>
      </div>
    </dialog>
  );
}
