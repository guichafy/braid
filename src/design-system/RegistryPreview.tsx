import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Download, ExternalLink, Play, Square } from "lucide-react";
import { externalDemo, RegistryExample } from "./RegistryExample";
import { primary as primaryButton } from "./registryUi";
import { RegistryInstallReview } from "./RegistryInstallReview";
import type { PreviewBounds, PreviewOffer, RegistrySession, ShadcnAddOutcome } from "../types";
import type { LibraryCard, LocalGroup } from "../lib/componentLibrary";
import type { ExampleNode } from "../lib/componentExample";
import { api } from "../lib/tauri";
import type { LibraryView } from "./ComponentExplorer";
import { LibraryDetail } from "./LibraryDetail";
import { control, stage, Status } from "./LibraryGallery";

interface Props extends Pick<LibraryView, "location" | "onNavigate"> {
  scope: string;
  card: LibraryCard;
  back: ReactNode;
  agentBusy: boolean;
  stylesheet?: string | null;
  onInstalled: (result: ShadcnAddOutcome, summary: string, choice: string, current: boolean) => void;
}

// Ordering must survive remounts and delayed IPC dispatch, including stop arriving first.
let lastOperation = 0;
function operationId() {
  lastOperation = Math.max(lastOperation + 1, Math.floor((performance.timeOrigin + performance.now()) * 1000));
  return lastOperation + ":" + crypto.randomUUID();
}

const hidden: PreviewBounds = { x: 0, y: 0, width: 0, height: 0 };

function boundsOf(element: HTMLElement): PreviewBounds {
  if (document.hidden || document.querySelector("dialog[open], [aria-modal=true], [role=dialog]:not(dialog)")) return hidden;
  const { x, y, width, height } = element.getBoundingClientRect();
  // A sibling native view cannot be clipped by a DOM scroll container or an overlay.
  if (width < 2 || height < 2 || [x + 1, x + width - 1, x + width / 2].some(left =>
    [y + 1, y + height - 1, y + height / 2].some(top => document.elementFromPoint(left, top) !== element))) return hidden;
  return { x, y, width, height };
}

