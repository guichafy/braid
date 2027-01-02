import { useEffect, useRef, useState, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

const minimum = 350;

interface Props {
  visible: boolean;
  collapsed: boolean;
  onCollapsed: (collapsed: boolean) => void;
  /** What is in it now, for the names of the buttons. */
  content: "conversa" | "conflitos" | "tarefas";
  /** Receives the button that collapses, to be shown in the header of what is in it. */
  children: (collapseButton: ReactNode) => ReactNode;
}

export function CodeSidebar({ visible, collapsed, onCollapsed, content, children }: Props) {
  const [viewport, setViewport] = useState(window.innerWidth);
  const [preferred, setPreferred] = useState<number>();
  // Keep room for the repository tree and file viewer at the minimum window size.
  const maximum = Math.max(minimum, Math.min(600, viewport - 750));
  const clamp = (value: number) => Math.max(minimum, Math.min(value, maximum));
  const width = clamp(preferred ?? Math.round(viewport * 0.32));
  const collapseRef = useRef<HTMLButtonElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  // Focus follows the person's click. A request that reopens the panel moves it only when it was
  // on the button that goes away with the rail.
  const clicked = useRef(false);
  const onExpand = useRef(false);
  const toggle = (next: boolean) => {
    clicked.current = true;
    onCollapsed(next);
  };

  useEffect(() => {
    const orphaned = !collapsed && onExpand.current;
    if (!collapsed) onExpand.current = false;
    if (!clicked.current && !orphaned) return;
    clicked.current = false;
    (collapsed ? expandRef : collapseRef).current?.focus();
  }, [collapsed]);

  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  return (
    <aside
      aria-label="Assistente de implementação"
      className={visible ? "relative row-span-2 flex min-h-0 shrink-0 border-r border-line" : "hidden"}
      style={{ width: collapsed ? undefined : width }}
    >
      {collapsed && (
        <div className="flex flex-col bg-panel p-1.5">
          <button
            ref={expandRef}
            type="button"
            className="grid size-8 place-items-center rounded-md text-muted hover:bg-hover hover:text-ink"
            aria-label={`Mostrar ${content}`}
            title={`Mostrar ${content}`}
            onFocus={() => { onExpand.current = true; }}
            onBlur={event => { if (event.relatedTarget) onExpand.current = false; }}
            onClick={() => toggle(false)}
          >
            <PanelLeftOpen size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {/* Only hidden: the draft, the scroll and a running answer stay. */}
      <div className={collapsed ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col [&>.agent-root]:flex-1"}>
        {children(
          <button ref={collapseRef} type="button" aria-label={`Recolher ${content}`} title={`Recolher ${content}`} onClick={() => toggle(true)}>
            <PanelLeftClose />
          </button>,
        )}
      </div>
      {!collapsed && maximum > minimum && (
        <div
          className="agent-divider"
          role="separator"
          aria-label="Largura do agente"
          aria-orientation="vertical"
          aria-valuemin={minimum}
          aria-valuemax={maximum}
          aria-valuenow={width}
          title="Arraste para redimensionar ou clique duas vezes para restaurar"
          tabIndex={0}
          onDoubleClick={() => setPreferred(undefined)}
          onPointerDown={(event) => {
            if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const left = event.currentTarget.parentElement!.getBoundingClientRect().left;
            setPreferred(clamp(event.clientX - left));
          }}
          onKeyDown={(event) => {
            switch (event.key) {
              case "ArrowLeft": setPreferred(clamp(width - 16)); break;
              case "ArrowRight": setPreferred(clamp(width + 16)); break;
              case "Home": setPreferred(minimum); break;
              case "End": setPreferred(maximum); break;
              case "Enter": setPreferred(undefined); break;
              default: return;
            }
            event.preventDefault();
          }}
        />
      )}
    </aside>
  );
}
