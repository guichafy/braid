import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Eye, EyeOff, Maximize, Minimize, RotateCcw, X } from "lucide-react";
import { DomSvgRenderer } from "../canvas/DomSvgRenderer";
import { afterSwap, back, canPlay, flowsOf, hotspotsOf, linkedLayers, prototypeWarnings, screenOf, screensOf, shownScreen, start, transitionFrames, type Hotspot, type Playback } from "../lib/prototype";
import type { FigNode, ParsedFigDocument } from "../types";
import { addControls, type ControlValue, type PlayableLayer } from "./LiveControls";
import { presentationScale, presentationScreens, type PresentationScale } from "../lib/presentation";
import { usePresentationFullscreen } from "./usePresentationFullscreen";
import { usePrototypeInput } from "./usePrototypeInput";

interface PrototypePlayerProps {
  doc: ParsedFigDocument;
  documents?: ParsedFigDocument[];
  startId: string;
  selectedId: string | null;
  onClose: () => void;
}

const NO_HOTSPOTS: Map<string, Hotspot> = new Map();
const headerButton = "flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-body hover:bg-hover hover:text-ink disabled:hover:bg-transparent";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const selectClass = "h-8 min-w-0 max-w-44 rounded-md border border-line bg-workspace px-2 text-xs text-ink";

