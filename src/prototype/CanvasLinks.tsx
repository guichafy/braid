import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Play, Plus } from "lucide-react";
import { ZOOM_SETTLE } from "../canvas/tiles";
import { buildFrameGeometryIndex } from "../lib/figmaGeometry";
import { NAVIGATE, OVERLAY, SCROLL_TO, SWAP, SWAP_OVERLAY, actionName, flowsOf, framesIn, isEditable, targetsOf } from "../lib/prototype";
import { connect, curveOf, edgesOf, endsFor, type Box, type Edge, type Point } from "../lib/prototypeEdges";
import type { EditorOp, FigNode, ParsedFigDocument } from "../types";

/** What the app gives to the Canvas in **Protótipo**. */
export interface CanvasPrototype {
  doc: ParsedFigDocument;
  onPlayFlow: (screenId: string) => void;
  onOpenScreen: (screenId: string) => void;
}

interface CanvasLinksProps extends CanvasPrototype {
  /** What the Canvas draws now: one screen, or a section with its screens. */
  root: FigNode;
  pan: Point;
  zoom: number;
  width: number;
  height: number;
  selectedId: string | null;
  hoveredId: string | null;
  /** Only the selection tool starts a connection or uses a button. The others work over them. */
  editable: boolean;
  /** A layer is moving, and the document does not have its new place yet. */
  moving: boolean;
  onDispatchOps: (label: string, ops: EditorOp[]) => Promise<string | null>;
}

interface Drag {
  /** Another edit makes a new page, and can take away the layer or the destination. The gesture ends with the old one. */
  page: FigNode;
  pointerId: number;
  layer: FigNode;
  /** The edge whose end is moving. Without it, the connection is new. */
  edge?: Edge;
  targets: FigNode[];
  /** Where the pointer went down, in the window. */
  origin: Point;
  /** The same place in the Canvas, which stays while the wheel moves the page. */
  start: Point;
  pointer: Point;
}

const MAX_EDGES = 200;
/** Less than this is a click. */
const DRAG_START = 4;
const HANDLE = 20;
/** The widest badge (`max-w-40`), and the room that the size of the selection takes below it. */
const BADGE = 160;
const SIZE_LABEL = { width: 100, height: 24 };

/** Each kind has its own shape at the end, besides the color. The tip is at 0,0 and points to the right. */
const MARKS: Record<string, { d: string; hollow?: boolean }> = {
  [NAVIGATE]: { d: "M1 0L-9 -5.5V5.5Z" },
  [OVERLAY]: { d: "M0 -5.5H-11V5.5H0Z", hollow: true },
  [SWAP_OVERLAY]: { d: "M0 -5.5H-11V5.5H0Z", hollow: true },
  [SCROLL_TO]: { d: "M-11 -5L-6 0L-11 5M-5 -5L0 0L-5 5" },
  [SWAP]: { d: "M0 0L-6 -6L-12 0L-6 6Z", hollow: true },
  broken: { d: "M-5 -5L5 5M-5 5L5 -5" },
};

const scale = (box: Box, zoom: number): Box => ({ x: box.x * zoom, y: box.y * zoom, right: box.right * zoom, bottom: box.bottom * zoom });
const holds = (box: Box, { x, y }: Point) => x >= box.x && x <= box.right && y >= box.y && y <= box.bottom;
const touches = (a: Box, b: Box) => a.right >= b.x && a.x <= b.right && a.bottom >= b.y && a.y <= b.bottom;
const pathOf = ([a, b, c, d]: Point[]) => `M${a.x} ${a.y}C${b.x} ${b.y} ${c.x} ${c.y} ${d.x} ${d.y}`;

/**
 * The links and flows of the page over the Canvas. It never goes through a renderer, so the Canvas, the exports and the
 * 1x comparison stay the same. The panel does everything here with the keyboard.
 */
