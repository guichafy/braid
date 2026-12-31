import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Columns3,
  Copy,
  Crosshair,
  Globe,
  Layers2,
  Link2,
  LoaderCircle,
  Play,
  Plug,
  RefreshCw,
  ScanEye,
  Send,
  Square,
  Terminal,
  Unlink2,
  X,
} from "lucide-react";
import { api } from "../lib/tauri";
import type { AcpHarnessConfig, AcpSessionInfo, AppRoute, FigNode, VisualIssue } from "../types";
import {
  formatPreparingLabel,
  isPreparing,
  shouldAutoFillAddress,
} from "./devServer";
import type { DevServerController } from "./useDevServer";
import { phaseLabel } from "./runProject";
import type { OpenRequest, RunController } from "./useRunProject";
import { localPreviewUrl } from "./turn";
import { canShareCodeBrowser } from "./providers";
import { BrowserComparison, makeReference, selectionSize, type VisualCapture } from "./visualReview";
import {
  compactElementContext,
  currentRoute,
  elementOverlayBox,
  formatElementLabel,
  pagePoint,
  queueAction,
  rememberSharing,
  routeUrl,
  sameOrigin,
  savedSharing,
  screenName,
  opensShared,
  type BrowserAction,
  type InspectedElement,
  type OpenBrowser,
} from "./browser";

import { DevServerToolbar } from "./DevServerControl";
import { ViewportGrid } from "./ViewportGrid";
import { BrowserDiagnostics } from "./BrowserDiagnostics";
import { ScreenPicker } from "./ScreenPicker";
import { parseSourceLocation } from "../lib/codeEditor";
import { EditorButton, type EditorLink } from "../shell/EditorDialog";

const FRAME_RETRY_DELAYS = [500, 1000, 2000];

interface Props {
  active: boolean;
  projectPath: string | null;
  /** Braid created this project in the opening that is on screen. */
  created: boolean;
  /** Another folder opened since the project was entered. */
  folderChanged: boolean;
  config: AcpHarnessConfig;
  session: AcpSessionInfo;
  node: FigNode | null;
  /** Whether the chat attaches that layer as a screen. Without one there is nothing to measure. */
  attached: boolean;
  docId: string | null;
  images?: Record<string, string>;
  busy: boolean;
  canvasBusy?: boolean;
  devServer: DevServerController;
  runner: RunController;
  inspectRequestNonce?: number;
  /** Changes when the list of screens may have changed on disk. */
  routesRevision: string;
  onShared: (shared: boolean) => void;
  onCapture: (result: Awaited<ReturnType<typeof api.captureBrowserToCanvas>>) => void;
  onSendDiagnostics: (request: string) => void;
  onInspect: (element?: InspectedElement | null) => void;
  onIssue: (issue: VisualIssue) => void;
  editorLink: EditorLink;
}

const takesText = (element: Element | null) =>
  Boolean(element?.matches("textarea, input:not([type=checkbox], [type=radio], [type=button]), [contenteditable=true]"));

