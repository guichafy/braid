import { readProjectValue, saveProjectValue } from "./projectMemory.ts";

export type ProjectView = "designer" | "developer";
export type ProjectOrigin = "open" | "design" | "code";

export function initialView({ saved, origin, screens, targets }: {
  saved: ProjectView | null;
  origin: ProjectOrigin;
  screens: number;
  targets: number;
}): ProjectView {
  if (saved) return saved;
  if (origin === "code" || (origin === "open" && screens === 0 && targets > 0)) return "developer";
  return "designer";
}

const viewsKey = "figmify.project-views";

export function savedView(project: string): ProjectView | null {
  const view = readProjectValue(viewsKey, project);
  return view === "designer" || view === "developer" ? view : null;
}

export const rememberView = (project: string, view: ProjectView) => saveProjectValue(viewsKey, project, view);
