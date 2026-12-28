import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { KeyRound, LoaderCircle } from "lucide-react";
import { api } from "../lib/tauri";
import { plainError } from "./runProject";

// The app has one account of Codex and one sign-in at a time, but a card in each area that needs it.
let state = { waiting: false, accounts: 0 };
let cancelled = false;
const listeners = new Set<() => void>();

function change(patch: Partial<typeof state>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function cancel() {
  cancelled = true;
  void api.acpCancelSignIn().catch(() => {});
}

async function run() {
  cancelled = false;
  // A page that reloaded during a wait left it in the backend, without a card.
  await api.acpCancelSignIn();
  if (cancelled) throw new Error("cancelled");
  await api.acpSignIn();
}

/** Whether the browser waits for the person. */
export const useCodexSignInWait = () => useSyncExternalStore(subscribe, () => state.waiting);

const button = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium";

export function CodexSignIn({ onSignedIn, onDismiss, className = "" }: {
  /** Goes on with what Codex refused. Only called by the card where the person signed in. */
  onSignedIn: () => void;
  /** The person signed in from another area. */
  onDismiss: () => void;
  className?: string;
}) {
  const { waiting, accounts } = useSyncExternalStore(subscribe, () => state);
  const [error, setError] = useState("");
  const started = useRef(false);
  const mounted = useRef(false);
  const enter = useRef<HTMLButtonElement>(null);
  const giveUp = useRef<HTMLButtonElement>(null);
  const known = useRef(accounts);
  // The sign-in can take minutes, so it ends with the callbacks of that moment.
  const callbacks = useRef({ onSignedIn, onDismiss });
  callbacks.current = { onSignedIn, onDismiss };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // The card leaves when the person changes the agent or the project.
      if (started.current) cancel();
    };
  }, []);

  useEffect(() => {
    if (accounts === known.current) return;
    known.current = accounts;
    callbacks.current.onDismiss();
  }, [accounts]);

  async function signIn() {
    if (state.waiting) return;
    started.current = true;
    setError("");
    change({ waiting: true });
    try {
      await run();
    } catch (err) {
      started.current = false;
      // Cancelar leaves the page, and the focus must not leave with it.
      if (giveUp.current && giveUp.current === document.activeElement) enter.current?.focus();
      change({ waiting: false });
      if (!cancelled) setError(plainError(err));
      return;
    }
    started.current = false;
    known.current = state.accounts + 1;
    change({ waiting: false, accounts: known.current });
    if (mounted.current) callbacks.current.onSignedIn();
  }

  return (
    <section aria-label="Entrar no Codex" data-plain className={"space-y-2 text-left text-xs text-body " + className}>
      <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink">
        <KeyRound size={15} aria-hidden="true" />Entrar no Codex
      </h3>
      <p>O Braid usa uma configuração do Codex separada da sua. Entre na conta uma vez. O Codex do terminal não muda.</p>
      {error && <p role="alert" className="break-words text-danger">{error}</p>}
      {/* Entrar keeps its place, so that a double click does not reach Cancelar. */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Not `disabled`, which would drop the focus. */}
        <button ref={enter} type="button" aria-disabled={waiting} onClick={() => void signIn()}
          className={button + " bg-action text-white " + (waiting ? "opacity-60" : "hover:bg-action-hover")}>
          {waiting && <LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" />}Entrar
        </button>
        {waiting && (
          <button ref={giveUp} type="button" onClick={() => {
            enter.current?.focus();
            cancel();
          }} className={button + " border border-line bg-panel text-body hover:bg-hover"}>Cancelar</button>
        )}
      </div>
      <p role="status" className="text-muted">{waiting && "Conclua o login no navegador."}</p>
    </section>
  );
}
