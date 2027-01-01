import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { inspectVariants, restoreValues, screensOf, setMode, setVariable, type Playback, type PlaybackEntry } from "../lib/prototype";
import { inspectState, parseValue, type InspectedCollection } from "../lib/prototypeState";
import type { FigNode, ParsedFigDocument } from "../types";
import { DraftField } from "./DraftField";

type Variable = InspectedCollection["variables"][number];

const shown = (value: Variable["value"]) =>
  value === undefined ? "sem valor" : value === "" ? "vazio" : typeof value === "boolean" ? (value ? "verdadeiro" : "falso") : String(value);

/** What the playback holds in memory. Editing here never changes the document. */
export function StatePanel({ id, hidden, doc, state, screen, log, apply }: {
  id: string;
  /** It stays mounted while the controls are hidden, so only the button that opens it takes the focus. */
  hidden: boolean;
  doc: ParsedFigDocument;
  state: Playback;
  /** The screen or the overlay in front. Its modes decide the values. */
  screen: FigNode | null;
  log: PlaybackEntry[];
  apply: (change: (old: Playback) => Playback) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current!.focus(), []);
  const modes = screen?.activeModes;
  const collections = useMemo(() => inspectState(doc, state.local, modes), [doc, state.local, modes]);
  const variants = useMemo(() => inspectVariants(doc, state), [doc, state.current, state.overlays, state.variants, state.local]);
  const nameOf = (screenId: string) => screensOf(doc).find((item) => item.id === screenId)?.name ?? "Tela excluída";
  return (
    <aside ref={panel} id={id} hidden={hidden} aria-label="Estado da reprodução" tabIndex={-1}
      className="braid-scroll absolute inset-y-0 left-full ml-6 w-80 divide-y divide-line overflow-auto rounded-xl border border-line bg-panel text-xs text-body outline-none">
      <header className="flex items-center justify-between gap-2 py-2 pr-2 pl-3">
        <h3 className="text-sm font-semibold text-ink">Estado</h3>
        <button type="button" disabled={!state.local}
          onClick={() => {
            // The button turns off, and without the focus here the next Escape would close the whole player.
            panel.current!.focus();
            apply((old) => restoreValues(old, doc));
          }}
          className="flex h-7 items-center gap-1.5 rounded-md px-2 font-medium hover:bg-hover hover:text-ink disabled:hover:bg-transparent">
          <RotateCcw size={13} aria-hidden="true" /> Restaurar valores
        </button>
      </header>
      {collections.length === 0 && <p className="p-3 text-muted">Este arquivo não tem variáveis.</p>}
      {collections.map((collection) => (
        <Collection key={collection.id || collection.name} collection={collection}
          onMode={(mode) => apply((old) => setMode(old, doc, collection.id, mode))}
          onSet={(variable, value) => apply((old) => setVariable(old, doc, variable, value, modes))} />
      ))}
      <List title="Variantes trocadas" empty="Nenhuma." items={variants.map((item) => <>
        <span className="font-medium text-ink">{item.name}</span> · {item.variant}
        {item.problem && <span className="block text-warning">{item.problem} A instância continua com esta.</span>}
      </>)} />
      <List title="Overlays abertos" empty="Nenhum." items={state.overlays.map((item) => nameOf(item.screenId)).reverse()} />
      <List title="Ações recentes" empty="Nenhuma." items={[...log].reverse().map((entry) => <>
        <span className="font-medium text-ink">{entry.layer}</span> · {entry.action}
        {entry.reason && <span className="block text-danger">Cancelada. {entry.reason}</span>}
      </>)} />
    </aside>
  );
}

function List({ title, empty, items }: { title: string; empty: string; items: ReactNode[] }) {
  return (
    <section className="space-y-1.5 p-3">
      <h4 className="font-semibold text-ink">{title}</h4>
      {items.length > 0 ? <ul aria-label={title} className="space-y-1.5">{items.map((item, index) => <li key={index} className="break-words">{item}</li>)}</ul>
        : <p className="text-muted">{empty}</p>}
    </section>
  );
}

function Collection({ collection, onMode, onSet }: {
  collection: InspectedCollection;
  onMode: (mode: string) => void;
  onSet: (id: string, value: Variable["value"]) => void;
}) {
  // A library can have hundreds of tokens, which rarely matter to a prototype.
  const [open, setOpen] = useState(collection.local);
  const { name, modes, mode, variables } = collection;
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer p-3 font-semibold text-ink">
        {name || "Sem coleção"} <span className="font-normal text-muted">({variables.length})</span>
      </summary>
      {open && (
        <div className="space-y-2 px-3 pb-3">
          {modes.length > 1 && (
            <label className="flex items-center justify-between gap-2">
              Modo
              <select value={mode} aria-label={`Modo de ${name}`} onChange={(event) => onMode(event.target.value)}
                className="h-7 w-36 rounded-md border border-line bg-workspace px-2 text-xs text-ink">
                {modes.map((item) => <option key={item.modeId} value={item.modeId}>{item.name}</option>)}
              </select>
            </label>
          )}
          <ul aria-label={`Variáveis de ${name}`} className="space-y-2">
            {variables.map((variable) => (
              <li key={variable.id}>
                <div className="flex min-h-7 items-center justify-between gap-2">
                  <span className="min-w-0 truncate" title={variable.name}>{variable.name}</span>
                  <Value variable={variable} onSet={(value) => onSet(variable.id, value)} />
                </div>
                {variable.changed && (
                  <div className="flex items-center justify-between gap-2 text-muted">
                    <span className="min-w-0 truncate">Inicial: {shown(variable.initial)}</span>
                    <button type="button" aria-label={`Restaurar ${variable.name}`}
                      onClick={(event) => {
                        // This button goes away with the change.
                        event.currentTarget.closest("li")!.querySelector("input")!.focus();
                        onSet(variable.id, undefined);
                      }}
                      className="shrink-0 rounded-md px-1.5 py-0.5 font-medium text-body hover:bg-hover hover:text-ink">Restaurar</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

function Value({ variable: { name, type, value }, onSet }: { variable: Variable; onSet: (value: Variable["value"]) => void }) {
  if (type === "BOOLEAN") return <input type="checkbox" aria-label={name} checked={value === true} onChange={(event) => onSet(event.target.checked)} />;
  return (
    <span className="flex w-36 shrink-0 items-center gap-1.5">
      {type === "COLOR" && <span aria-hidden="true" className="size-4 shrink-0 rounded border border-edge" style={{ backgroundColor: String(value ?? "") }} />}
      <DraftField aria-label={name} type={type === "FLOAT" ? "number" : "text"} step="any" className="w-full"
        placeholder={value === undefined ? "Sem valor" : undefined} title={type === "COLOR" ? "#RRGGBB ou #RRGGBBAA" : undefined}
        value={typeof value === "boolean" ? undefined : value} parse={(text) => parseValue(type, text)} onCommit={onSet} />
    </span>
  );
}