export function CanvasLinks({ doc, root, pan, zoom, width, height, selectedId, hoveredId, editable, moving, onDispatchOps, onPlayFlow, onOpenScreen }: CanvasLinksProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [held, setDrag] = useState<Drag | null>(null);
  const page = doc.pages.find((item) => item.children.some((child) => child.id === root.id));
  const scene = useMemo(() => {
    if (!page) return null;
    const index = buildFrameGeometryIndex(page);
    return { index, edges: edgesOf(page, index), screens: framesIn(page).flatMap((item) => index.boundsById.get(item.id) ?? []), flows: flowsOf({ pages: [page] }) };
  }, [page]);
  // As in the tiles of the Canvas, the lines are only drawn again when the zoom stops. Until then they stretch.
  const [settled, setSettled] = useState(zoom);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(zoom), ZOOM_SETTLE);
    return () => window.clearTimeout(timer);
  }, [zoom]);
  const curves = useMemo(() => scene?.edges.map((edge) => {
    const points = curveOf(scale(edge.from, settled), edge.to && scale(edge.to, settled), edge.lane);
    const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
    return { edge, points, box: { x: Math.min(...xs), y: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) } };
  }) ?? [], [scene, settled]);
  const { chosen, active } = useMemo(() => {
    const inside = (id: string | null) => (scene && id ? scene.edges.filter((edge) => scene.index.pathById.get(edge.from.id)!.some((item) => item.id === id)) : []);
    const chosen = new Set(inside(selectedId));
    // The pointer is always over the screen, so only its layers count.
    return { chosen, active: new Set([...chosen, ...inside(hoveredId === root.id ? null : hoveredId)]) };
  }, [scene, selectedId, hoveredId, root.id]);

  const drag = held && held.page === page ? held : null;
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) return;
    const cancel = () => setDrag(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", cancel);
    };
  }, [dragging]);

  const place = scene?.index.boundsById.get(root.id);
  if (!page || !scene || !place || moving) return null;
  const { index, screens, flows } = scene;
  const boxOf = (id: string) => { const bounds = index.boundsById.get(id); return bounds && scale(bounds, zoom); };
  // From here on, positions are in pixels from the corner of the page.
  const left = pan.x - place.x * zoom;
  const top = pan.y - place.y * zoom;
  const view = { x: -left, y: -top, right: width - left, bottom: height - top };

  const gesture = (current: Drag, pointer: Point) => {
    const x = pointer.x - current.origin.x;
    const y = pointer.y - current.origin.y;
    const at = { x: current.start.x + x - left, y: current.start.y + y - top };
    // The last one is on top.
    const target = Math.hypot(x, y) < DRAG_START ? undefined
      : [...current.targets].reverse().find((item) => { const box = boxOf(item.id); return box && holds(box, at); });
    return { at, target };
  };
  const begin = (event: React.PointerEvent, at: Point, layer: FigNode, targets: FigNode[], edge?: Edge) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    // In WebKit, the gesture would also select the text of the panels it goes over.
    event.preventDefault();
    // The handle can leave the view with the wheel. The layer stays.
    layerRef.current!.setPointerCapture(event.pointerId);
    const origin = { x: event.clientX, y: event.clientY };
    setDrag({ page, pointerId: event.pointerId, layer, edge, targets, origin, start: { x: at.x + left, y: at.y + top }, pointer: origin });
  };
  // Another finger is not part of the gesture.
  const cancel = (event: React.PointerEvent) => { if (event.pointerId === drag?.pointerId) setDrag(null); };
  const drop = (event: React.PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { target } = gesture(drag, { x: event.clientX, y: event.clientY });
    setDrag(null);
    if (!target || target.id === drag.edge?.action.destinationId) return;
    void onDispatchOps(drag.edge ? "Editar ligação" : "Adicionar ligação",
      [{ op: "update_node", nodeId: drag.layer.id, patch: { interactions: connect(drag.layer, target.id, drag.edge) } }]);
  };

  const stretch = zoom / settled;
  const seen = scale(view, 1 / stretch);
  const visible = curves.filter(({ edge, box }) => edge !== drag?.edge && touches(box, seen));
  // The ones of the selection are the first to stay and the last to be drawn, over the others.
  const drawn = [...visible.filter(({ edge }) => active.has(edge)), ...visible.filter(({ edge }) => !active.has(edge))]
    .slice(0, MAX_EDGES).sort((a, b) => Number(active.has(a.edge)) - Number(active.has(b.edge)));
  const selected = selectedId ? index.boundsById.get(selectedId) : undefined;
  const ownScreen = selected && index.pathById.get(selected.id)!.find((item) => screens.some((screen) => screen.id === item.id));
  const targets = ownScreen ? targetsOf(doc, ownScreen.id) : [];
  const from = selected && scale(selected, zoom);
  // The panel does not change every link, and neither does the Canvas.
  const ends = editable && !drag ? drawn.filter(({ edge }) => chosen.has(edge) && isEditable(edge.link))
    .map(({ edge, points: [, , , end] }) => ({ edge, at: { x: end.x * stretch, y: end.y * stretch } })) : [];
  const start = from && { x: from.right + HANDLE, y: (from.y + from.bottom) / 2 };
  // A screen can be so close that the end of a link is in the same place.
  while (start && ends.some(({ at }) => Math.hypot(at.x - start.x, at.y - start.y) < HANDLE)) start.y += HANDLE;
  const draft = drag && gesture(drag, drag.pointer);
  const target = draft?.target && boxOf(draft.target.id);
  const isOpen = (id: string) => index.pathById.get(id)!.some((item) => item.id === root.id);
  /** What the Canvas draws, with the size of the selection. A badge or a name never covers it. */
  const areaOf = (bounds: Box) => {
    const box = scale(bounds, zoom);
    const middle = (box.x + box.right) / 2;
    return { x: Math.min(box.x, middle - SIZE_LABEL.width / 2), y: box.y, right: Math.max(box.right, middle + SIZE_LABEL.width / 2), bottom: box.bottom + SIZE_LABEL.height };
  };
  const open = screens.filter((screen) => isOpen(screen.id)).map(areaOf);
  const around = [areaOf(place), ...open];
  const press = editable ? "pointer-events-auto" : "";
  // The middle button moves the Canvas from anywhere.
  const onPress = (event: React.PointerEvent) => { if (event.button === 0) event.stopPropagation(); };

  return (
    <div ref={layerRef} data-prototype-links="" className="absolute inset-0"
      onPointerMove={(event) => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        event.stopPropagation();
        setDrag({ ...drag, pointer: { x: event.clientX, y: event.clientY } });
      }}
      onPointerUp={drop} onPointerCancel={cancel} onLostPointerCapture={cancel}>
      {/* Before the badges and the names, which stay over the lines. */}
      <svg aria-hidden="true" className="absolute inset-0 h-full w-full">
        <g transform={`translate(${left} ${top}) scale(${stretch})`}>
          {drawn.map(({ edge, points }) => <EdgeLine key={edge.key} edge={edge} points={points} active={active.has(edge)} />)}
        </g>
        <g transform={`translate(${left} ${top})`}>
          {draft && (
            <path data-draft="" fill="none" strokeWidth={2} className="stroke-accent"
              d={pathOf(curveOf(boxOf(drag.layer.id)!, target ?? { x: draft.at.x, y: draft.at.y, right: draft.at.x, bottom: draft.at.y }))} />
          )}
          {target && (
            <rect data-target={draft!.target!.id} x={target.x} y={target.y} width={target.right - target.x} height={target.bottom - target.y}
              strokeWidth={2} className="fill-accent/10 stroke-accent" />
          )}
        </g>
      </svg>

      {screens.map((screen) => {
        const box = scale(screen, zoom);
        const flow = flows.find((item) => item.screenId === screen.id);
        const drawnByCanvas = isOpen(screen.id);
        // The flow and the name are above the screen. Where they would cover an open one, they go into the outline.
        const tall = flow ? 42 : 22;
        if (!touches({ ...box, y: box.y - tall }, view)) return null;
        const right = flow ? Math.max(box.right, box.x + BADGE) : box.right;
        const head = [-tall, ...(drawnByCanvas ? [] : [4, 4 + SIZE_LABEL.height])].find((top) => !(drawnByCanvas ? open : around).some((area) =>
          touches(area, { x: box.x, y: box.y + top, right, bottom: box.y + top + tall - 4 })));
        return (
          <div key={screen.id} data-screen-outline={screen.id}
            style={{ left: left + box.x, top: top + box.y, width: box.right - box.x, height: box.bottom - box.y }}
            className={`absolute rounded-sm ${drawnByCanvas ? "" : "border border-dashed border-muted/70"}`}>
            {/* **Layers** opens every screen with the keyboard, so the name is not a stop of **Tab**. */}
            {!drawnByCanvas && head !== undefined && (
              <button type="button" tabIndex={-1} title="Abrir esta tela no Canvas" aria-label={`Abrir a tela ${screen.node.name}`}
                onPointerDown={onPress} onClick={() => onOpenScreen(screen.id)} style={{ top: head + tall - 22 }}
                className={`${press} absolute left-0 max-w-full truncate rounded px-1 py-0.5 text-[11px] font-medium text-muted hover:text-body`}>
                {screen.node.name}
              </button>
            )}
            {flow && head !== undefined && (
              <button type="button" title={`Reproduzir fluxo ${flow.name}`} aria-label={`Reproduzir fluxo ${flow.name}`}
                onPointerDown={onPress} onClick={() => onPlayFlow(screen.id)} style={{ top: head }}
                className={`${press} absolute left-0 flex h-[18px] max-w-40 items-center gap-1 rounded-full bg-action px-2 text-[10px] font-medium text-white hover:bg-action-hover`}>
                <Play size={9} className="shrink-0 fill-current" aria-hidden="true" />
                <span className="truncate">{flow.name}</span>
              </button>
            )}
          </div>
        );
      })}

      {ends.map(({ edge, at }) => (
        <Handle key={edge.key} at={at} left={left} top={top}
          label={`Destino da ligação de ${edge.layer.name}: ${edge.to?.node.name ?? "não encontrado"}`}
          title="Arraste para mudar o destino" className="border-accent/50 bg-transparent hover:border-accent hover:bg-accent/20"
          onStart={(event) => begin(event, at, edge.layer, endsFor(doc, edge), edge)} />
      ))}
      {editable && !drag && selected && start && targets.length > 0 && (
        <Handle at={start} left={left} top={top} label="Criar ligação: arraste até outra tela" title="Arraste até outra tela para criar uma ligação"
          className="border-panel bg-action text-white shadow-control hover:bg-action-hover"
          onStart={(event) => begin(event, start, selected.node, targets)}>
          <Plus size={12} strokeWidth={3} aria-hidden="true" />
        </Handle>
      )}
      {visible.length > MAX_EDGES && (
        <p className="absolute top-2 right-2 max-w-60 rounded-md border border-line bg-panel px-2 py-1 text-[11px] text-body shadow-control">
          Mostrando {MAX_EDGES} de {visible.length} ligações. Selecione uma camada para ver as dela ou aproxime o Canvas.
        </p>
      )}
    </div>
  );
}

