import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Expand, Eye, EyeOff, Maximize, Minimize, PanelLeft, Pin, RotateCcw, SlidersHorizontal, TriangleAlert, X } from "lucide-react";
import { DomSvgRenderer, rgbaToCss } from "../canvas/DomSvgRenderer";
import { afterSwap, back, canPlay, framesIn, hotspotsOf, linkedLayers, prototypeWarnings, screenOf, screensOf, setVariable, shownFrame, shownScreen, start, startingScreen, startsOf, stepTo, transitionFrames, type Hotspot, type Playback, type PlaybackEntry } from "../lib/prototype";
import { controlVariables } from "../lib/prototypeState";
import type { FigNode, ParsedFigDocument } from "../types";
import { addControls, type ControlValue, type PlayableLayer } from "./LiveControls";
import { pageScreens, presentationScale, presentationScreens, transitionArea, type PresentationScale } from "../lib/presentation";
import { usePresentationFullscreen } from "./usePresentationFullscreen";
import { PlaybackOverlay } from "./PlaybackOverlay";
import { LinkBanner } from "./LinkBanner";
import { DeviceBar } from "./DeviceBar";
import { PlayerDrawer } from "./PlayerDrawer";
import { StatePanel } from "./StatePanel";
import { usePlaybackScroll } from "./usePlaybackScroll";
import { fileDevice, turned } from "./presentationLayout";
import { usePresentationLayout } from "./usePresentationLayout";
import { usePrototypeInput } from "./usePrototypeInput";
import { usesSmartAnimate } from "./motion";
import { smartAnimate } from "./smartAnimate";

interface PrototypePlayerProps {
  doc: ParsedFigDocument;
  startId: string;
  selectedId: string | null;
  pinned: boolean;
  besideInspector: boolean;
  onPin: (pinned: boolean) => void;
  onClose: () => void;
}

const devices = [
  { id: "phone", label: "Celular", width: 390, height: 844 },
  { id: "tablet", label: "Tablet", width: 768, height: 1024 },
  { id: "desktop", label: "Desktop", width: 1440, height: 900 },
];

const scales: [PresentationScale, string][] = [
  ["auto", "Automática"], ["actual", "100%"], ["width", "Ajustar à largura"], ["fit", "Caber na janela"],
];
const hintModes: [string, string][] = [["click", "Dicas ao clicar"], ["always", "Sempre mostrar dicas"], ["never", "Sem dicas"]];
const nextOf = <T,>(options: [T, string][], value: T) => options[(options.findIndex(([id]) => id === value) + 1) % options.length][0];

const LOG_SIZE = 20;
const NO_HOTSPOTS: Map<string, Hotspot> = new Map();
const headerButton = "flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-body hover:bg-hover hover:text-ink disabled:hover:bg-transparent";
const compactButton = "grid size-8 shrink-0 place-items-center rounded-md text-body hover:bg-hover hover:text-ink disabled:hover:bg-transparent";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const selectClass = "h-8 min-w-0 max-w-44 rounded-md border border-line bg-workspace px-2 text-xs text-ink";

