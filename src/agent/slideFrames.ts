import type { ParsedFigDocument } from "../types/index.ts";
import { fileIn } from "../lib/tasks.ts";

type FileInfo = Pick<ParsedFigDocument, "name" | "filePath" | "role">;

/** Keep this in sync with the document scope of the presentation agent. */
export function isPresentation(doc: FileInfo | null | undefined, root?: string | null) {
  if (!doc || doc.role === "design_system") return false;
  const name = doc.filePath?.split(/[\\/]/).at(-1) || doc.name;
  if (/\.ds\.fig$/i.test(name)) return false;
  const path = root && doc.filePath && fileIn(root, doc.filePath);
  return /\.slides\.fig$/i.test(name) || /^(?:apresentação|apresentacao|slides)(?: ?\d+)?\.fig$/i.test(name)
    || !!path && /(?:^|\/)(?:apresentações|apresentacoes)\//i.test(path);
}

export function presentationName(documents: readonly FileInfo[]) {
  const names = new Set(documents.map(doc => doc.name.toLowerCase()));
  let name = "Apresentação.slides.fig";
  for (let i = 2; names.has(name.toLowerCase()); i++) name = `Apresentação ${i}.slides.fig`;
  return name;
}

export function slideFrames(doc: Pick<ParsedFigDocument, "pages">) {
  return doc.pages.flatMap(page => page.children)
    .filter(node => node.nodeType === "FRAME" && node.visible && node.width > 0 && node.height > 0);
}
