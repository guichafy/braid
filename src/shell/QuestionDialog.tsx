import { useEffect, useId, useRef, type ReactNode } from "react";

interface Props {
  title: string;
  children: ReactNode;
  /** The last one is the main action. **Cancelar** comes before them. */
  actions: { label: string; choose: () => void }[];
  onCancel: () => void;
}

/** A question over the page. Escape is the same as **Cancelar**. */
export function QuestionDialog({ title, children, actions, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.showModal();
    // Leaving the page while open, the dialog does not return the focus on its own.
    return () => { if (before instanceof HTMLElement) before.focus(); };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="figmify-dialog"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="space-y-4 p-6 text-[13px] leading-relaxed text-body">
        <h2 id={heading} className="text-base font-semibold text-ink wrap-anywhere">{title}</h2>
        <p className="wrap-anywhere">{children}</p>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-6 py-4 text-[13px] font-medium">
        <button type="button" className="rounded-lg px-4 py-2 hover:bg-hover" onClick={onCancel}>Cancelar</button>
        {actions.map(({ label, choose }, index) => (
          <button key={label} type="button" onClick={choose}
            className={`rounded-lg px-4 py-2 ${index === actions.length - 1 ? "bg-action text-white hover:bg-action-hover" : "hover:bg-hover"}`}>
            {label}
          </button>
        ))}
      </div>
    </dialog>
  );
}