export function PrototypePlayer({ doc, startId, selectedId, pinned, besideInspector, onPin, onClose }: PrototypePlayerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const focusPlayer = useRef(true);
  const stage = useRef<HTMLDivElement>(null);
  const entering = useRef<HTMLDivElement>(null);
  const leaving = useRef<HTMLDivElement>(null);
  const fading = useRef<HTMLDivElement>(null);
  const focused = useRef<string | null>(null);
  const [origin, setOrigin] = useState(startId);
  const [log, setLog] = useState<PlaybackEntry[]>([]);
  // A timer or a drag can repeat the same failure many times.
  const record = (entry: PlaybackEntry) => setLog((old) => (
    JSON.stringify(entry) === JSON.stringify(old.at(-1)) ? old : [...old, entry].slice(-LOG_SIZE)));
  const [state, setState] = useState<Playback>(() => ({ ...start(startId), record }));
  const [deviceId, setDeviceId] = useState("");
  const [customSize, setCustomSize] = useState({ width: 390, height: 844 });
  const [onSide, setOnSide] = useState(false);
  const drawerId = useId();
  const drawerButton = useRef<HTMLButtonElement>(null);
  const [drawer, setDrawer] = useState(false);
  const statePanelId = useId();
  const stateButton = useRef<HTMLButtonElement>(null);
  const [statePanel, setStatePanel] = useState(false);
  const [warningsOpen, setWarningsOpen] = useState(false);
  const [closing, setClosing] = useState<Playback["overlays"][number]>();
  /** Open overlays whose entrance has ended. One can cover another that is still coming in. */
  const [entered, setEntered] = useState<Playback["overlays"]>([]);
  const openers = useRef<string[]>([]);
  const restoreFocus = useRef<string | undefined>(undefined);
  // Several triggers can run before the next render, so each one starts from the latest playback.
  const latest = useRef(state);
  const visible = useRef<{ base: FigNode | null; active: FigNode | null }>({ base: null, active: null });
  const outgoing = useRef<FigNode | null>(null);
  const swapped = useRef<FigNode | null>(null);
  const apply = (change: (old: Playback) => Playback): boolean => {
    const old = latest.current;
    latest.current = change(old);
    if (latest.current.url === old.url && (latest.current.step !== old.step || latest.current.overlays !== old.overlays))
      latest.current = { ...latest.current, url: undefined };
    const next = latest.current;
    if (next.swaps !== old.swaps) swapped.current = visible.current.active;
    if (next.step !== old.step) {
      outgoing.current = visible.current.base;
      rememberScroll(old, next);
      openers.current = [];
      restoreFocus.current = undefined;
      setClosing(undefined);
    } else if (next.overlays !== old.overlays) {
      const top = next.overlays.at(-1);
      if (top && next.overlays.length > old.overlays.length) openers.current.push(top.layerId);
      if (next.overlays.length < old.overlays.length) {
        restoreFocus.current = openers.current.pop();
        const last = old.overlays.at(-1)!;
        setClosing(next.overlayExit ? { ...last, link: next.overlayExit } : last);
      } else if (top?.link.transition.includes("_OUT_TO_") && old.overlays.length) {
        setClosing({ ...old.overlays.at(-1)!, link: top.link });
      } else setClosing(undefined);
    }
    // A timer can fire while someone is using the inspector or a field or a list of the player.
    const player = dialog.current;
    const active = document.activeElement;
    const typing = !!active?.matches("input, select, textarea") && !stage.current?.contains(active);
    focusPlayer.current = !!player && !typing && (player.open || player.contains(active));
    setState(next);
    return latest.current !== old;
  };
  const [settledStep, setSettledStep] = useState(0);
  const [settledSwap, setSettledSwap] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { fullscreen, fullscreenError, toggleFullscreen, onFullscreenCancel } = usePresentationFullscreen(!pinned);
  const [hidden, setHidden] = useState(false);
  const showDrawer = drawer && !pinned && !hidden;
  const showState = statePanel && !pinned && !hidden;
  const [preferredScale, setPreferredScale] = useState<PresentationScale>("auto");
  const mode = pinned ? "auto" : preferredScale;
  const [hints, setHints] = useState("click");
  const [reveal, setReveal] = useState(false);

  const screens = useMemo(() => screensOf(doc), [doc]);
  const page = useMemo(() => doc.pages.find((item) => framesIn(item).some((screen) => screen.id === state.current)), [doc, state.current]);
  const savedDevice = fileDevice(page);
  const chosenDevice = deviceId === "custom" ? customSize : [savedDevice, ...devices].find((item) => item?.id === deviceId) ?? null;
  const device = chosenDevice && onSide ? turned(chosenDevice) : chosenDevice;
  const background = page?.presentation?.background && rgbaToCss(page.presentation.background);
  const top = state.overlays.at(-1);
  const base = useMemo(() => shownFrame(doc, state, state.current), [doc, state.current, state.variants, state.local]);
  const changed = !!state.local || Object.keys(state.variants).length > 0;
  const { screen: layout, error: layoutError, pending } = usePresentationLayout(base, device, changed);
  const activeOverlay = useMemo(() => top ? shownScreen(doc, state) : null, [doc, top, state.variants, state.local]);
  useLayoutEffect(() => {
    if (top && !activeOverlay) {
      apply((old) => back(old, doc));
      setClosing(undefined);
    }
  }, [top, activeOverlay]);
  const overlayLayout = usePresentationLayout(activeOverlay, null, changed);
  const current = top ? overlayLayout.screen : layout;
  useLayoutEffect(() => { visible.current = { base: layout, active: current }; }, [layout, current]);
  const previous = settledStep === state.step || !state.motion ? null : outgoing.current;
  const replaced = settledSwap === state.swaps || !state.fade ? null : swapped.current;
  const [values, setValues] = useState<Record<string, ControlValue>>({});
  const hotspotsFor = (screen: FigNode) => {
    const layers = new Map<string, PlayableLayer>(hotspotsOf(screen, screens, doc));
    addControls(layers, screen, {
      values, setValue: (id, value) => setValues((old) => ({ ...old, [id]: value })),
      variableOf: controlVariables(doc, state.local), setVariable: (id, value, modes) => apply((old) => setVariable(old, doc, id, value, modes)),
    });
    return layers;
  };
  const baseHotspots = useMemo(() => layout ? hotspotsFor(layout) : NO_HOTSPOTS, [layout, screens, doc, values, state.local]);

  const sequence = useMemo(() => presentationScreens(doc, state.current), [doc, state.current]);
  const index = sequence.findIndex((screen) => screen.id === state.current);
  const step = (delta: number) => {
    const next = sequence[index + delta];
    if (next) apply((old) => stepTo(old, next.id, doc));
  };
  const goBack = () => top || state.history.length ? apply((old) => back(old, doc)) : step(-1);
  const changeHints = (value: string) => {
    setHints(value);
    setReveal(false);
  };
  const showControls = (shown: boolean) => {
    // The button that has the focus goes away, and the keyboard would stop working.
    if (!stage.current!.contains(document.activeElement)) stage.current!.focus({ preventScroll: true });
    setHidden(!shown);
  };
  const warnings = useMemo(() => current ? prototypeWarnings(current, doc, state) : [], [current, doc, state]);
  const onlyFigmaActions = useMemo(
    () => !!current && !canPlay(current, doc) && linkedLayers(current).length > 0, [current, doc]);

  const flows = startsOf(doc);
  const selected = selectedId ? screenOf(doc, selectedId) : null;
  const origins = [
    ...flows.map((flow) => ({ id: flow.screenId, label: flow.name })),
    ...screens.filter(({ id }) => (id === selected?.id || id === origin) && !flows.some((flow) => flow.screenId === id))
      .map((screen) => ({ id: screen.id, label: `A partir de ${screen.name}` })),
  ];

  const restart = (screenId: string) => {
    if (!screens.some((screen) => screen.id === screenId)) {
      const fallback = startingScreen(doc, selectedId);
      if (!fallback) return;
      screenId = fallback;
    }
    setOrigin(screenId);
    setValues({});
    setLog([]);
    apply((old) => ({ ...start(screenId), record, step: old.step + 1, swaps: old.swaps + 1 }));
  };

  const shortcuts: Record<string, () => void> = {
    r: () => restart(origin), f: toggleFullscreen, backspace: goBack,
    z: () => setPreferredScale(nextOf(scales, preferredScale)), h: () => changeHints(nextOf(hintModes, hints)),
  };

  useLayoutEffect(() => {
    const element = dialog.current!;
    if (pinned) {
      // A manual popover keeps the same stage mounted without making the editor inert.
      element.close();
      element.showPopover();
      stage.current?.focus({ preventScroll: true });
    } else if (!element.open) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && !element.contains(active)) trigger.current = active;
      else trigger.current?.focus({ preventScroll: true });
      element.showModal();
    }
  }, [pinned]);

  const closeDrawer = () => {
    drawerButton.current!.focus();
    setDrawer(false);
  };

  const closeState = () => {
    stateButton.current!.focus();
    setStatePanel(false);
  };

  const closePanel = showDrawer ? closeDrawer : showState && closeState;

  const closePreview = () => {
    trigger.current?.focus({ preventScroll: true });
    onClose();
  };

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({
      width: entry.contentRect.width, height: entry.contentRect.height,
    }));
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!state.step || settledStep === state.step || pending) return;
    // The layer that had the focus is gone with its screen, or the list of flows with its last choice.
    const active = document.activeElement;
    if (focusPlayer.current ? !dialog.current!.contains(active) || leaving.current?.contains(active) : dialog.current!.open && active === document.body) {
      stage.current!.focus({ preventScroll: true });
    }
    const frames = state.motion && !reducedMotion() ? transitionFrames(state.motion.link, state.motion.reverse) : null;
    if (!frames || !entering.current || !leaving.current) {
      setSettledStep(state.step);
      return;
    }
    const timing = { duration: frames.duration, easing: frames.easing, fill: "both" as const };
    entering.current.style.zIndex = frames.enterOnTop ? "1" : "0";
    leaving.current.style.zIndex = frames.enterOnTop ? "0" : "1";
    const animations = previous && layout && state.motion && usesSmartAnimate(state.motion.link)
      ? smartAnimate(previous, layout, leaving.current, entering.current.querySelector<HTMLElement>("[data-playing-base]")!, timing, state.motion,
        { x: area.x / scale, y: area.y / scale, width: area.width / scale, height: area.height / scale })
      : [entering.current.animate(frames.enter, timing), leaving.current.animate(frames.leave, timing)];
    bindDragAnimations(animations);
    animations[0].onfinish = () => setSettledStep(state.step);
    return () => animations.forEach((animation) => animation.cancel());
  }, [state.step, settledStep, pending]);

  useLayoutEffect(() => {
    if (!state.swaps || settledSwap === state.swaps || pending || overlayLayout.pending) return;
    const area = stage.current!;
    const active = document.activeElement;
    if (focusPlayer.current && (active === document.body || active === dialog.current) && focused.current) {
      const id = afterSwap(state, doc, focused.current);
      const next = id && area.querySelector<HTMLElement>(`[data-playing] [data-fig-layer="${CSS.escape(id)}"][tabindex]`);
      (next || area).focus({ preventScroll: true });
    }
    const frames = state.fade && !reducedMotion() ? transitionFrames(state.fade.link, false) : null;
    const destination = area.querySelector<HTMLElement>("[data-playing]");
    if (!frames || !fading.current || !destination || !current || !replaced || !state.fade) {
      setSettledSwap(state.swaps);
      return;
    }
    const timing = { duration: frames.duration, easing: frames.easing, fill: "both" as const };
    const animations = usesSmartAnimate(state.fade.link)
      ? smartAnimate(replaced, current, fading.current, destination, timing)
      : [fading.current.animate([{ opacity: 1 }, { opacity: 0 }], timing)];
    bindDragAnimations(animations);
    animations[0].onfinish = () => setSettledSwap(state.swaps);
    return () => animations.forEach((animation) => animation.cancel());
  }, [state.swaps, settledSwap, pending, overlayLayout.pending]);

  useEffect(() => {
    if (!reveal) return;
    const timer = setTimeout(() => setReveal(false), 600);
    return () => clearTimeout(timer);
  }, [reveal]);

  const { bindDragAnimations, pressKey, ...input } = usePrototypeInput(doc, state, !!previous || !!replaced || (!!top && !entered.includes(top)),
    apply, () => hints === "click" && setReveal(true));

  const initialScroll = !layout?.scrollDirection || layout.scrollDirection === "NONE" ? layout?.scrollOffset : undefined;
  const frame = device ?? layout;
  const scale = frame && size.width ? presentationScale(frame, size, mode) : 0;
  const previousScale = previous ? device ? scale : presentationScale(previous, size, mode) : 0;
  const scaled = (screen: FigNode, by: number) => ({ width: screen.width * by, height: screen.height * by });
  const target = { width: (frame?.width ?? 0) * scale, height: (frame?.height ?? 0) * scale };
  // A device keeps the same frame for both screens.
  const area = transitionArea(size, previous && !device ? scaled(previous, previousScale) : target, target);
  const rememberScroll = usePlaybackScroll(stage, state, layout, pending || overlayLayout.pending ? 0 : scale);
  useLayoutEffect(() => {
    const active = stage.current?.querySelector<HTMLElement>("[data-playing]");
    if (!active) return;
    const opener = restoreFocus.current;
    restoreFocus.current = undefined;
    if (!focusPlayer.current) return;
    if (opener) {
      const target = active.querySelector<HTMLElement>(`[data-fig-layer="${CSS.escape(opener)}"]`);
      (target?.hasAttribute("tabindex") ? target : stage.current)?.focus({ preventScroll: true });
    } else if (top) {
      (active.querySelector<HTMLElement>("button, input, select, textarea, [tabindex='0']") ?? active).focus({ preventScroll: true });
    }
  }, [top]);

  const oldVariant = replaced && (
    <div key={state.swaps} ref={fading} inert className="absolute inset-0">
      <Screen screen={replaced} images={doc.images} scale={scale} hotspots={NO_HOTSPOTS} />
    </div>
  );
  const overlay = (entry: Playback["overlays"][number], key: string, leaving = false) => {
    if (!frame || !scale) return null;
    const active = !leaving && entry === top;
    const screen = active ? current : shownFrame(doc, state, entry.screenId);
    if (!screen) return null;
    const viewport = { width: Math.min(frame.width, size.width / scale), height: Math.min(frame.height, size.height / scale) };
    return (
      <PlaybackOverlay key={key} entry={entry} screen={screen} options={screens.find((item) => item.id === entry.opened?.screenId)}
        backdropStays={leaving && !!top?.opened && top.link === entry.link} viewport={viewport} scale={scale} active={active}
        bindDragAnimations={bindDragAnimations}
        entered={() => setEntered((old) => [...latest.current.overlays.filter((item) => item !== entry && old.includes(item)), entry])}
        dismiss={() => apply((old) => back(old, doc))} closing={leaving ? () => setClosing(undefined) : undefined}>
        <div tabIndex={-1} className="absolute inset-0 outline-none" data-playing={active ? "" : undefined}>
          <Screen screen={screen} images={doc.images} scale={scale} hotspots={leaving ? NO_HOTSPOTS : hotspotsFor(screen)} />
        </div>
        {active && oldVariant}
      </PlaybackOverlay>
    );
  };

  const warningsTitle = `${warnings.length} ${warnings.length === 1 ? "aviso" : "avisos"} de compatibilidade`;
  const warningList = <ul className="list-disc space-y-1 pt-2 pl-5">{warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>;
  const flowSelect = (className: string) => (
    <select aria-label="Fluxo" title="Fluxo" value={origin} onChange={(event) => restart(event.target.value)} className={className}>
      {origins.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select>
  );

  return (
    <dialog ref={dialog} tabIndex={-1} popover={pinned ? "manual" : undefined}
      aria-label={pinned ? "Prévia do protótipo" : "Reprodução do protótipo"}
      onClose={(event) => { if (!pinned && !event.currentTarget.open) onClose(); }}
      onPaste={(event) => event.stopPropagation()}
      onCancel={(event) => {
        if (!hidden && !closePanel) return onFullscreenCancel(event);
        event.preventDefault();
        // The key does not reach the player when the layer that had the focus is gone.
        if (closePanel) closePanel();
        else showControls(true);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        // Without its default, the key does not cancel the dialog.
        const closeFirst = pinned ? closePreview : closePanel;
        if (closeFirst && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault();
          closeFirst();
          return;
        }
        const target = event.target as Element;
        if (event.defaultPrevented || event.nativeEvent.isComposing ||
          target.closest("input, textarea, select, [data-live-control]")) return;
        // Enter and Space still press the focused button of the player.
        const native = (event.key === "Enter" || event.key === " ") && target.closest("button, summary");
        if (!native && pressKey(event)) return event.preventDefault();
        if (event.altKey || event.shiftKey) return;
        const command = event.ctrlKey || event.metaKey;
        if (!command && sequence.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          event.preventDefault();
          step(event.key === "ArrowLeft" ? -1 : 1);
          return;
        }
        const run = command ? event.key === "\\" && (() => showControls(hidden)) : shortcuts[event.key.toLowerCase()];
        if (pinned || event.repeat || !run) return;
        event.preventDefault();
        run();
      }}
      // A gradient keeps the color of the theme under a translucent one.
      style={background ? { backgroundImage: `linear-gradient(${background}, ${background})` } : undefined}
      className={pinned
        ? `fixed inset-auto bottom-18 m-0 flex h-[min(48vh,460px)] w-[clamp(232px,21vw,304px)] flex-col overflow-hidden rounded-xl border border-line bg-canvas p-0 text-ink shadow-popover outline-none ${besideInspector ? "right-[calc(clamp(280px,24vw,320px)+12px)]" : "right-3"}`
        : "m-0 h-screen max-h-none w-screen max-w-none flex-col bg-canvas p-0 text-ink outline-none open:flex"}>
      {pinned ? <>
        <header className="flex h-10 shrink-0 items-center border-b border-line bg-panel px-1">
          <button type="button" className={compactButton} aria-label="Voltar" title="Voltar"
            disabled={!top && !state.history.length && index <= 0}
            onClick={goBack}><ArrowLeft size={15} /></button>
          <button type="button" className={compactButton} aria-label="Reiniciar" title="Reiniciar" disabled={!screens.length}
            onClick={() => restart(origin)}><RotateCcw size={14} /></button>
          <h2 aria-live="polite" title={current?.name}
            className="min-w-0 flex-1 truncate px-1 text-center text-xs font-semibold">{current?.name ?? "Tela excluída"}</h2>
          {warnings.length > 0 && (
            <button type="button" className={compactButton} aria-label={warningsTitle} title={warningsTitle}
              aria-expanded={warningsOpen} onClick={() => setWarningsOpen(!warningsOpen)}>
              <TriangleAlert size={14} className="text-warning" aria-hidden="true" />
            </button>
          )}
          <button type="button" className={compactButton} aria-label="Expandir prévia" title="Expandir prévia"
            onClick={() => onPin(false)}><Expand size={15} /></button>
          <button type="button" className={compactButton} aria-label="Fechar" title="Fechar (Esc)"
            onClick={closePreview}><X size={16} /></button>
        </header>
        {flows.length > 1 && (
          <div className="flex shrink-0 border-b border-line bg-panel px-2 py-1">{flowSelect("h-7 w-full rounded-md border border-line bg-workspace px-2 text-xs text-ink")}</div>
        )}
        {warnings.length > 0 && warningsOpen && (
          <div className="braid-scroll max-h-24 shrink-0 overflow-auto border-b border-line bg-panel px-2 pb-1.5 text-xs text-body">{warningList}</div>
        )}
      </> : hidden ? (
        <button type="button" aria-label="Mostrar controles" title="Mostrar controles (Esc, ⌘\ ou Ctrl+\)"
          className="absolute top-2 right-2 z-10 rounded-lg bg-panel p-2 text-ink opacity-0 hover:opacity-100 focus-visible:opacity-100"
          onClick={() => showControls(true)}>
          <Eye size={16} aria-hidden="true" />
        </button>
      ) : <>
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-3">
          <div className="flex shrink-0 items-center gap-1">
            <button ref={drawerButton} type="button" className={headerButton} aria-label="Fluxos e telas" title="Fluxos e telas"
              aria-expanded={drawer} aria-controls={drawer ? drawerId : undefined} disabled={!screens.length}
              onClick={() => (drawer ? closeDrawer() : setDrawer(true))}><PanelLeft size={16} /></button>
            {sequence.length > 1 ? <>
              <button type="button" className={headerButton} aria-label="Tela anterior" title="Tela anterior (←)"
                disabled={index === 0} onClick={() => step(-1)}><ChevronLeft size={16} /></button>
              <span className="text-xs text-body tabular-nums">{index + 1} / {sequence.length}</span>
              <button type="button" className={headerButton} aria-label="Próxima tela" title="Próxima tela (→)"
                disabled={index === sequence.length - 1} onClick={() => step(1)}><ChevronRight size={16} /></button>
            </> : (
              <button type="button" className={headerButton} title="Voltar (Backspace)" disabled={!top && !state.history.length}
                onClick={goBack}>
                <ArrowLeft size={15} aria-hidden="true" /> <span className="max-xl:sr-only">Voltar</span>
              </button>
            )}
            <button type="button" className={headerButton} title="Reiniciar (R)" disabled={!screens.length} onClick={() => restart(origin)}>
              <RotateCcw size={14} aria-hidden="true" /> <span className="max-xl:sr-only">Reiniciar</span>
            </button>
          </div>
          <h2 aria-live="polite" className="min-w-0 truncate text-sm font-semibold">{current?.name ?? "Tela excluída"}</h2>
          <div className="flex shrink-0 items-center gap-1.5">
            {origins.length > 1 && flowSelect(`${selectClass} max-xl:max-w-32`)}
            <select aria-label="Dispositivo" title="Dispositivo" className={`${selectClass} w-36`} value={device ? deviceId : ""}
              onChange={(event) => {
                setDeviceId(event.target.value);
                setOnSide(false);
              }}>
              <option value="">Sem dispositivo</option>
              {savedDevice && <option value={savedDevice.id}>{savedDevice.label} ({Math.round(savedDevice.width)}×{Math.round(savedDevice.height)})</option>}
              {devices.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.width} × {item.height}</option>)}
              <option value="custom">Personalizado</option>
            </select>
            <select aria-label="Escala" title="Escala (Z)" className={selectClass} value={mode}
              onChange={(event) => setPreferredScale(event.target.value as PresentationScale)}>
              {scales.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <select aria-label="Dicas de clique" title="Dicas de clique (H)" className={selectClass} value={hints}
              onChange={(event) => changeHints(event.target.value)}>
              {hintModes.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <button ref={stateButton} type="button" className={headerButton} aria-label="Estado" title="Estado da reprodução"
              aria-expanded={statePanel} aria-controls={statePanel ? statePanelId : undefined}
              onClick={() => (statePanel ? closeState() : setStatePanel(true))}><SlidersHorizontal size={16} /></button>
            <button type="button" className={headerButton} aria-label="Fixar prévia" title="Fixar prévia"
              onClick={() => onPin(true)}><Pin size={16} /></button>
            <button type="button" className={headerButton} aria-label="Ocultar controles" title="Ocultar controles (⌘\ ou Ctrl+\)"
              onClick={() => showControls(false)}>
              <EyeOff size={16} />
            </button>
            <button type="button" className={headerButton} aria-label={fullscreen ? "Sair da tela cheia" : "Tela cheia"}
              title={fullscreen ? "Sair da tela cheia (F)" : "Tela cheia (F)"} onClick={toggleFullscreen}>
              {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
            </button>
            <button type="button" className={headerButton} aria-label="Fechar" title="Fechar (Esc)"
              onClick={() => dialog.current?.close()}>
              <X size={17} aria-hidden="true" />
            </button>
          </div>
        </header>
        {device && (
          <DeviceBar device={device} onTurn={() => (deviceId === "custom" ? setCustomSize(turned(customSize)) : setOnSide(!onSide))}
            onResize={deviceId === "custom" ? setCustomSize : undefined} />
        )}
        {onlyFigmaActions && (
          <p role="status" className="shrink-0 border-b border-line bg-panel px-3 py-2 text-center text-xs text-muted">
            As ações desta tela foram criadas no Figma e ainda não são reproduzidas aqui.
          </p>
        )}
        {warnings.length > 0 && (
          <details key={state.current} className="braid-scroll max-h-32 shrink-0 overflow-auto border-b border-line bg-panel px-4 py-1.5 text-xs text-body">
            <summary className="cursor-pointer">{warningsTitle}</summary>
            {warningList}
          </details>
        )}
      </>}
      {fullscreenError && <p role="alert" className="bg-panel p-2 text-center text-xs">{fullscreenError}</p>}
      {(layoutError || overlayLayout.error) && <p role="alert" className="bg-panel p-2 text-center text-xs">{overlayLayout.error ?? layoutError}</p>}
      <div className={`relative min-h-0 flex-1 ${pinned ? "m-2" : hidden ? "" : `m-6 ${showDrawer ? "ml-76" : ""} ${showState ? "mr-92" : ""}`}`}>
        {drawer && (
          <PlayerDrawer id={drawerId} hidden={!showDrawer} flows={flows} screens={page ? pageScreens(page) : []} origin={origin} current={state.current}
            onStart={restart} />
        )}
        <div ref={stage} data-prototype-stage="" tabIndex={-1} data-reveal={hints === "always" || reveal || undefined}
          className={`braid-scroll flex h-full select-none outline-none ${top ? "overflow-hidden" : "overflow-auto"}`}
          onFocus={(event) => { focused.current = event.target.getAttribute("data-fig-layer"); }}
          {...input}>
          {layout && frame && scale > 0 ? (
            <div inert={!!top} className="relative m-auto shrink-0" style={target}>
              <div className="absolute overflow-hidden" style={{ left: area.left, top: area.top, width: area.width, height: area.height }}>
                {previous && (
                  <div key={`${previous.id}-${state.step}-from`} ref={leaving} inert className="absolute inset-0">
                    <div className="absolute overflow-hidden" style={{ left: area.x - area.left, top: area.y - area.top, ...scaled(previous, previousScale) }}>
                      <Screen screen={previous} images={doc.images} scale={previousScale} hotspots={NO_HOTSPOTS} />
                    </div>
                  </div>
                )}
                <div key={`${layout.id}-${state.step}`} ref={entering} className="absolute inset-0"
                  data-device-scroll={device ? "" : undefined} data-prototype-stage={device ? "" : undefined}
                  style={device ? { overflow: "auto", scrollbarWidth: "none" } : undefined}>
                  <div data-playing-base="" data-playing={top ? undefined : ""} data-scroll-x={initialScroll?.x}
                    data-scroll-y={initialScroll?.y}
                    // Smart Animate starts the destination at the size and place of the previous screen.
                    className={`relative ${previous && state.motion && usesSmartAnimate(state.motion.link) ? "" : "overflow-hidden"}`}
                    style={{ left: -area.left, top: -area.top, ...scaled(layout, scale) }}>
                    <Screen screen={layout} images={doc.images} scale={scale} hotspots={baseHotspots} />
                  </div>
                  {!top && oldVariant && <div className="absolute" style={{ left: -area.left, top: -area.top }}>{oldVariant}</div>}
                </div>
              </div>
            </div>
          ) : !base && (
            <p role="alert" className="m-auto text-sm text-muted">
              {screens.length ? "Esta tela foi excluída. Reinicie o fluxo ou feche a reprodução."
                : "Não há telas neste documento. Feche a reprodução para continuar."}
            </p>
          )}
          {state.overlays.map((entry, index) => overlay(entry, `${index}-${entry.screenId}`))}
          {closing && overlay(closing, "closing", true)}
        </div>
        {statePanel && <StatePanel id={statePanelId} hidden={!showState} doc={doc} state={state} screen={current} log={log} apply={apply} />}
      </div>
      <LinkBanner link={state.url} onDismiss={() => {
        stage.current!.focus({ preventScroll: true });
        apply((old) => ({ ...old, url: undefined }));
      }} />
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
