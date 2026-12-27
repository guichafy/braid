import { useEffect, useState } from "react";
import type { FigNode, Grid, GridTrack } from "../types";

const field = "mt-1 w-full min-w-0 rounded-md border border-line bg-workspace p-1.5 text-xs text-ink";
const empty: Grid = { columns: [], rows: [], columnGap: 0, rowGap: 0, columnSpan: 1, rowSpan: 1 };

export interface GridEdits {
  /** The grid of the document with the edits that still wait for an answer. */
  shown: (node: FigNode) => Grid;
  send: (node: FigNode, change: Partial<Grid>, dispatch: (grid: Grid) => Promise<unknown>) => Promise<void>;
}

/**
 * The backend replaces the whole grid, so an edit has to repeat the ones that still have no answer.
 * They live in the inspector, which stays open when the person selects another layer and comes back.
 * An answered edit leaves the list, accepted or not, and the field shows what the document has.
 */
export function useGridEdits(): GridEdits {
  const [edits, setEdits] = useState<{ key: string; change: Partial<Grid> }[]>([]);
  const keyOf = (node: FigNode) => `${node.docId}/${node.id}`;
  const merge = (node: FigNode, list: typeof edits): Grid =>
    list.reduce((grid, edit) => edit.key === keyOf(node) ? { ...grid, ...edit.change } : grid, node.grid ?? empty);
  return {
    shown: (node) => merge(node, edits),
    send: async (node, change, dispatch) => {
      const edit = { key: keyOf(node), change };
      setEdits((list) => [...list, edit]);
      try {
        await dispatch(merge(node, [...edits, edit]));
      } finally {
        setEdits((list) => list.filter((other) => other !== edit));
      }
    },
  };
}

function trackId() {
  const [session, local] = crypto.getRandomValues(new Uint32Array(2));
  return `${session || 2}:${local || 1}`;
}

export function initialGrid(node: FigNode, grid: Grid): Grid {
  const gap = Math.max(0, node.autoLayout?.spacing ?? 0);
  return {
    ...grid,
    columnGap: grid.columns.length ? grid.columnGap : gap,
    rowGap: grid.rows.length ? grid.rowGap : gap,
    columns: grid.columns.length ? grid.columns : [1, 2].map(() => ({ id: trackId(), kind: "FLEX", value: 1 })),
    rows: grid.rows.length ? grid.rows : [{ id: trackId(), kind: "HUG", value: 1 }],
  };
}

function Tracks({ name, tracks, update }: { name: string; tracks: GridTrack[]; update: (v: GridTrack[]) => void }) {
  const label = tracks.map((t) => t.kind === "HUG" ? "hug" : t.value + (t.kind === "FLEX" ? "fr" : "px")).join(" ");
  const [draft, setDraft] = useState(label);
  const [error, setError] = useState(false);
  useEffect(() => { setDraft(label); setError(false); }, [label]);
  function commit() {
    if (draft === label) return;
    const parts = draft.trim().toLowerCase().split(/\s+/);
    const result: GridTrack[] = [];
    for (const part of parts) {
      const match = /^(\d+(?:\.\d+)?)(fr|px)$/.exec(part);
      if (parts.length > 128 || (part !== "hug" && (!match || +match[1] > 100000 || (+match[1] === 0 && match[2] === "fr")))) {
        setError(true);
        return;
      }
      result.push({
        id: tracks[result.length]?.id ?? trackId(),
        kind: !match ? "HUG" : match[2] === "fr" ? "FLEX" : "FIXED",
        value: match ? +match[1] : 1,
      });
    }
    setError(false);
    update(result);
  }
  return <label className="block">{name}
    <input className={field} value={draft} aria-invalid={error} onChange={(e) => setDraft(e.target.value)}
      onBlur={commit} onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") { setDraft(label); setError(false); }
      }} />
    {error && <span role="alert" className="text-danger">Use até 128 medidas como 80px, 1fr ou hug.</span>}
  </label>;
}

type EditorProps = { grid: Grid; update: (change: Partial<Grid>) => void };

export function GridEditor({ grid: g, update }: EditorProps) {
  return <div className="space-y-1.5 text-[11px] text-muted">
    <Tracks name="Colunas" tracks={g.columns} update={(columns) => update({ columns })} />
    <Tracks name="Linhas" tracks={g.rows} update={(rows) => update({ rows })} />
    <p>Separe as medidas por espaços. Exemplo 80px 1fr hug.</p>
    <div className="grid grid-cols-2 gap-2">
      {(["columnGap", "rowGap"] as const).map((key) => <label key={key}>
        {key === "columnGap" ? "Entre colunas" : "Entre linhas"}
        <input type="number" min={0} max={100000} className={field} value={g[key]}
          onChange={(e) => update({ [key]: Math.min(100000, Math.max(0, +e.target.value)) })} />
      </label>)}
    </div>
    <p>Selecione uma camada filha para definir a célula e sua extensão.</p>
  </div>;
}

export function GridCell({ parent, grid: g, update }: EditorProps & { parent: Grid }) {
  return <div className="grid grid-cols-2 gap-2 text-[11px] text-muted">
    {(["column", "row"] as const).map((axis) => {
      const tracks = axis === "column" ? parent.columns : parent.rows;
      const anchor = `${axis}Anchor` as const;
      const span = `${axis}Span` as const;
      return <div key={axis} className="space-y-2">
        <label className="block">{axis === "column" ? "Coluna inicial" : "Linha inicial"}
          <select className={field} value={g[anchor] ?? ""} onChange={(e) => update({ [anchor]: e.target.value || null })}>
            <option value="">Automática</option>
            {tracks.map((track, i) => <option key={track.id} value={track.id}>{i + 1}</option>)}
          </select>
        </label>
        <label className="block">{axis === "column" ? "Ocupar colunas" : "Ocupar linhas"}
          <input className={field} type="number" min={1} max={128} value={g[span]}
            onChange={(e) => update({ [span]: Math.max(1, Math.min(128, Math.floor(+e.target.value))) })} />
        </label>
      </div>;
    })}
  </div>;
}