function Surface({ tree, send }: { tree: ExampleNode | null; send: (bounds: PreviewBounds, tree: ExampleNode | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const current = useRef({ tree, send });
  useLayoutEffect(() => { current.current = { tree, send }; });
  useLayoutEffect(() => {
    let previous = "";
    let last = 0;
    function position() {
      if (!ref.current) return;
      const { tree, send } = current.current;
      const bounds = tree ? boundsOf(ref.current) : hidden;
      const next = JSON.stringify([bounds, tree]);
      // A periodic status check also detects asynchronous render failures and native teardown.
      if (previous !== next || performance.now() - last > 1200) {
        last = performance.now();
        previous = next;
        send(bounds, tree);
      }
    }
    const observer = new MutationObserver(position);
    observer.observe(document.body, { attributes: true, subtree: true, childList: true, attributeFilter: ["open", "aria-modal", "class", "style"] });
    const resize = new ResizeObserver(position);
    resize.observe(ref.current!);
    document.addEventListener("scroll", position, true);
    document.addEventListener("visibilitychange", position);
    const timer = window.setInterval(position, 200);
    position();
    return () => {
      observer.disconnect();
      resize.disconnect();
      document.removeEventListener("scroll", position, true);
      document.removeEventListener("visibilitychange", position);
      clearInterval(timer);
      current.current.send(hidden, null);
    };
  }, []);
  // Keep the rectangular native view inside the card's rounded corners.
  return <div ref={ref} aria-label="Prévia externa" className="absolute inset-1" />;
}

function primary(choices: LocalGroup[], name: string) {
  const matches = choices.length > 1 ? choices.filter(c => c.root.name === name) : choices;
  return matches.length === 1 ? matches[0].key : "";
}

export function RegistryPreview({ scope, card, back, location, onNavigate, agentBusy, stylesheet, onInstalled }: Props) {
  const [review, setReview] = useState<string>();
  const [offer, setOffer] = useState<PreviewOffer>();
  const [selected, select] = useState("");
  const [session, setSession] = useState<RegistrySession>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const operation = useRef<string | null>(null);
  const sequence = useRef(0);
  const group = offer?.choices.find(choice => choice.key === selected);
  const demo = externalDemo(card.key);
  function stop() {
    const id = operation.current;
    operation.current = null;
    if (id) void api.stopRegistryPreview(scope, id).catch(() => {});
  }
  useLayoutEffect(() => {
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [scope]);
  function cancel() {
    stop();
    setSession(undefined);
    setOffer(undefined);
    setBusy("");
    select("");
    if (location.partKey) onNavigate({ ...location, partKey: null });
  }
  function fail(id: string, reason: unknown) {
    if (operation.current !== id) return;
    cancel();
    const message = String(reason).replace(/^(Error: )?(Invalid input: )?/, "");
    setError(/^(A prévia|O item|O projeto|Este item|Não foi possível|Nenhum export|Prévia externa)/.test(message)
      ? message : "Não foi possível abrir a prévia interativa. Tente novamente.");
  }
  async function prepare() {
    const id = operationId();
    operation.current = id;
    setError("");
    setBusy("Consultando o registry…");
    try {
      const next = await api.prepareRegistryPreview(scope, id, card.key);
      if (operation.current !== id) return;
      if (next.id !== id) throw new Error();
      setOffer(next);
      select(primary(next.choices, card.name));
      setBusy("");
    } catch (error) { fail(id, error); }
  }
  async function start() {
    if (!offer || !group) return;
    const { id, revision } = offer;
    setBusy("Preparando ambiente temporário…");
    try {
      const next = await api.startRegistryPreview(scope, id, revision, group.key);
      if (operation.current !== id) return;
      if (next.revision !== revision) throw new Error();
      setSession(next);
      setBusy("");
    } catch (error) { fail(id, error); }
  }
  function send(bounds: PreviewBounds, tree: ExampleNode | null, generation: number) {
    if (!session || !offer || operation.current !== offer.id) return;
    const current = ++sequence.current;
    void api.updateRegistryPreview(scope, offer.id, session.sessionId, current, bounds, tree, generation)
      .catch(error => { if (sequence.current === current) fail(offer.id, error); });
  }
  async function openReview() {
    const id = operation.current;
    operation.current = null;
    setSession(undefined);
    setOffer(undefined);
    setError("");
    setBusy("Encerrando prévia…");
    if (id) {
      try { await api.stopRegistryPreview(scope, id); }
      catch {
        operation.current = id;
        setError("Não foi possível encerrar a prévia. Tente novamente.");
        setBusy("");
        return;
      }
    }
    setBusy("");
    setReview(selected);
  }
  if (review !== undefined) return <RegistryInstallReview items={[card.key]} busy={agentBusy} stylesheet={stylesheet}
    onCancel={() => setReview(undefined)} onInstalled={(result, summary, current) => {
      if (current) setReview(undefined);
      onInstalled(result, summary, review, current);
    }} />;
  const install = <button className={primaryButton} disabled={agentBusy || !!busy} onClick={openReview}>
    <Download size={14} />Instalar
  </button>;
  const appearance = offer && <span className="text-muted">
    {offer.base === "base" ? "Base UI" : "Radix UI"} · {offer.themeMode === "project" ? "Tema do projeto" : "Tema padrão da origem"}
  </span>;
  if (session && group) return <LibraryDetail card={card} group={{ ...group, base: offer?.base }} back={back} location={location}
    onNavigate={onNavigate} controls={<>
      <code>{card.key}</code>{appearance}{install}
      <button className={control} onClick={cancel}><Square size={12} />Encerrar prévia</button>
    </>} preview={(_, example, _name, generation = 0) => <>
      <Surface tree={"tree" in example ? example.tree : null} send={(bounds, tree) => send(bounds, tree, generation)} />
      {"issue" in example && <span>{example.issue}</span>}
    </>} />;
  return <article aria-label={card.key} className="braid-scroll flex-1 overflow-y-auto p-4 @4xl:px-6">
    <div className="mx-auto max-w-6xl space-y-4">
      {back}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate font-mono text-xl font-semibold text-ink">{card.name}</h1>
            <Status status={card.status} />
          </div>
          <code className="mt-1 block break-all text-accent">{card.key}</code>
        </div>
        {install}
      </header>
      <div className="overflow-hidden rounded-xl border border-line bg-panel">
        <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 text-muted">
          <span>Exemplo do catálogo · {card.source}</span>
          {busy ? <span role="status">{busy}</span> : demo ?
            <button className="inline-flex items-center gap-1.5 py-1 text-accent hover:underline"
              onClick={() => {
                setError("");
                void api.openExternalPage(demo).catch(() => setError("Não foi possível abrir o exemplo no navegador."));
              }}>
              Testar no site do CupertinoUI<ExternalLink size={13} />
            </button> : !offer &&
            <button className={control} onClick={prepare} disabled={!scope}><Play size={14} />Testar componente</button>}
          {(busy || offer) && operation.current && <button className={control} onClick={cancel}>Cancelar</button>}
        </div>
        {!offer && <div className={stage + " h-[clamp(280px,48vh,560px)]"}>
          <RegistryExample id={card.key} detail />
        </div>}
        {offer && <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2"><strong>{card.key}</strong>{appearance}</div>
          <p className="break-words">Dependências · {offer.dependencies.join(", ")}</p>
          <p>Ao autorizar, o Braid baixa as dependências e executa código de terceiros em um ambiente isolado.
            A autorização vale só para esta prévia e não instala o item no projeto.</p>
          <code className="block text-muted">Revisão {offer.revision.slice(0, 12)}</code>
          {offer.choices.length > 1 && <label className="flex flex-wrap items-center gap-2">Componente
            <select className={control + " max-w-full"} value={selected} disabled={!!busy} onChange={event => select(event.target.value)}>
              <option value="">Escolha um export</option>
              {offer.choices.map(choice => <option key={choice.key} value={choice.key}>
                {choice.root.name} · {choice.root.importPath}
              </option>)}
            </select>
          </label>}
          <button className={control} disabled={!group || !!busy} onClick={start}><Play size={14} />Autorizar prévia</button>
        </div>}
      </div>
      {card.item?.description && <p className="max-w-prose break-words">{card.item.description}</p>}
      {card.conflict && <p className="text-warning">Arquivo existente</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>
  </article>;
}
