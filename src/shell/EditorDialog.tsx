import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronRight, Copy, SquareArrowOutUpRight, X } from "lucide-react";
import {
  absolutePath,
  CODE_EDITORS,
  editorName,
  openFailure,
  rememberEditor,
  savedEditor,
  type CodeEditor,
  type EditorTarget,
} from "../lib/codeEditor";
import { api } from "../lib/tauri";

export interface EditorLink {
  editor: CodeEditor | null;
  open: (target: EditorTarget) => void;
}

interface Failure {
  text: string;
  /** What "Copiar caminho" copies, when the file exists and only the editor did not answer. */
  path: string | null;
}

/** The code editor of the person: which one, and opening a file of the open project in it. */
export function useCodeEditor(repoPath: string | null) {
  const [editor, setEditor] = useState(savedEditor);
  const [asking, setAsking] = useState<EditorTarget | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const attempt = useRef(0);

  // Neither a question nor a failure belongs to the next project.
  useEffect(() => () => {
    attempt.current++;
    setAsking(null);
    setFailure(null);
  }, [repoPath]);

  function choose(next: CodeEditor) {
    rememberEditor(next);
    setEditor(next);
  }

  async function openWith(chosen: CodeEditor, target: EditorTarget) {
    const current = ++attempt.current;
    setFailure(null);
    try {
      await api.openInEditor(chosen, target);
    } catch (error) {
      if (current !== attempt.current) return;
      const { text, copyPath } = openFailure(error, chosen);
      setFailure({ text, path: copyPath && repoPath ? absolutePath(repoPath, target.path) : null });
    }
  }

  const link: EditorLink = {
    editor,
    open: (target) => (editor ? void openWith(editor, target) : setAsking(target)),
  };

  return {
    link,
    choose,
    dialog: asking && (
      <EditorDialog
        onCancel={() => setAsking(null)}
        onChoose={(chosen) => {
          setAsking(null);
          choose(chosen);
          void openWith(chosen, asking);
        }}
      />
    ),
    failure: failure && <FailureNotice {...failure} onClose={() => setFailure(null)} />,
  };
}

export function EditorButton({ link, target }: { link: EditorLink; target: EditorTarget }) {
  return (
    <button
      type="button"
      aria-label="Abrir no editor"
      title={link.editor ? `Abrir no ${editorName(link.editor)}` : "Abrir no editor"}
      onClick={() => link.open(target)}
    >
      <SquareArrowOutUpRight aria-hidden="true" />
    </button>
  );
}

function EditorDialog({ onChoose, onCancel }: { onChoose: (editor: CodeEditor) => void; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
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
      style={{ maxWidth: "min(400px, calc(100vw - 32px))" }}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      // Escape must not also leave the element selector of the page.
      onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
    >
      <div className="space-y-4 p-6 text-[13px] leading-relaxed text-body">
        <h2 id={title} className="text-base font-semibold text-ink">Em qual editor abrir?</h2>
        <ul className="overflow-hidden rounded-xl border border-line">
          {CODE_EDITORS.map(({ id, name }) => (
            <li key={id} className="border-b border-line last:border-b-0">
              <button type="button" onClick={() => onChoose(id)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left font-medium text-ink -outline-offset-2 hover:bg-hover">
                {name}
                <ChevronRight size={15} className="text-muted" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted">
          Escolha um editor instalado. A escolha vale para todos os projetos neste computador e pode mudar em <strong className="font-medium">Configurações</strong>.
        </p>
      </div>
      <div className="flex shrink-0 justify-end border-t border-line px-6 py-4 text-[13px] font-medium">
        <button type="button" className="rounded-lg px-4 py-2 hover:bg-hover" onClick={onCancel}>Cancelar</button>
      </div>
    </dialog>
  );
}

function FailureNotice({ text, path, onClose }: Failure & { onClose: () => void }) {
  const [copy, setCopy] = useState<"" | "copied" | "failed">("");
  const action = "flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 hover:bg-hover";
  return (
    <div className="pointer-events-auto mt-2 flex items-center gap-1 rounded-xl border border-danger/50 bg-panel py-1.5 pr-1.5 pl-4 text-xs font-medium text-ink shadow-popover">
      <span className="mr-2">{copy === "failed" ? "Não foi possível copiar o caminho." : text}</span>
      {path && (
        <button type="button" className={`${action} text-accent`} onClick={async () => {
          try {
            await navigator.clipboard.writeText(path);
            setCopy("copied");
          } catch {
            setCopy("failed");
          }
        }}>
          {copy === "copied" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copy === "copied" ? "Caminho copiado" : "Copiar caminho"}
        </button>
      )}
      <button type="button" className={`${action} text-muted`} aria-label="Fechar aviso" title="Fechar aviso" onClick={onClose}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
