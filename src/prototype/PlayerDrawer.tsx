import { useEffect, useId, useRef } from "react";
import type { Flow } from "../lib/prototype";
import type { FigNode } from "../types";

const item = "block w-full rounded-md px-2 py-1.5 text-left text-xs text-body hover:bg-hover hover:text-ink aria-[current=true]:bg-selected aria-[current=true]:text-ink";

/** Index of the presentation. Every choice starts the playback again from that screen. */
export function PlayerDrawer({ id, hidden, flows, screens, origin, current, onStart }: {
  id: string;
  /** It stays mounted while the controls are hidden, so only the button that opens it takes the focus. */
  hidden: boolean;
  flows: Flow[];
  /** Visible screens of the page being played. */
  screens: FigNode[];
  origin: string;
  current: string;
  onStart: (screenId: string) => void;
}) {
  const drawer = useRef<HTMLElement>(null);
  const label = useId();
  useEffect(() => {
    const target = drawer.current!.querySelector<HTMLElement>("[aria-current=true]") ?? drawer.current!.querySelector("button");
    (target ?? drawer.current!).focus();
  }, []);
  const list = (name: string, entries: Flow[], active: string) => entries.length > 0 && (
    <section className="p-2">
      <h3 id={label + name} className="px-2 pb-1 text-xs font-semibold text-muted">{name}</h3>
      <ul aria-labelledby={label + name}>
        {entries.map((entry) => (
          <li key={entry.screenId}>
            <button type="button" className={item} aria-current={entry.screenId === active} onClick={() => onStart(entry.screenId)}>
              <span className="block truncate font-medium" title={entry.name}>{entry.name}</span>
              {entry.description && <span className="mt-0.5 block break-words whitespace-pre-line text-muted">{entry.description}</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <nav ref={drawer} id={id} hidden={hidden} aria-label="Fluxos e telas" tabIndex={-1}
      className="braid-scroll absolute inset-y-0 right-full mr-6 w-64 divide-y divide-line overflow-auto rounded-xl border border-line bg-panel outline-none">
      {list("Fluxos", flows, origin)}
      {list("Telas", screens.map((screen) => ({ screenId: screen.id, name: screen.name })), current)}
    </nav>
  );
}