export function PrototypePlayer({ doc: currentDoc, documents, startId, selectedId, onClose }: PrototypePlayerProps) {
  const doc = useMemo(() => {
    const sources = [...(documents ?? []).filter((item) => item.role === "design_system" && item !== currentDoc), currentDoc];
    return { ...currentDoc, variables: sources.flatMap((item) => item.variables ?? []),
      variableCollections: sources.flatMap((item) => item.variableCollections ?? []) };
  }, [currentDoc, documents]);
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const entering = useRef<HTMLDivElement>(null);
  const leaving = useRef<HTMLDivElement>(null);
  const fading = useRef<HTMLDivElement>(null);
  const focused = useRef<string | null>(null);
  const [origin, setOrigin] = useState(startId);
  const [state, setState] = useState(() => start(startId));
  // Several triggers can run before the next render, so each one starts from the latest playback.
  const latest = useRef(state);
  const apply = (change: (old: Playback) => Playback): boolean => {
    const old = latest.current;
    latest.current = change(old);
    setState(latest.current);
    return latest.current !== old;
  };
  const [settledStep, setSettledStep] = useState(0);
  const [settledSwap, setSettledSwap] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { fullscreen, fullscreenError, toggleFullscreen, onFullscreenCancel } = usePresentationFullscreen();
  const [hidden, setHidden] = useState(false);
  const [mode, setMode] = useState<PresentationScale>("auto");
  const [hints, setHints] = useState("click");
  const [reveal, setReveal] = useState(false);

  const screens = useMemo(() => screensOf(doc), [doc]);
  const current = useMemo(() => shownScreen(doc, state), [doc, state.current, state.variants, state.local]);
  const from = settledStep === state.step ? undefined : state.motion?.from;
  const previous = useMemo(() => (from ? shownScreen(doc, { ...state, current: from }) : null), [doc, from]);
  const faded = settledSwap === state.swaps ? null : state.fade;
  const replaced = useMemo(() => (faded ? shownScreen(doc, { ...state, variants: faded.variants }) : null), [doc, faded]);
  const [values, setValues] = useState<Record<string, ControlValue>>({});
  const hotspots = useMemo(() => {
    if (!current) return NO_HOTSPOTS;
    const layers = new Map<string, PlayableLayer>(hotspotsOf(current, screens, doc));
    addControls(layers, current, values, (id, value) => setValues((old) => ({ ...old, [id]: value })));
    return layers;
  }, [current, screens, doc, values]);

  const sequence = useMemo(() => presentationScreens(doc, state.current), [doc, state.current]);
  const index = sequence.findIndex((screen) => screen.id === state.current);
  const step = (delta: number) => {
    const next = sequence[index + delta];
    if (next) apply((old) => ({ ...old, current: next.id, motion: null, step: old.step + 1 }));
  };
  const warnings = useMemo(() => current ? prototypeWarnings(current, doc) : [], [current, doc]);
  const onlyFigmaActions = useMemo(
    () => !!current && !canPlay(current, doc) && linkedLayers(current).length > 0, [current, doc]);

  const flows = flowsOf(doc);
  const selected = selectedId ? screenOf(doc, selectedId) : null;
  const origins = [
    ...flows.map((flow) => ({ id: flow.screenId, label: flow.name })),
    ...(selected && !flows.some((flow) => flow.screenId === selected.id)
      ? [{ id: selected.id, label: `A partir de ${selected.name}` }] : []),
  ];

  const restart = (screenId: string) => {
    setOrigin(screenId);
    setValues({});
    apply((old) => ({ ...start(screenId), step: old.step + 1, swaps: old.swaps + 1 }));
  };

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    const observer = new ResizeObserver(([entry]) => setSize({
      width: entry.contentRect.width, height: entry.contentRect.height,
    }));
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!state.step) return;
    const area = stage.current!;
    area.scrollTo(0, 0);
    // The layer that had the focus is gone with its screen.
    if (!area.contains(document.activeElement) && !dialog.current!.contains(document.activeElement)
      || leaving.current?.contains(document.activeElement)) area.focus({ preventScroll: true });
    const frames = state.motion && !reducedMotion() ? transitionFrames(state.motion.link, state.motion.reverse) : null;
    if (!frames || !entering.current || !leaving.current) {
      setSettledStep(state.step);
      return;
    }
    const timing = { duration: frames.duration, easing: frames.easing, fill: "both" as const };
    entering.current.style.zIndex = frames.enterOnTop ? "1" : "0";
    leaving.current.style.zIndex = frames.enterOnTop ? "0" : "1";
    const animations = [entering.current.animate(frames.enter, timing), leaving.current.animate(frames.leave, timing)];
    animations[0].onfinish = () => setSettledStep(state.step);
    return () => animations.forEach((animation) => animation.cancel());
  }, [state.step]);

  useLayoutEffect(() => {
    if (!state.swaps) return;
    const area = stage.current!;
    const active = document.activeElement;
    if ((active === document.body || active === dialog.current) && focused.current) {
      const id = afterSwap(state, doc, focused.current);
      const next = id && area.querySelector<HTMLElement>(`[data-playing] [data-fig-layer="${CSS.escape(id)}"][tabindex]`);
      (next || area).focus({ preventScroll: true });
    }
    const frames = state.fade && !reducedMotion() ? transitionFrames(state.fade.link, false) : null;
    if (!frames || !fading.current) {
      setSettledSwap(state.swaps);
      return;
    }
    // The new variant is already in place. The old one disappears over it, so nothing below moves.
    const animation = fading.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: frames.duration, easing: frames.easing, fill: "both" });
    animation.onfinish = () => setSettledSwap(state.swaps);
    return () => animation.cancel();
  }, [state.swaps]);

  useEffect(() => {
    if (!reveal) return;
    const timer = setTimeout(() => setReveal(false), 600);
    return () => clearTimeout(timer);
  }, [reveal]);

  const input = usePrototypeInput(doc, state, apply, () => hints === "click" && setReveal(true));

  const scale = current && size.width ? presentationScale(current, size, mode) : 0;

  return (
    <dialog ref={dialog} tabIndex={-1} aria-label="Reprodução do protótipo" onClose={onClose}
      onCancel={(event) => {
        if (!hidden) return onFullscreenCancel(event);
        event.preventDefault();
        setHidden(false);
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          (event.target as Element).closest("input, textarea, select, [data-live-control]")) return;
        if (sequence.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          event.preventDefault();
          step(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
      className="m-0 h-screen max-h-none w-screen max-w-none flex-col bg-canvas p-0 text-ink outline-none open:flex">
      {hidden ? (
        <button type="button" aria-label="Mostrar controles" title="Mostrar controles (Esc)"
          className="absolute top-2 right-2 z-10 rounded-lg bg-panel p-2 text-ink opacity-0 hover:opacity-100 focus-visible:opacity-100"
          onClick={() => setHidden(false)}>
          <Eye size={16} aria-hidden="true" />
        </button>
      ) : <>
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-3">
          <div className="flex shrink-0 items-center gap-1">
            {sequence.length > 1 ? <>
              <button type="button" className={headerButton} aria-label="Tela anterior" title="Tela anterior (←)"
                disabled={index === 0} onClick={() => step(-1)}><ChevronLeft size={16} /></button>
              <span className="text-xs text-body tabular-nums">{index + 1} / {sequence.length}</span>
              <button type="button" className={headerButton} aria-label="Próxima tela" title="Próxima tela (→)"
                disabled={index === sequence.length - 1} onClick={() => step(1)}><ChevronRight size={16} /></button>
            </> : (
              <button type="button" className={headerButton} disabled={!state.history.length}
                onClick={() => apply(back)}>
                <ArrowLeft size={15} aria-hidden="true" /> Voltar
              </button>
            )}
            <button type="button" className={headerButton} onClick={() => restart(origin)}>
              <RotateCcw size={14} aria-hidden="true" /> Reiniciar
            </button>
          </div>
          <h2 aria-live="polite" className="min-w-0 truncate text-sm font-semibold">{current?.name ?? "Tela excluída"}</h2>
          <div className="flex shrink-0 items-center gap-1.5">
            {origins.length > 1 && (
              <select aria-label="Fluxo" value={origin} onChange={(event) => restart(event.target.value)}
                className={selectClass}>
                {origins.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            )}
            <select aria-label="Escala" title="Escala" className={selectClass} value={mode}
              onChange={(event) => setMode(event.target.value as PresentationScale)}>
              <option value="auto">Automática</option>
              <option value="actual">100%</option>
              <option value="width">Ajustar à largura</option>
              <option value="fit">Caber na janela</option>
            </select>
            <select aria-label="Dicas de clique" title="Dicas de clique" className={selectClass} value={hints}
              onChange={(event) => { setHints(event.target.value); setReveal(false); }}>
              <option value="click">Dicas ao clicar</option>
              <option value="always">Sempre mostrar dicas</option>
              <option value="never">Sem dicas</option>
            </select>
            <button type="button" className={headerButton} aria-label="Ocultar controles" title="Ocultar controles (Esc para mostrar)"
              onClick={() => { stage.current?.focus(); setHidden(true); }}>
              <EyeOff size={16} />
            </button>
            <button type="button" className={headerButton} aria-label={fullscreen ? "Sair da tela cheia" : "Tela cheia"}
              title={fullscreen ? "Sair da tela cheia" : "Tela cheia"} onClick={toggleFullscreen}>
              {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
            </button>
            <button type="button" className={headerButton} aria-label="Fechar" title="Fechar (Esc)"
              onClick={() => dialog.current?.close()}>
              <X size={17} aria-hidden="true" />
            </button>
          </div>
        </header>
        {onlyFigmaActions && (
          <p role="status" className="shrink-0 border-b border-line bg-panel px-3 py-2 text-center text-xs text-muted">
            As ações desta tela foram criadas no Figma e ainda não são reproduzidas aqui.
          </p>
        )}
        {warnings.length > 0 && (
          <details key={state.current} className="braid-scroll max-h-32 shrink-0 overflow-auto border-b border-line bg-panel px-4 py-1.5 text-xs text-body">
            <summary className="cursor-pointer">{warnings.length} {warnings.length === 1 ? "aviso" : "avisos"} de compatibilidade</summary>
            <ul className="list-disc space-y-1 pt-2 pl-5">{warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
          </details>
        )}
      </>}
      {fullscreenError && <p role="alert" className="p-2 text-center text-xs">{fullscreenError}</p>}
      <div className={hidden ? "min-h-0 flex-1" : "min-h-0 flex-1 p-6"}>
        <div ref={stage} tabIndex={-1} data-reveal={hints === "always" || reveal || undefined}
          className="braid-scroll flex h-full select-none overflow-auto outline-none"
          onFocus={(event) => { focused.current = event.target.getAttribute("data-fig-layer"); }}
          {...input}>
          {current && scale > 0 ? (
            <div className="relative m-auto shrink-0 overflow-hidden"
              style={{ width: current.width * scale, height: current.height * scale }}>
              {previous && (
                <div key={`${previous.id}-${state.step}-from`} ref={leaving} inert className="absolute inset-0">
                  <Screen screen={previous} images={doc.images} scale={presentationScale(previous, size, mode)} hotspots={NO_HOTSPOTS} />
                </div>
              )}
              <div key={`${current.id}-${state.step}`} ref={entering} className="absolute inset-0">
                <div data-playing=""><Screen screen={current} images={doc.images} scale={scale} hotspots={hotspots} /></div>
                {replaced && (
                  <div key={state.swaps} ref={fading} inert className="absolute inset-0">
                    <Screen screen={replaced} images={doc.images} scale={scale} hotspots={NO_HOTSPOTS} />
                  </div>
                )}
              </div>
            </div>
          ) : !current && (
            <p role="alert" className="m-auto text-sm text-muted">
              Esta tela foi excluída. Reinicie o fluxo ou feche a reprodução.
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}

function Screen({ screen, images, scale, hotspots }: {
  screen: FigNode;
  images: Record<string, string>;
  scale: number;
  hotspots: Map<string, PlayableLayer>;
}) {
  return <DomSvgRenderer rootFrame={screen} images={images} pan={{ x: 0, y: 0 }} zoom={scale}
    optimisticRect={null} editingTextNodeId={null} hotspots={hotspots} />;
}