/** Only for the pointer. The panel is the way with the keyboard, so the handle is not a stop of **Tab**. */
function Handle({ at, left, top, label, title, className, onStart, children }: {
  at: Point; left: number; top: number; label: string; title: string; className: string; onStart: (event: React.PointerEvent) => void;
  children?: React.ReactNode;
}) {
  return (
    <button type="button" tabIndex={-1} aria-label={label} title={title} onPointerDown={onStart}
      onDoubleClick={(event) => event.stopPropagation()}
      style={{ left: left + at.x - HANDLE / 2, top: top + at.y - HANDLE / 2, width: HANDLE, height: HANDLE }}
      className={`pointer-events-auto absolute flex touch-none items-center justify-center rounded-full border-2 enabled:cursor-grab ${className}`}>
      {children}
    </button>
  );
}

/** Moving the Canvas does not change these properties, so only the group around the lines does. */
const EdgeLine = memo(function EdgeLine({ edge, points, active }: { edge: Edge; points: Point[]; active: boolean }) {
  const kind = edge.broken ? "broken" : edge.action.action;
  const { d, hollow } = MARKS[kind];
  const [start, , before, end] = points;
  const angle = edge.broken ? 0 : Math.atan2(end.y - before.y, end.x - before.x) * 180 / Math.PI;
  const line = pathOf(points);
  const name = edge.to?.node.name;
  const verb = kind === NAVIGATE ? "Ir para" : actionName(edge.action.action);
  const [stroke, fill] = edge.broken ? ["stroke-danger", ""] : active ? ["stroke-accent", "fill-accent"]
    : ["stroke-muted/60 group-hover:stroke-accent", "fill-muted/60 group-hover:fill-accent"];
  return (
    <g data-edge={edge.layer.id} data-active={active ? "" : undefined} className="group" fill="none" strokeWidth={active ? 2 : 1.5}>
      <title>{`${edge.layer.name}. ${verb}${name ? ` ${name}` : ". Destino não encontrado"}${edge.link.inherited ? " (herdada do componente)" : ""}`}</title>
      {/* Easier to point at, and the gestures go up to the Canvas. In the selection, it also keeps the line visible over any design. */}
      <path d={line} strokeWidth={6} className={`[pointer-events:stroke] ${active ? "stroke-canvas/70" : "stroke-transparent"}`} />
      <path d={line} className={stroke} strokeDasharray={edge.link.inherited ? "6 4" : undefined} />
      <circle cx={start.x} cy={start.y} r={3} className={`${stroke} fill-panel`} />
      <path data-mark={kind} d={d} transform={`translate(${end.x} ${end.y}) rotate(${angle})`} strokeLinejoin="round"
        className={`${stroke} ${hollow ? "fill-panel" : kind === NAVIGATE ? fill : ""}`} />
    </g>
  );
});
