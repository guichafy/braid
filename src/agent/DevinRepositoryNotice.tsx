import { useEffect, useRef, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { api } from "../lib/tauri";
import type { DevinFinding, DevinRepository } from "../types";
import { plainError } from "./runProject";

const NOTES = {
  link: "atalho",
  large: "grande demais para conferir",
  unread: "não foi possível ler",
  unknown: "formato não reconhecido",
  other: "outros arquivos",
};

const count = (total: number, one: string, many: string) => total && `${total} ${total === 1 ? one : many}`;

function describe(found: DevinFinding): string {
  const parts = [
    count(found.servers, "MCP", "MCPs"),
    count(found.hooks, "hook", "hooks"),
    count(found.plugins, "plugin", "plugins"),
    found.allowsCommands && "libera comandos",
    found.note && NOTES[found.note],
  ].filter(Boolean);
  const text = parts.join(", ") || "nenhum MCP, hook ou plugin reconhecido";
  return found.above ? `${text} (acima da pasta aberta)` : text;
}

const button = "inline-flex h-8 items-center justify-center rounded-md px-3 text-xs font-medium";

/** What the repository has when it is shown. An approval is only for this list. */
export function DevinRepositoryNotice({ onAccepted, onDismiss, className = "" }: {
  /** With the hash only when the approval is for one connection. Otherwise the app kept it, or nothing is left. */
  onAccepted: (hash?: string) => void;
  onDismiss: () => void;
  className?: string;
}) {
  const [repository, setRepository] = useState<DevinRepository | null>();
  const [error, setError] = useState("");
  const [accepting, setAccepting] = useState(false);
  const loading = repository === undefined && !error;
  const mounted = useRef(false);
  const card = useRef<HTMLElement>(null);

  async function load() {
    try {
      const found = await api.getDevinRepository();
      if (mounted.current) setRepository(found);
    } catch (err) {
      if (!mounted.current) return;
      setRepository(undefined);
      setError(plainError(err));
    }
  }

  function retry() {
    setError("");
    // The button leaves with the error, and would take the focus with it.
    card.current?.focus();
    void load();
  }

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, []);

  async function accept() {
    if (accepting || repository === undefined) return;
    setAccepting(true);
    setError("");
    try {
      if (repository) await api.approveDevinRepository(repository.hash);
      // The card leaves when the person changes the agent or the project, and the approval stays behind.
      if (mounted.current) onAccepted(repository?.remembered ? undefined : repository?.hash);
    } catch (err) {
      if (!mounted.current) return;
      setError(plainError(err));
      await load();
    }
    if (mounted.current) setAccepting(false);
  }

  const waits = accepting || repository === undefined;
  return (
    <section ref={card} tabIndex={-1} aria-label="Este repositório configura o Devin" data-plain className={"flex flex-col gap-2 overflow-auto text-left text-xs text-body *:shrink-0 " + className}>
      <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink">
        <ShieldAlert size={15} aria-hidden="true" />Este repositório configura o Devin
      </h3>
      {loading && <p role="status">Conferindo o repositório…</p>}
      {repository === null && <p>A configuração não está mais no repositório.</p>}
      {repository && (
        <>
          <p>O Devin executa estes itens ao conectar, sem perguntar:</p>
          {/* It takes the focus so that the keyboard can scroll it, and gives its height when the panel is short. */}
          <ul tabIndex={0} aria-label="Itens que o Devin executa" className="braid-scroll scroll-more max-h-40 min-h-4 shrink! space-y-1 overflow-auto">
            {repository.findings.map((found, index) => (
              <li key={index} className="flex flex-wrap gap-x-3">
                <code className="min-w-0 break-all text-ink">{found.path}</code>{" "}
                <span className="text-muted">{describe(found)}</span>
              </li>
            ))}
          </ul>
          {repository.findings.some((found) => found.plugins > 0) && (
            <p>O Devin baixa e executa plugins deste repositório. O conteúdo deles pode mudar sem nova pergunta.</p>
          )}
          {!repository.remembered && (
            <p>O Braid não consegue conferir tudo, e por isso a pergunta volta a cada conexão.</p>
          )}
        </>
      )}
      {error && <p role="alert" className="break-words text-danger">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {/* Not `disabled`, which would drop the focus. */}
        <button type="button" aria-disabled={waits} onClick={() => void accept()}
          className={button + " bg-action text-white " + (waits ? "opacity-60" : "hover:bg-action-hover")}>
          Conectar mesmo assim
        </button>
        {repository === undefined && error && (
          <button type="button" onClick={retry}
            className={button + " border border-line bg-panel text-body hover:bg-hover"}>
            Tentar de novo
          </button>
        )}
        <button type="button" onClick={onDismiss} className={button + " border border-line bg-panel text-body hover:bg-hover"}>
          Agora não
        </button>
      </div>
    </section>
  );
}
