import { useState } from "react";
import type { AutoLayout, FigNode, Grid } from "../types";

export const emptyGrid: Grid = { columns: [], rows: [], columnGap: 0, rowGap: 0, columnSpan: 1, rowSpan: 1 };

export interface LayoutChange {
  autoLayout?: Partial<AutoLayout>;
  grid?: Partial<Grid>;
}

export interface LayoutEdits {
  /** The layer of the document with the edits that still wait for an answer. */
  shown: (node: FigNode) => FigNode;
  send: (
    node: FigNode,
    change: LayoutChange,
    dispatch: (patch: { autoLayout?: AutoLayout; grid?: Grid }) => Promise<unknown>
  ) => Promise<void>;
}

const keyOf = (node: FigNode) => `${node.docId}/${node.id}`;

function merge(node: FigNode, { autoLayout, grid }: LayoutChange): FigNode {
  return {
    ...node,
    // Without Auto Layout in the document there is nothing to complete.
    autoLayout: node.autoLayout && { ...node.autoLayout, ...autoLayout },
    grid: grid ? { ...emptyGrid, ...node.grid, ...grid } : node.grid,
  };
}

/**
 * The backend replaces the whole Auto Layout and the whole grid, so an edit has to repeat the ones
 * that still have no answer. They live in the inspector, which stays open when the person selects
 * another layer and comes back. An answered edit leaves the list, accepted or not, and the field
 * shows what the document has.
 */
export function useLayoutEdits(): LayoutEdits {
  const [edits, setEdits] = useState<{ key: string; change: LayoutChange }[]>([]);
  const apply = (node: FigNode, list: typeof edits) =>
    list.reduce((layer, edit) => edit.key === keyOf(node) ? merge(layer, edit.change) : layer, node);
  return {
    shown: (node) => apply(node, edits),
    send: async (node, change, dispatch) => {
      const edit = { key: keyOf(node), change };
      setEdits((list) => [...list, edit]);
      const { autoLayout, grid } = apply(node, [...edits, edit]);
      try {
        await dispatch({
          ...(change.autoLayout && autoLayout && { autoLayout }),
          ...(change.grid && { grid }),
        });
      } finally {
        setEdits((list) => list.filter((other) => other !== edit));
      }
    },
  };
}
