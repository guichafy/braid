import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { buildWorkbenchAppUrl, isLivePreviewRunning } from "../lib/componentWorkbench";
import type { ExampleNode } from "../lib/componentExample";
import type { ResolvedContext } from "../lib/previewContext";
import type { WorkbenchPreviewSnapshot } from "../types";

interface Props {
  session: WorkbenchPreviewSnapshot;
  tree: ExampleNode;
  context: ResolvedContext;
  revision: string;
  mode: "tile" | "detail";
}

// Limit concurrent loads, not the number of already mounted documents.
function mountQueue() {
  const running = new Set<() => void>();
  const waiting = new Set<() => void>();
  function pump() {
    for (const start of waiting) {
      if (running.size >= 3) break;
      waiting.delete(start);
      running.add(start);
      start();
    }
  }
  return (start: () => void) => {
    waiting.add(start);
    pump();
    return () => {
      waiting.delete(start);
      running.delete(start);
      pump();
    };
  };
}

const Host = createContext<{
  frame: Window | null;
  token: string | null;
  generation: number;
  enqueue: ReturnType<typeof mountQueue>;
  failed: boolean;
} | null>(null);

export function LibraryHost({ session, children }: { session: WorkbenchPreviewSnapshot | null; children: ReactNode }) {
  const current = isLivePreviewRunning(session) ? session : null;
  const token = current?.token ?? null;
  const url = current && buildWorkbenchAppUrl(current.baseUrl, current.token);
  const enqueue = useMemo(mountQueue, [url]);
  const ref = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [generation, refresh] = useState(0);
  useEffect(() => {
    if (!url || loaded === url) return;
    const timer = window.setTimeout(() => setFailed(url), 15000);
    return () => window.clearTimeout(timer);
  }, [url, loaded]);
  useEffect(() => {
    if (!url) return;
    const origin = new URL(url).origin;
    function receive(event: MessageEvent) {
      if (event.source === ref.current?.contentWindow && event.origin === origin &&
          event.data?.type === "figmify:library-refresh" && event.data.token === token) refresh(n => n + 1);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [url, token]);
  const frame = url && loaded === url ? ref.current?.contentWindow ?? null : null;
  return <Host.Provider value={{ frame, token, generation, enqueue, failed: !!url && !frame && failed === url }}>
    {url && <iframe key={url} ref={ref} title="Contexto da biblioteca" hidden inert tabIndex={-1} src={url} onLoad={event => {
      event.currentTarget.contentWindow?.postMessage({ type: "figmify:library-watch", token }, new URL(url).origin);
      setLoaded(url);
      refresh(n => n + 1);
    }} />}
    {children}
  </Host.Provider>;
}

export function LibraryPreview(props: Props) {
  const host = useContext(Host);
  const { session, tree, revision, context, mode } = props;
  if (!host || !isLivePreviewRunning(session) || host.token !== session.token || host.failed) {
    return <span>O contexto do projeto não carregou.</span>;
  }
  if (!host.frame) return <span>Carregando projeto…</span>;
  return <Mount key={JSON.stringify([host.generation, revision, tree, context, mode])}
    {...props} base={session.baseUrl} token={session.token} frame={host.frame} enqueue={host.enqueue} />;
}

function Mount({ tree, revision, context, mode, base, token, frame, enqueue }: Props & {
  base: string; token: string; frame: Window; enqueue: ReturnType<typeof mountQueue>;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState("queued");
  const origin = new URL(base).origin;
  useEffect(() => {
    let timer: number;
    const done = enqueue(() => {
      setStatus("loading");
      timer = window.setTimeout(() => {
        done();
        setStatus("timeout");
      }, 15000);
    });
    function receive(event: MessageEvent) {
      const data = event.data;
      if (event.source !== ref.current?.contentWindow || event.origin !== origin ||
          data?.type !== "figmify:library-result" || data.token !== token ||
          data.revision !== revision || data.exportKey !== tree.exportKey) return;
      window.clearTimeout(timer);
      done();
      setStatus(data.issue || "ready");
    }
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      window.clearTimeout(timer);
      done();
    };
  }, [enqueue, origin, token, revision, tree.exportKey]);
  const tile = mode === "tile";
  const ready = status === "ready";
  if (status === "queued") return <span>Aguardando prévia…</span>;
  if (!ready && status !== "loading") return <span>{
    status === "export" ? "O export não está disponível no módulo." :
    status === "provider" ? "Confira os providers configurados em Vínculos." :
    status === "load" ? "Confira o módulo e suas dependências." :
    "Não foi possível montar o componente. Confira as propriedades e os providers."
  }</span>;
  return <>
    {!ready && <span className="absolute">Carregando prévia…</span>}
    <iframe ref={ref} title={tile ? "Miniatura do componente" : "Prévia do componente"}
      className="block h-full w-full border-0" inert={tile} tabIndex={tile ? -1 : 0}
      style={{ pointerEvents: tile || !ready ? "none" : undefined, visibility: ready ? "visible" : "hidden" }}
      src={base.replace(/\/$/, "") + "/__figmify_workbench/library.html?token=" + encodeURIComponent(token)}
      onLoad={event => {
        const hostIndex = Array.from(window.frames).indexOf(frame);
        event.currentTarget.contentWindow?.postMessage({
          type: "figmify:library-render", token, tree, revision, mode, context, hostIndex,
        }, origin);
      }} />
  </>;
}
