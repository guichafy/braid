import { useEffect, useRef } from "react";
import type { DevServerController } from "../agent/useDevServer";
import { initialView, type ProjectOrigin } from "../lib/views";

// One object for each time that a project is entered.
export interface ProjectEntry {
  path: string;
  created: boolean;
  origin: ProjectOrigin;
  /** A new project or a saved view already said where to open. */
  decided: boolean;
}

// Someone writing or answering something on Canvas is not taken away from it.
const occupied = () => !!document.querySelector("dialog[open]")
  || !!document.activeElement?.closest("input, textarea, select, [contenteditable]");

/**
 * Takes a project opened for the first time to its app when it has no screens, once for each opening.
 * The app is only known a moment after it opens, on Designer until then: `moved` says that the person
 * already chose where to be.
 */
export function useLanding(
  entry: ProjectEntry | null,
  devServer: DevServerController,
  screens: number,
  moved: boolean,
  land: () => void,
) {
  const { discovery, snapshot } = devServer;
  const settled = useRef<ProjectEntry | null>(null);
  useEffect(() => {
    if (!entry || settled.current === entry) return;
    // Another folder was chosen before this one was read.
    const stays = moved || entry.decided || (snapshot.repoPath !== null && snapshot.repoPath !== entry.path);
    if (!stays && discovery === "pending") return;
    settled.current = entry;
    if (stays || occupied()) return;
    const targets = snapshot.plan?.targets.length ?? 0;
    if (initialView({ saved: null, origin: entry.origin, screens, targets }) === "developer") land();
  }, [entry, discovery, snapshot, screens, moved]);
}