export function CodeBrowser({
  active,
  projectPath,
  created,
  folderChanged,
  config,
  session,
  node,
  attached,
  docId,
  images,
  busy,
  canvasBusy = false,
  devServer,
  runner,
  inspectRequestNonce = 0,
  routesRevision,
  onShared,
  onCapture,
  onSendDiagnostics,
  onInspect,
  onIssue,
  editorLink,
}: Props) {
  const [address, setAddress] = useState("");
  const [browser, setBrowser] = useState<OpenBrowser | null>(null);
  const [grid, setGrid] = useState(false);
  const [widths, setWidths] = useState([390, 768, 1440]);
  const [viewport, setViewport] = useState("frame");
  const [share, setShare] = useState(() => savedSharing(projectPath) ?? true);
  const [approvals, setApprovals] = useState(devServer.approvals);
  if (approvals !== devServer.approvals) {
    setApprovals(devServer.approvals);
    setShare(savedSharing(projectPath) ?? true);
  }
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [frameFailure, setFrameFailure] = useState<{ count: number; message: string } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [comparisonWarning, setComparisonWarning] = useState("");
  const [comparisonCapture, setComparisonCapture] = useState<VisualCapture | null>(null);
  const [frozen, setFrozen] = useState(false);
  const [inspectMode, setInspectMode] = useState(false);
  const [hoveredElement, setHoveredElement] = useState<InspectedElement | null>(null);
  const [selectedElement, setSelectedElement] = useState<InspectedElement | null>(null);
  const [pickedPoint, setPickedPoint] = useState<{ x: number; y: number } | null>(null);
  const [inspectPending, setInspectPending] = useState(false);
  const [stageBox, setStageBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [routes, setRoutes] = useState<AppRoute[] | null>(null);
  // The address field stays in the bar while the person is using it.
  const [typing, setTyping] = useState(false);
  const [focused, setFocused] = useState(false);
  const [edited, setEdited] = useState(false);
  const routeRead = useRef(0);
  const picker = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<"bar" | "field" | null>(null);
  // The control of the bar that a page opening on its own disables.
  const interrupted = useRef<HTMLElement | null>(null);
  // What was typed before a page opened on its own stays until the person uses it.
  const keepTyped = useRef(false);
  const queue = useRef<BrowserAction[]>([]);
  const running = useRef(false);
  const current = useRef("");
  const bar = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const hoverBusy = useRef(false);
  const pendingHoverPoint = useRef<{ x: number; y: number } | null>(null);
  const inspectGeneration = useRef(0);
  const card = useRef<HTMLDivElement>(null);
  const lastAutoUrl = useRef<string | null>(null);
  const takenRequest = useRef<number | null>(null);
  const frame = browser?.frame;
  const comparing = Boolean(browser && frame && node && attached && comparisonCapture);
  const activeOverlayElement = selectedElement ?? hoveredElement;
  const overlayBox =
    inspectMode && activeOverlayElement && frame
      ? elementOverlayBox(activeOverlayElement.rect, frame)
      : null;
  const frameDelay = frameFailure ? FRAME_RETRY_DELAYS.at(frameFailure.count - 1) : 220;
  const framePaused = frameDelay === undefined;
  const localAgent = canShareCodeBrowser(config);
  const openBlocked = !browser && busy && session.devtoolsAttached;
  const forceIsolated = !browser && busy && share && localAgent && !session.devtoolsAttached;
  const effectiveShare = share && localAgent && !busy;
  // Opening replaces the Chrome that this session uses, so it ends even without sharing.
  const attachedElsewhere = !browser && session.devtoolsAttached;
  const closeBlocked = Boolean(browser?.devtools && busy);
  const { openRequest } = runner;
  const { status, url: serverUrl } = devServer.snapshot;
  // Only once the project was read, and not when reading it failed.
  const withoutApp = devServer.discovery === "ready" && status === "stopped"
    && !devServer.snapshot.plan && !devServer.snapshot.error;
  const runLabel = phaseLabel(runner.phase, runner.suggestInstall);
  // A request that has not reached the server yet. While it asks, its dialog covers this.
  const requested = runner.checking || runner.phase === "waiting-agent";
  const problem = runner.error || devServer.snapshot.error;
  const reason = (problem || runner.quietReason) && (
    <p className={`w-full wrap-anywhere ${problem ? "text-danger" : ""}`}>{problem || runner.quietReason}</p>
  );
  const compareBlocked = Boolean(browser?.devtools ? busy : canvasBusy);
  const resizeBlocked = Boolean(browser?.devtools && busy);
  const selection = selectionSize(node);
  const matches = frame && selection && frame.width === selection[0] && frame.height === selection[1];
  // The 1:1 size is only asked for when the screen is there to be measured.
  const wrongSize = Boolean(node && attached && !matches);
  const sizes = [
    { id: "auto", name: "Desktop", pixels: [1440, 900] },
    { id: "tablet", name: "Tablet", pixels: [768, 1024] },
    { id: "mobile", name: "Celular", pixels: [390, 844] },
    ...(selection ? [{ id: "frame", name: "Seleção", pixels: selection }] : []),
  ];

  const selectedSize = sizes.find((size) => size.id === viewport);
  const customSize =
    frame &&
    (!selectedSize || frame.width !== selectedSize.pixels[0] || frame.height !== selectedSize.pixels[1]);

  // Only once the server answers: without an app address a screen cannot be opened.
  const appUrl = status === "running" ? serverUrl : null;
  const pageUrl = frame?.url ?? (address || appUrl);
  const screen = routes && appUrl && pageUrl ? screenName(pageUrl, routes, appUrl) : null;
  const picking = screen !== null && !typing && !focused && !edited;
  const openRoute = picking ? currentRoute(pageUrl!, routes!, appUrl!) : null;
  // The menu has a home page even when the app has no route for it. With one, only an anchor gets
  // here, and the address does not tell which screen has it.
  const atHome = screen === "Página inicial" && !routes!.some(({ path }) => path === "/");
  // Without a repository there is no project to have the file.
  const selectedSource = projectPath && selectedElement?.sourceLocation ? parseSourceLocation(selectedElement.sourceLocation) : null;

  const readRoutes = useCallback(() => {
    const read = ++routeRead.current;
    const settle = (found: AppRoute[] | null) => {
      if (read === routeRead.current) setRoutes(found);
    };
    void api.listAppRoutes().then(settle, () => settle(null));
  }, []);

  useEffect(() => {
    if (active) readRoutes();
    return () => {
      routeRead.current++;
    };
  }, [active, routesRevision, serverUrl, readRoutes]);

  const inField = () => document.activeElement === field.current;

  // The bar has either the picker or the field.
  const focusBar = () => (picker.current ?? field.current)?.focus();

  useLayoutEffect(() => {
    const wanted = pendingFocus.current;
    // The picker is disabled while the page opens, and a disabled button takes no focus.
    if (!wanted || (wanted === "bar" && picker.current?.disabled)) return;
    pendingFocus.current = null;
    if (wanted === "field") field.current?.focus();
    // Unless the person has gone elsewhere while waiting.
    else if (document.activeElement === document.body) focusBar();
  });

  useLayoutEffect(() => {
    const control = interrupted.current;
    if (!control || pending) return;
    interrupted.current = null;
    if (document.activeElement === document.body) control.focus();
  }, [pending]);

  function leaveField() {
    setTyping(false);
    setEdited(false);
    if (document.activeElement === field.current) {
      pendingFocus.current = "bar";
      field.current?.blur();
    }
  }

  async function send(action: BrowserAction) {
    const id = current.current;
    if (!id || (action.kind === "frame" && running.current)) return;
    queueAction(queue.current, action);
    if (running.current) return;
    running.current = true;
    try {
      while (id === current.current && queue.current.length) {
        const next = queue.current.shift()!;
        try {
          const result = await api.codeBrowserAction(id, next);
          if (current.current !== id) break;
          if (next.kind === "capture") setComparisonCapture({ image: result.image });
          else {
            setBrowser((prev) => prev && { ...prev, frame: result });
            setFrameFailure(null);
          }
          if (next.kind !== "frame") setError("");
        } catch (err) {
          if (current.current !== id) break;
          if (next.kind === "frame") {
            // A missed read must not discard input queued while Chrome was busy.
            const message = err instanceof Error ? err.message : String(err).replace(/^Invalid input: /, "");
            setFrameFailure((prev) => ({ count: (prev?.count ?? 0) + 1, message }));
          } else {
            setError(String(err));
            queue.current = [];
          }
        }
      }
    } finally {
      running.current = false;
    }
  }

  async function captureCanvas() {
    if (!browser || busy || pending || inspectMode) return;
    setPending(true);
    setError("");
    try {
      const result = await api.captureBrowserToCanvas(browser.id);
      if (current.current === browser.id) onCapture(result);
    } catch (err) {
      setError(String(err));
    } finally {
      setPending(false);
    }
  }

  async function retryFrame() {
    if (running.current) return;
    setRetrying(true);
    try {
      await send({ kind: "frame" });
    } finally {
      setRetrying(false);
    }
  }

  // With an app to run, entering the page leaves the focus where it is: the address is only
  // the next step when there is nothing to start. The project may still be being read.
  const hasApp = Boolean(devServer.selectedTarget || serverUrl);
  const openPage = useRef<string | undefined>(undefined);
  const entry = useRef<{ from: Element | null } | null>(null);
  useEffect(() => {
    const closed = openPage.current !== undefined && !browser;
    openPage.current = browser?.id;
    entry.current = null;
    if (!active || browser) return;
    if (closed) focusBar();
    // The person who changed folder is in the panel, and stays there.
    else if (!folderChanged) entry.current = { from: document.activeElement };
  }, [active, browser?.id]);
  useEffect(() => {
    const entered = entry.current;
    if (!entered || devServer.discovery === "pending") return;
    entry.current = null;
    const focused = document.activeElement;
    // Only the app puts the focus on a heading, when the panel beside changes view.
    const untouched = focused === document.body || focused?.tagName === "H2" || (focused === entered.from && !takesText(focused));
    if (!hasApp && untouched) field.current?.focus();
  }, [active, browser?.id, devServer.discovery, hasApp]);

  useEffect(() => {
    if (!frame?.url || (edited && (keepTyped.current || inField()))) return;
    setAddress(frame.url);
    setEdited(false);
  }, [frame?.url]);

  useEffect(() => {
    const nextUrl = status === "running" ? serverUrl : null;
    if (!nextUrl || (edited && inField())) return;
    setAddress((prev) => {
      if (!shouldAutoFillAddress(prev, Boolean(browser), lastAutoUrl.current)) return prev;
      lastAutoUrl.current = nextUrl;
      return nextUrl;
    });
  }, [status, serverUrl, browser]);

  useEffect(() => {
    setComparisonWarning("");
  }, [frame?.url, frame?.width, frame?.height, docId, node?.id]);

  useEffect(() => { setGrid(false); }, [browser?.id]);

  // Ticking it again must not bring the old comparison back.
  useEffect(() => {
    if (!attached) exitComparison();
  }, [attached]);

  useEffect(() => {
    setComparisonCapture(null);
  }, [docId, node?.id, browser?.id]);

  const exitInspectMode = useCallback(() => {
    inspectGeneration.current++;
    pendingHoverPoint.current = null;
    setFrozen(false);
    setInspectMode(false);
    setHoveredElement(null);
    setSelectedElement(null);
    setPickedPoint(null);
    setInspectPending(false);
  }, []);

  useEffect(() => {
    if (!active || !browser || !inspectMode || !frozen) return;
    const id = browser.id;
    let done = false;
    const restore = () => api.codeBrowserAction(id, { kind: "freezePicker", enabled: false }).catch(() => {});
    void api.codeBrowserAction(id, { kind: "freezePicker", enabled: true }).then((frame) => {
      if (done) return;
      setBrowser((prev) => prev?.id === id ? { ...prev, frame } : prev);
    }).catch((err) => {
      if (!done) { setError(String(err)); setFrozen(false); }
    });
    const timer = setTimeout(exitInspectMode, 59000);
    return () => {
      done = true;
      clearTimeout(timer);
      void restore();
    };
  }, [active, browser?.id, inspectMode, frozen, exitInspectMode]);

  const syncStageBox = useCallback(() => {
    const img = imageRef.current;
    if (!img || !img.clientWidth || !img.clientHeight) {
      setStageBox(null);
      return;
    }
    const next = {
      left: img.offsetLeft,
      top: img.offsetTop,
      width: img.clientWidth,
      height: img.clientHeight,
    };
    setStageBox((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    );
  }, []);

  async function inspectHover(point: { x: number; y: number }) {
    const id = current.current;
    if (!id || !inspectMode || selectedElement) return;
    pendingHoverPoint.current = point;
    if (hoverBusy.current) return;
    hoverBusy.current = true;
    const gen = inspectGeneration.current;
    try {
      while (pendingHoverPoint.current && gen === inspectGeneration.current && current.current === id) {
        const nextPoint = pendingHoverPoint.current;
        pendingHoverPoint.current = null;
        try {
          const found = await api.inspectCodeBrowserElement(id, nextPoint.x, nextPoint.y);
          if (gen === inspectGeneration.current && current.current === id) {
            setHoveredElement(found);
          }
        } catch {
          // Hover inspection is best-effort; ignore transient transport misses.
        }
      }
    } finally {
      hoverBusy.current = false;
    }
  }

  async function pickElementAt(point: { x: number; y: number }, depth = 0) {
    const id = current.current;
    if (!id) return;
    const gen = ++inspectGeneration.current;
    pendingHoverPoint.current = null;
    setInspectPending(true);
    setError("");
    try {
      const found = await api.inspectCodeBrowserElement(id, point.x, point.y, depth, true);
      if (gen !== inspectGeneration.current || current.current !== id) return;
      if (found) {
        setPickedPoint(point);
        setSelectedElement(found);
        setHoveredElement(null);
      } else {
        setError("Nenhum elemento identificável neste ponto. Clique diretamente em um elemento da página.");
      }
    } catch (err) {
      if (gen === inspectGeneration.current && current.current === id) {
        exitInspectMode();
        setError(String(err));
      }
    } finally {
      if (gen === inspectGeneration.current) {
        setInspectPending(false);
      }
    }
  }

  useEffect(() => {
    if (!inspectRequestNonce) return;
    if (browser?.devtools && !busy && !pending && !wrongSize) {
      setGrid(false);
      exitComparison();
      setInspectMode(true);
      setHoveredElement(null);
      setSelectedElement(null);
      setPickedPoint(null);
    }
  }, [inspectRequestNonce]);

  useEffect(() => {
    exitInspectMode();
  }, [browser?.id, frame?.url, frame?.width, frame?.height, exitInspectMode]);

  // Only when a comparison opens: one that closes may be giving its place to the selection.
  useEffect(() => {
    if (comparing) exitInspectMode();
  }, [comparing, exitInspectMode]);

  useEffect(() => {
    if (busy || !active) exitInspectMode();
  }, [busy, active, exitInspectMode]);

  useEffect(() => {
    if (!active || !inspectMode) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        exitInspectMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, inspectMode, exitInspectMode]);

  useEffect(() => {
    if (!active || !browser || comparing) return;
    syncStageBox();
    const observer = new ResizeObserver(syncStageBox);
    if (stageRef.current) observer.observe(stageRef.current);
    if (imageRef.current) observer.observe(imageRef.current);
    return () => observer.disconnect();
  }, [active, browser?.id, comparing, frame?.width, frame?.height, inspectMode, syncStageBox]);

  useEffect(() => {
    // After the last retry, wait for an explicit request without navigating the tab.
    // Pause screenshot polling during element picking to keep hover queries instant.
    if (!active || !browser || comparing || grid || inspectMode || frameDelay === undefined || pending) return;
    const timer = setInterval(() => {
      if (!document.hidden && !document.querySelector("dialog[open]")) void send({ kind: "frame" });
    }, frameDelay);
    return () => clearInterval(timer);
  }, [active, browser?.id, comparing, grid, inspectMode, frameDelay, pending]);

  function exitComparison() {
    setComparisonCapture(null);
    setComparisonWarning("");
  }

  // "Rodar projeto" asks once. This component mounts again with another profile or agent, so the
  // request is given back before anything else.
  useEffect(() => {
    if (!openRequest || pending || takenRequest.current === openRequest.id) return;
    takenRequest.current = openRequest.id;
    runner.opened(openRequest.id);
    void follow(openRequest).finally(() => runner.settled(openRequest.id));
  }, [openRequest, pending]);

  async function follow({ url, isolated, started, quiet }: OpenRequest) {
    // Opening the app ends the typing of an address, even when its page is already there. A field
    // still in use stays, with its text, and so does any text when nobody asked for the page.
    const keep = edited && (quiet || inField());
    keepTyped.current = keep;
    if (!keep) {
      setTyping(false);
      setEdited(false);
      if (frame) setAddress(frame.url);
    }
    if (attachedElsewhere) {
      setError("");
      if (!keep) setAddress(url);
    } else if (!frame || !sameOrigin(frame.url, url)) {
      // The page on screen is a choice of the person.
      if (frame && quiet) return;
      if (quiet && document.activeElement instanceof HTMLElement && bar.current?.contains(document.activeElement)) {
        const menu = document.activeElement.closest("[role=menu]");
        interrupted.current = menu ? picker.current : document.activeElement;
      }
      const apart = quiet
        ? !opensShared({ saved: savedSharing(projectPath), createdByBraid: created, localAgent, connected: session.connected })
        : session.connected;
      await open(url, { isolated: isolated || apart, keep, quiet });
    } else if (started) {
      // The page was left without its server, and may be an error page that never tries again.
      exitComparison();
      await send({ kind: "reload" });
    }
  }

  function chooseSharing(shared: boolean) {
    setShare(shared);
    if (projectPath) rememberSharing(projectPath, shared);
  }

  async function open(explicitUrl?: string, { isolated = false, keep = false, quiet = false } = {}) {
    const raw = explicitUrl ?? address;
    const url = localPreviewUrl(raw, location.origin);
    if (!url) {
      setError("Informe uma URL local com a porta do servidor, como http://localhost:5173.");
      return;
    }
    if (!keep) {
      keepTyped.current = false;
      if (explicitUrl) {
        setAddress(url);
        setTyping(false);
      } else leaveField();
      setEdited(false);
    }
    setError("");
    if (browser) {
      exitComparison();
      await send({ kind: "navigate", url });
      return;
    }
    setPending(true);
    try {
      const [width, height] = (sizes.find((s) => s.id === viewport) ?? sizes[0]).pixels;
      const opened = await api.openCodeBrowser(url, width, height, effectiveShare && !isolated);
      current.current = opened.id;
      setBrowser(opened);
      onShared(opened.devtools);
      // A page apart only counts as a choice when the person asked for it that way.
      if (opened.devtools) chooseSharing(true);
      else if (!quiet && localAgent && !share) chooseSharing(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setPending(false);
    }
  }

  async function shareOpenBrowser() {
    if (!browser || browser.devtools || !localAgent || busy || pending) return;
    setError("");
    setPending(true);
    try {
      const upgraded = await api.shareCodeBrowser(browser.id);
      if (current.current === upgraded.id) {
        setBrowser(upgraded);
        onShared(upgraded.devtools);
        if (upgraded.devtools) chooseSharing(true);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setPending(false);
    }
  }

  async function compare() {
    if (!browser || !node || !docId) return;
    setComparisonWarning("");
    if (!matches) return send({ kind: "capture" });
    setPending(true);
    try {
      const capture = await api.compareCodeBrowser(browser.id, makeReference(docId, node, images));
      if (current.current === browser.id) setComparisonCapture(capture);
    } catch (err) {
      if (current.current === browser.id) setComparisonWarning(String(err));
    } finally {
      setPending(false);
    }
  }

  async function close() {
    if (!browser) return;
    setPending(true);
    try {
      await api.closeCodeBrowser(browser.id);
      current.current = "";
      queue.current = [];
      setBrowser(null);
      setComparisonCapture(null);
      setFrameFailure(null);
      onShared(false);
      setError("");
    } catch (err) {
      setError(String(err));
    } finally {
      setPending(false);
    }
  }

  function nextStep() {
    if (withoutApp) {
      return "Esta pasta não tem um app web que o Braid consiga iniciar. Crie um projeto novo ou abra a pasta de um app web.";
    }
    if (!devServer.selectedTarget) {
      return "Inicie o servidor de desenvolvimento e cole o endereço local na barra acima. O Chrome usa um perfil temporário.";
    }
    if (status === "running") {
      return serverUrl
        ? "O app está rodando. Abra-o abaixo ou cole outro endereço local na barra acima."
        : `O servidor está em execução, mas o endereço dele não pode ser aberto aqui.${problem ? "" : " Veja o motivo na saída."}`;
    }
    if (requested || runner.settling || isPreparing(status)) return "Quando o app estiver rodando, você pode abri-lo aqui.";
    if (status === "stopping") return "O servidor está encerrando. Aguarde para rodar o projeto de novo.";
    if (status === "available") {
      return "O Vite deste projeto já está em execução. Escolha como usá-lo para abrir o app.";
    }
    return <>Clique em <strong>{runLabel}</strong> para {runner.phase !== "failed" && "instalar o que falta e "}abrir o app aqui.</>;
  }

  function pointer(
    e: PointerEvent<HTMLImageElement>,
    event: "mousePressed" | "mouseReleased" | "mouseMoved",
  ) {
    if (!frame || e.button > 0) return;
    const point = pagePoint(e.currentTarget.getBoundingClientRect(), frame, e.clientX, e.clientY);
    if (inspectMode) {
      if (event === "mouseMoved" && !selectedElement) {
        void inspectHover(point);
      } else if (event === "mousePressed") {
        e.preventDefault();
        void pickElementAt(point, 0);
      }
      return;
    }
    if (event === "mousePressed") {
      e.currentTarget.focus();
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    void send({
      kind: "mouse",
      event,
      ...point,
      buttons: e.buttons,
      clickCount: event === "mouseMoved" ? 0 : 1,
    });
  }

  function keyboard(e: KeyboardEvent<HTMLImageElement>) {
    // Choosing an element must not act on the page. Escape is handled by the window.
    if (inspectMode) return;
    // Escape returns to the address bar. Keep native paste and backwards focus traversal.
    if (e.key === "Escape") {
      focusBar();
      return;
    }
    if (e.key === "Tab" && e.shiftKey) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") return;
    e.preventDefault();
    e.stopPropagation();
    const down = e.type === "keydown";
    const modifiers =
      Number(e.altKey) + 2 * Number(e.ctrlKey) + 4 * Number(e.metaKey) + 8 * Number(e.shiftKey);
    const text = e.key === "Enter" ? "\r" : e.key.length === 1 ? e.key : "";
    void send({
      kind: "key",
      event: down ? "keyDown" : "keyUp",
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      modifiers,
      text: down && !e.metaKey && !e.ctrlKey ? text : "",
    });
  }

  return (
    <section className={active ? "agent-root agent-stage" : "hidden"} aria-label="App local">
      <form
        ref={bar}
        className="agent-bar @container flex-wrap"
        onSubmit={(event) => {
          event.preventDefault();
          void open();
        }}
      >
        <button
          disabled={!frame?.canBack}
          title="Voltar"
          type="button"
          onClick={() => {
            exitComparison();
            void send({ kind: "back" });
          }}
        >
          <ArrowLeft />
        </button>
        <button
          disabled={!frame?.canForward}
          title="Avançar"
          type="button"
          onClick={() => {
            exitComparison();
            void send({ kind: "forward" });
          }}
        >
          <ArrowRight />
        </button>
        <button
          disabled={!browser}
          title="Recarregar"
          type="button"
          onClick={() => {
            exitComparison();
            void send({ kind: "reload" });
          }}
        >
          <RefreshCw />
        </button>
        {picking ? (
          <ScreenPicker
            routes={routes!}
            label={screen}
            current={openRoute?.path ?? (atHome ? "/" : null)}
            active={active}
            disabled={pending || openBlocked}
            buttonRef={picker}
            onOpen={readRoutes}
            onRoute={(path) => {
              // Opening the page disables the button that has the focus.
              pendingFocus.current = "bar";
              void open(routeUrl(appUrl!, path));
            }}
            onType={() => {
              setTyping(true);
              pendingFocus.current = "field";
            }}
            onGone={() => {
              pendingFocus.current = "field";
            }}
          />
        ) : (
          <label className="flex min-w-44 flex-1 items-center gap-2 rounded-md bg-surface px-3 focus-within:ring-1 focus-within:ring-accent">
            <Globe size={14} className="shrink-0" />
            <input
              type="url"
              required
              aria-label="URL do servidor local"
              placeholder="http://localhost:5173"
              className="min-w-0 flex-1 py-2 text-body outline-none"
              spellCheck={false}
              ref={field}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                setEdited(true);
              }}
              onFocus={() => setFocused(true)}
              onBlur={(e) => {
                // The window losing the focus, to copy an address elsewhere, is not leaving.
                if (document.activeElement === e.target) return;
                setFocused(false);
                if (!edited) setTyping(false);
              }}
              onKeyDown={(e) => {
                // Abandons what was typed, so that "Abrir" never opens a hidden draft.
                const back = frame?.url ?? appUrl;
                if (e.key !== "Escape" || !routes || !appUrl || !back || !screenName(back, routes, appUrl)) return;
                e.preventDefault();
                e.stopPropagation();
                setAddress(back);
                leaveField();
              }}
            />
          </label>
        )}
        {openRoute?.file && <EditorButton link={editorLink} target={{ path: openRoute.file }} />}
        <button
          className="primary"
          type="submit"
          disabled={pending || openBlocked}
          title={
            forceIsolated
              ? "Abrir em modo isolado sem interromper o agente em execução"
              : openBlocked
                ? "Aguarde o agente concluir para abrir o navegador"
                : undefined
          }
        >
          {pending ? <LoaderCircle className="animate-spin" /> : "Abrir"}
        </button>
        <select
          aria-label="Tamanho da página"
          disabled={pending || resizeBlocked || grid}
          value={customSize ? "current" : (selectedSize?.id ?? "auto")}
          onChange={(e) => {
            const size = sizes.find((s) => s.id === e.target.value)!;
            exitComparison();
            setViewport(size.id);
            if (browser) void send({ kind: "resize", width: size.pixels[0], height: size.pixels[1] });
          }}
        >
          {customSize && (
            <option disabled value="current">
              Atual · {frame.width} × {frame.height}
            </option>
          )}
          {sizes.map(({ id, name, pixels }) => (
            <option key={id} value={id}>
              {name} · {pixels.join(" × ")}
            </option>
          ))}
        </select>
        {browser && (
          <button type="button" title="Prévias lado a lado" aria-label="Prévias lado a lado"
            disabled={pending || inspectMode} aria-pressed={grid} onClick={() => { exitComparison(); setGrid(!grid); }}>
            <Columns3 />
          </button>
        )}
        {browser && (
          <button type="button" title="Capturar tela para o Canvas" aria-label="Capturar tela para o Canvas"
            disabled={busy || pending || inspectMode || grid} onClick={() => void captureCanvas()}>
            <Camera />
          </button>
        )}
        {browser?.devtools && (
          <BrowserDiagnostics key={browser.id} entries={browser.frame.diagnostics ?? []}
            send={send} sendToAgent={onSendDiagnostics}
            busy={busy || status === "installing" || Boolean(devServer.pending && devServer.pendingInstall())} />
        )}
        {browser && (
          <button
            type="button"
            disabled={pending || closeBlocked}
            onClick={close}
            title={
              closeBlocked
                ? "Aguarde o agente concluir para fechar a aba compartilhada"
                : browser.devtools
                  ? "Fechar Chrome e desconectar a sessão de Tarefas"
                  : "Fechar Chrome"
            }
            aria-label="Fechar preview local"
          >
            <X />
          </button>
        )}
        {/* Together, so that a narrow bar takes both to its second line. */}
        <div className="ml-auto flex shrink-0 items-center gap-3">
          {browser && (
            <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-body">
              {browser.devtools ? <Link2 size={13} aria-hidden="true" /> : <Unlink2 size={13} aria-hidden="true" />}
              {browser.devtools ? "Compartilhado com o agente" : "Isolado"}
            </span>
          )}
          <DevServerToolbar controller={devServer} />
        </div>
      </form>
      {(error || comparisonWarning) && (
        <p role="alert" className={`border-b border-line bg-panel px-5 py-3 text-xs ${error ? "text-danger" : "text-warning"}`}>
          {error || comparisonWarning}
        </p>
      )}
      {browser && frame ? (
        grid ? (
          <ViewportGrid id={browser.id} active={active} url={frame.url} sizes={widths} onSizes={setWidths} close={() => setGrid(false)} />
        ) : comparing && node && comparisonCapture ? (
          <BrowserComparison
            active={active}
            capture={comparisonCapture}
            node={node}
            images={images}
            busy={busy}
            compareDisabled={compareBlocked}
            resizeDisabled={resizeBlocked}
            pending={pending}
            canInspect={browser.devtools}
            matches={Boolean(matches)}
            selection={selection}
            onRefresh={() => void compare()}
            onExit={exitComparison}
            onResize={() => {
              if (!selection) return;
              exitComparison();
              setViewport("frame");
              void send({ kind: "resize", width: selection[0], height: selection[1] });
            }}
            onIssue={onIssue}
            onInspect={() => onInspect(null)}
          />
        ) : (
          <>
            {inspectMode && (
              <div className="agent-bar agent-inspect-bar" aria-label="Seletor de elemento na página">
                <Crosshair className="shrink-0 text-accent" aria-hidden="true" />
                <button type="button" aria-pressed={frozen} title="Pausar animações e rolagem por até um minuto"
                  onClick={() => setFrozen(!frozen)}>{frozen ? "Retomar" : "Congelar"}</button>
                {selectedElement ? (
                  <>
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs" role="status">
                      <strong className="truncate text-ink" title={formatElementLabel(selectedElement)}>{formatElementLabel(selectedElement)}</strong>
                      {selectedElement.sourceLocation && (
                        <code title={selectedElement.sourceLocation} className="truncate rounded bg-surface px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                          {selectedElement.sourceLocation}
                        </code>
                      )}
                      <span className="shrink-0 font-mono text-[11px] text-muted">
                        {Math.round(selectedElement.rect.width)} × {Math.round(selectedElement.rect.height)} px
                      </span>
                    </div>
                    <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1">
                      {selectedSource && <EditorButton link={editorLink} target={selectedSource} />}
                      <button type="button" title="Copiar contexto para o agente" aria-label="Copiar contexto para o agente"
                        onClick={() => void navigator.clipboard.writeText(compactElementContext(selectedElement)).catch(() => setError("Não foi possível copiar o contexto."))}>
                        <Copy />
                      </button>
                      <button
                        type="button"
                        disabled={!selectedElement.hasParent || inspectPending}
                        onClick={() => {
                          if (pickedPoint) {
                            void pickElementAt(pickedPoint, selectedElement.ancestorDepth + 1);
                          }
                        }}
                        title="Expandir seleção para o elemento pai"
                      >
                        <ArrowUp />
                        Subir ao pai
                      </button>
                      <button
                        type="button"
                        disabled={inspectPending}
                        onClick={() => {
                          inspectGeneration.current++;
                          setSelectedElement(null);
                          setPickedPoint(null);
                          setHoveredElement(null);
                        }}
                      >
                        Escolher outro
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={inspectPending}
                        onClick={() => {
                          const chosen = selectedElement;
                          exitInspectMode();
                          onInspect(chosen);
                        }}
                      >
                        <Send />
                        Enviar para o chat
                      </button>
                      <button
                        type="button"
                        onClick={exitInspectMode}
                        title="Cancelar seleção"
                        aria-label="Cancelar seleção"
                      >
                        <X />
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate text-xs text-body" role="status">
                      {hoveredElement ? (
                        <>
                          <strong className="text-ink">{formatElementLabel(hoveredElement)}</strong>
                          <span className="ml-2 font-mono text-[11px] text-muted">
                            {Math.round(hoveredElement.rect.width)} × {Math.round(hoveredElement.rect.height)} px
                          </span>
                          <span className="ml-2 text-muted">· Clique para selecionar</span>
                        </>
                      ) : (
                        "Clique em um componente na página para selecionar · Esc cancela"
                      )}
                    </span>
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          exitInspectMode();
                          onInspect(null);
                        }}
                        title="Preparar inspeção da página inteira no chat sem selecionar um elemento"
                      >
                        Página inteira
                      </button>
                      <button type="button" onClick={exitInspectMode}>
                        Cancelar
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {frameFailure && (
              <div className="agent-bar" role={framePaused ? "alert" : "status"}>
                {framePaused ? (
                  <>
                    <span className="min-w-0 wrap-anywhere text-warning">
                      Prévia pausada após {FRAME_RETRY_DELAYS.length} tentativas. {frameFailure.message}
                    </span>
                    <button className="primary ml-auto shrink-0" disabled={pending || retrying} onClick={retryFrame}>
                      {retrying ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
                      Tentar novamente
                    </button>
                  </>
                ) : (
                  <>
                    <LoaderCircle className="animate-spin" />
                    Recuperando a prévia · tentativa {frameFailure.count} de {FRAME_RETRY_DELAYS.length}
                  </>
                )}
              </div>
            )}
            <div
              ref={stageRef}
              className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-canvas"
            >
              <img
                ref={imageRef}
                tabIndex={0}
                className={`max-h-full max-w-full select-none focus-visible:outline-offset-[-2px] ${
                  inspectMode && !selectedElement ? "cursor-crosshair" : ""
                }`}
                draggable={false}
                src={frame.image}
                alt={
                  inspectMode
                    ? "Página do Chrome em modo de seleção de componente. Clique em um elemento ou pressione Escape para cancelar."
                    : "Página interativa do Chrome. Escape volta ao endereço."
                }
                onLoad={syncStageBox}
                onPointerDown={(e) => pointer(e, "mousePressed")}
                onPointerUp={(e) => pointer(e, "mouseReleased")}
                onPointerMove={(e) => pointer(e, "mouseMoved")}
                onPointerLeave={() => {
                  if (inspectMode && !selectedElement) {
                    inspectGeneration.current++;
                    pendingHoverPoint.current = null;
                    setHoveredElement(null);
                  }
                }}
                onWheel={(e) => {
                  // The outline and "Subir ao pai" depend on where the chosen element is.
                  if (inspectMode && (frozen || selectedElement || inspectPending)) return;
                  if (inspectMode) setHoveredElement(null);
                  const point = pagePoint(
                    e.currentTarget.getBoundingClientRect(),
                    frame,
                    e.clientX,
                    e.clientY,
                  );
                  void send({
                    kind: "mouse",
                    event: "mouseWheel",
                    ...point,
                    deltaX: e.deltaX,
                    deltaY: e.deltaY,
                  });
                }}
                onKeyDown={keyboard}
                onKeyUp={keyboard}
                onPaste={(e) => {
                  e.preventDefault();
                  if (inspectMode) return;
                  void send({ kind: "insert", text: e.clipboardData.getData("text/plain") });
                }}
              />
              {inspectMode && stageBox && overlayBox && activeOverlayElement && (
                <div
                  className="pointer-events-none absolute"
                  aria-hidden="true"
                  style={{
                    left: stageBox.left,
                    top: stageBox.top,
                    width: stageBox.width,
                    height: stageBox.height,
                  }}
                >
                  <div
                    className={
                      selectedElement
                        ? "agent-inspect-box agent-inspect-box-locked"
                        : "agent-inspect-box"
                    }
                    style={{
                      left: `${overlayBox.leftPct}%`,
                      top: `${overlayBox.topPct}%`,
                      width: `${overlayBox.widthPct}%`,
                      height: `${overlayBox.heightPct}%`,
                    }}
                  >
                    <span
                      className={
                        overlayBox.topPct < 10
                          ? "agent-inspect-tag agent-inspect-tag-inside"
                          : "agent-inspect-tag"
                      }
                    >
                      {formatElementLabel(activeOverlayElement)} ·{" "}
                      {Math.round(activeOverlayElement.rect.width)}×
                      {Math.round(activeOverlayElement.rect.height)}
                    </span>
                  </div>
                </div>
              )}
            </div>
            {wrongSize && (
              <div className="agent-bar border-t border-line">
                {selection ? (
                  <>
                    A medição 1:1 requer o tamanho da seleção.
                    <button disabled={pending || resizeBlocked} className="ml-auto" onClick={() => {
                      setViewport("frame");
                      void send({ kind: "resize", width: selection[0], height: selection[1] });
                    }}>Usar {selection.join(" × ")}</button>
                  </>
                ) : "Para medir em 1:1, selecione uma camada visível de até 3840 × 2160 px."}
              </div>
            )}
            <div className="agent-bar border-t border-line">
              <span className="min-w-0 truncate">
                {frame.width} × {frame.height} ·{" "}
                {browser.devtools
                  ? session.devtoolsAttached
                    ? "DevTools MCP enviado à sessão"
                    : "DevTools MCP configurado"
                  : "Chrome isolado"}
              </span>
              {!browser.devtools && localAgent && (
                <button
                  type="button"
                  className="shrink-0"
                  disabled={pending || busy}
                  onClick={() => void shareOpenBrowser()}
                  title={
                    busy
                      ? "Aguarde o agente concluir para conectar o Chrome DevTools MCP"
                      : "Conectar o Chrome DevTools MCP a esta aba (encerra a sessão atual de Tarefas)"
                  }
                >
                  <Link2 />
                  Compartilhar com o agente
                </button>
              )}
              {node && attached && (
                <button
                  disabled={pending || compareBlocked}
                  className="ml-auto shrink-0"
                  title={
                    compareBlocked
                      ? "Aguarde o agente concluir para comparar com o Figma"
                      : undefined
                  }
                  onClick={compare}
                >
                  {pending ? <LoaderCircle className="animate-spin" /> : <Layers2 />}
                  Comparar com Figma
                </button>
              )}
              {browser.devtools && (
                <button
                  type="button"
                  // It keeps to the right also without the comparison beside it.
                  className={`${inspectMode ? "" : "primary "}${node && attached ? "" : "ml-auto "}shrink-0`}
                  aria-pressed={inspectMode}
                  disabled={busy || pending || wrongSize}
                  onClick={() => {
                    if (inspectMode) exitInspectMode();
                    else {
                      setError("");
                      setInspectMode(true);
                    }
                  }}
                >
                  <ScanEye />
                  Inspecionar e corrigir
                </button>
              )}
            </div>
          </>
        )
      ) : (
        <div className="braid-canvas-grid braid-scroll flex min-h-0 flex-1 overflow-y-auto">
          <div className="m-auto max-w-[390px] px-6 py-4 text-body">
            <Globe className="mb-4 text-accent" size={34} strokeWidth={1.5} />
            <h2 className="text-ink">{withoutApp ? "Nenhum app para abrir" : "Abra o site do projeto"}</h2>
            <p className="mt-2">{nextStep()}</p>
            {!devServer.selectedTarget && reason && <div className="mt-2 text-xs">{reason}</div>}
            {devServer.selectedTarget && (
              // Each state has its own `key` and leaves the focus on the card. Otherwise React would
              // turn the button just pressed into the one that undoes it, and a second Enter would act.
              <div ref={card} tabIndex={-1} className="mt-4 rounded-xl border border-line bg-panel p-3.5 text-xs">
                {status === "running" && serverUrl ? (
                  <div key="running" className="space-y-2.5">
                    <div className="flex items-center gap-2 font-medium text-ink">
                      <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
                      <span className="truncate">
                        {devServer.selectedTarget.frameworkLabel} {devServer.snapshot.external ? "externo conectado em" : "pronto em"}{" "}
                        <code className="font-mono">{serverUrl}</code>
                      </span>
                    </div>
                    {reason}
                    {attachedElsewhere && (
                      <p id="attached-elsewhere" className="text-warning">
                        O agente está conectado a outra aba. Abrir aqui encerra essa sessão.
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="primary"
                        disabled={pending || openBlocked}
                        aria-describedby={attachedElsewhere ? "attached-elsewhere" : undefined}
                        onClick={() => void open(serverUrl)}
                      >
                        <Globe size={14} aria-hidden="true" />
                        {forceIsolated ? "Abrir em modo isolado" : "Abrir no App"}
                      </button>
                      <button
                        type="button"
                        onClick={() => devServer.setLogsOpen(true)}
                      >
                        <Terminal size={14} aria-hidden="true" />
                        Ver saída
                      </button>
                    </div>
                  </div>
                ) : status === "running" ? (
                  <div key="output" className="space-y-2.5">
                    {reason}
                    <button type="button" className="primary" onClick={() => devServer.setLogsOpen(true)}>
                      <Terminal size={14} aria-hidden="true" />
                      Ver saída
                    </button>
                  </div>
                ) : isPreparing(status) ? (
                  <div key="preparing" className="flex flex-wrap items-center gap-2">
                    <span className="flex items-center gap-2 font-medium text-ink">
                      <LoaderCircle size={14} className="animate-spin text-accent" aria-hidden="true" />
                      {formatPreparingLabel(status, devServer.selectedTarget)}
                    </span>
                    <button
                      type="button"
                      className="ml-auto"
                      onClick={() => devServer.setLogsOpen(true)}
                    >
                      <Terminal size={14} aria-hidden="true" />
                      Ver saída
                    </button>
                    <button
                      type="button"
                      disabled={devServer.pending}
                      onClick={() => {
                        card.current?.focus();
                        void devServer.stop();
                      }}
                    >
                      <Square size={12} fill="currentColor" aria-hidden="true" />
                      {status === "installing" ? "Cancelar instalação" : "Parar"}
                    </button>
                  </div>
                ) : requested ? (
                  <div key="requested" className="flex flex-wrap items-center gap-2">
                    <span className="flex items-center gap-2 font-medium text-ink">
                      <LoaderCircle size={14} className="animate-spin text-accent" aria-hidden="true" />
                      {runner.phase === "waiting-agent" ? runLabel : "Verificando o projeto…"}
                    </span>
                    <button
                      type="button"
                      className="ml-auto"
                      onClick={() => {
                        card.current?.focus();
                        runner.cancel();
                      }}
                    >
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <div key="idle" className="flex flex-wrap items-center gap-2">
                    {reason}
                    {status === "available" && devServer.snapshot.candidates.map(({ id, url }) => url && (
                      <button
                        key={id}
                        type="button"
                        disabled={devServer.pending || runner.active}
                        onClick={() => {
                          card.current?.focus();
                          runner.connect(id);
                        }}
                      >
                        <Plug size={14} aria-hidden="true" />
                        Conectar e abrir {url}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="primary"
                      disabled={status === "available" ? devServer.pending : runner.blocked || runner.active}
                      onClick={() => {
                        if (status === "available") devServer.requestStart();
                        else {
                          card.current?.focus();
                          runner.run({ forceInstall: runner.suggestInstall });
                        }
                      }}
                    >
                      <Play size={13} fill="currentColor" aria-hidden="true" />
                      {status === "available" ? "Escolher como usar o Vite" : runLabel}
                    </button>
                    {devServer.snapshot.error && (
                      <button
                        type="button"
                        className="ml-auto"
                        onClick={() => devServer.setLogsOpen(true)}
                      >
                        <Terminal size={14} aria-hidden="true" />
                        Ver saída
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {localAgent ? (
              <>
                <label className="mt-5 flex items-center gap-2 font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={share}
                    disabled={pending || busy}
                    onChange={(e) => chooseSharing(e.target.checked)}
                  />
                  Compartilhar com o agente de Tarefas
                </label>
                {openBlocked ? (
                  <p className="mt-2 text-xs leading-relaxed text-warning" role="status">
                    Aguarde o agente concluir para abrir um novo navegador enquanto a sessão usa o
                    Chrome DevTools MCP.
                  </p>
                ) : forceIsolated ? (
                  <p className="mt-2 text-xs leading-relaxed text-body" role="status">
                    Agente em execução: o navegador abrirá em <strong>modo isolado</strong> para não
                    interromper o pedido atual. Quando o agente terminar, você poderá clicar em{" "}
                    <strong>Compartilhar com o agente</strong> sem recarregar a página.
                  </p>
                ) : share && (
                  <p className="mt-2 text-xs leading-relaxed text-muted">
                    O Chrome DevTools MCP pode ler e controlar esta página, inclusive console e rede.
                    Evite dados sensíveis. O Braid confere os arquivos do projeto antes de salvar a
                    prévia em <code>.braid</code>. Só rolar a página ou reproduzir animações não gera uma versão.
                    Com a seleção anexada em 1×, o agente recebe as diferenças visuais por camada.
                    {session.connected && (
                      <strong className="mt-2 block text-warning">
                        Ao abrir, a sessão atual de Tarefas é encerrada. O chat fica visível, mas o agente se
                        reconecta sem o contexto anterior no próximo pedido.
                      </strong>
                    )}
                  </p>
                )}
              </>
            ) : (
              <p className="mt-4 text-xs text-muted">
                Para usar o Chrome DevTools MCP, conecte um agente local fora do simulador.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
