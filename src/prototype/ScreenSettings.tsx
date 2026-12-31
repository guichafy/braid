import type { FigNode, NodePatch } from "../types";
import { DraftInput, Labeled, field } from "./fields";

const POSITIONS: [NonNullable<FigNode["overlayPositionType"]>, string][] = [
  ["CENTER", "No centro"],
  ["TOP_LEFT", "Em cima, à esquerda"],
  ["TOP_CENTER", "Em cima, no centro"],
  ["TOP_RIGHT", "Em cima, à direita"],
  ["BOTTOM_LEFT", "Embaixo, à esquerda"],
  ["BOTTOM_CENTER", "Embaixo, no centro"],
  ["BOTTOM_RIGHT", "Embaixo, à direita"],
  ["MANUAL", "Perto da camada que abre"],
];
const DIRECTIONS: [NonNullable<FigNode["scrollDirection"]>, string][] = [
  ["NONE", "Não rola"], ["VERTICAL", "Vertical"], ["HORIZONTAL", "Horizontal"], ["BOTH", "Nas duas direções"],
];
const BEHAVIORS: [NonNullable<FigNode["scrollBehavior"]>, string][] = [
  ["SCROLLS", "Rola com o conteúdo"], ["FIXED_WHEN_CHILD_OF_SCROLLING_FRAME", "Fica fixa"], ["STICKY_SCROLLS", "Adere à borda ao chegar nela"],
];

/** Same background that Figma gives to a new overlay. */
const SHADE = { r: 0, g: 0, b: 0, a: 0.25 };

function Choice<T extends string>({ label, value, options, onChoose }: {
  label: string; value: T; options: [T, string][]; onChoose: (value: T) => void;
}) {
  return (
    <Labeled label={label}>
      <select className={field} value={value} onChange={(event) => onChoose(event.target.value as T)}>
        {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </Labeled>
  );
}

/** In Figma these settings belong to the screen that opens, and not to each link. */
export function OverlaySettings({ node, openers, onEdit, onSelectNode }: {
  node: FigNode;
  /** The layer of each link that opens this screen. */
  openers: FigNode[];
  onEdit: (change: NodePatch, coalesceKey?: string) => void;
  onSelectNode: (nodeId: string) => void;
}) {
  const appearance = node.overlayBackgroundAppearance;
  const color = appearance?.backgroundColor ?? SHADE;
  const paint = (backgroundColor: typeof color, key?: string) =>
    onEdit({ overlayBackgroundAppearance: { ...appearance, backgroundType: "SOLID_COLOR", backgroundColor } }, key);
  return (
    <section className="space-y-2 p-3.5" aria-label="Overlay">
      <h3 className="text-[11px] font-semibold text-body">Overlay</h3>
      <p className="leading-relaxed text-muted">
        {openers.length > 1 ? `A mudança vale para as ${openers.length} ligações que abrem esta tela, a partir destas camadas:`
          : "A mudança vale para a ligação que abre esta tela, a partir desta camada:"}
      </p>
      <ul className="max-h-28 overflow-y-auto">
        {openers.map((layer, index) => (
          <li key={index}>
            <button type="button" onClick={() => onSelectNode(layer.id)}
              className="w-full truncate rounded-md px-1.5 py-1 text-left text-body hover:bg-hover">{layer.name}</button>
          </li>
        ))}
      </ul>
      <Choice label="Posição" value={node.overlayPositionType ?? "CENTER"} options={POSITIONS}
        onChoose={(overlayPositionType) => onEdit({ overlayPositionType })} />
      <Choice label="Fundo" value={appearance?.backgroundType ?? "NONE"} options={[["NONE", "Sem fundo"], ["SOLID_COLOR", "Cor"]]}
        onChoose={(backgroundType) => backgroundType === "NONE"
          ? onEdit({ overlayBackgroundAppearance: { ...appearance, backgroundType } }) : paint(color)} />
      {appearance?.backgroundType === "SOLID_COLOR" && (
        <div className="grid grid-cols-2 gap-2">
          <Labeled label="Cor do fundo">
            <input type="color" className="h-7 w-full cursor-pointer rounded border border-edge bg-transparent p-0"
              value={"#" + [color.r, color.g, color.b].map((n) => Math.round(n * 255).toString(16).padStart(2, "0")).join("")}
              onChange={(event) => {
                const [r, g, b] = event.target.value.slice(1).match(/../g)!.map((pair) => parseInt(pair, 16) / 255);
                // The picker reports every color on the way, and they are a single step to undo.
                paint({ ...color, r, g, b }, `overlay:${node.id}`);
              }} />
          </Labeled>
          <Labeled label="Opacidade (%)">
            <DraftInput type="number" min={0} max={100} value={String(Math.round(color.a * 100))}
              onCommit={(value) => paint({ ...color, a: Number(value) / 100 })} />
          </Labeled>
        </div>
      )}
      <label className="flex items-center gap-2 text-body">
        <input type="checkbox" checked={node.overlayBackgroundInteraction === "CLOSE_ON_CLICK_OUTSIDE"}
          onChange={(event) => onEdit({ overlayBackgroundInteraction: event.target.checked ? "CLOSE_ON_CLICK_OUTSIDE" : "NONE" })} />
        Fechar ao clicar fora
      </label>
    </section>
  );
}

export function ScrollSettings({ node, screen, onEdit }: { node: FigNode; screen: FigNode; onEdit: (change: NodePatch) => void }) {
  const scrolls = ["FRAME", "SYMBOL", "INSTANCE"].includes(node.nodeType);
  return (
    <section className="space-y-2 p-3.5" aria-label="Rolagem">
      <h3 className="text-[11px] font-semibold text-body">Rolagem</h3>
      {scrolls && <Choice label="Direção" value={node.scrollDirection ?? "NONE"} options={DIRECTIONS}
        onChoose={(scrollDirection) => onEdit({ scrollDirection })} />}
      {node.id !== screen.id && <Choice label="Ao rolar" value={node.scrollBehavior ?? "SCROLLS"} options={BEHAVIORS}
        onChoose={(scrollBehavior) => onEdit({ scrollBehavior })} />}
    </section>
  );
}
