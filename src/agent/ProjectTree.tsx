import { ChevronRight, CodeXml, Paperclip, Plus, PenTool, Presentation, SlidersHorizontal } from "lucide-react";
import { fileIn, projectPathOf } from "../lib/tasks";
import type { AgentMode, ParsedFigDocument, WorkspaceSnapshot } from "../types";
import { isPresentation } from "./Slides";
import { FileTree } from "./RepositoryFiles";

interface Props {
  workspace: WorkspaceSnapshot;
  open: boolean;
  onOpen: (open: boolean) => void;
  selected?: string | null;
  revision: string;
  onAttach: (path: string) => void;
  onAccess: (mode: AgentMode) => void;
  onCreate: (slides: boolean) => void;
  onDocument: (doc: ParsedFigDocument) => void;
  onFile: (path: string) => void;
}

export function ProjectTree({ workspace, open, onOpen, selected, revision, onAttach, onCreate, onAccess, onDocument, onFile }: Props) {
  const root = workspace.targetRepoPath;
  if (!root) return null;
  const name = projectPathOf(workspace)?.split(/[\\/]/).filter(Boolean).at(-1);
  const row = "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-hover aria-current:bg-selected aria-current:text-accent";
  return (
    <section aria-label="Arquivos do projeto" className="mt-auto flex max-h-[34%] shrink-0 flex-col border-t border-line bg-panel text-xs text-body">
      <button aria-expanded={open} onClick={() => onOpen(!open)}
        className="flex h-9 w-full shrink-0 items-center gap-1.5 bg-panel px-3 text-left hover:bg-hover">
        <ChevronRight size={14} className={open ? "rotate-90" : ""} />
        <strong className="truncate">{name}</strong>
        {workspace.task && <span className="truncate text-muted">/ {workspace.task.title}</span>}
      </button>
      {open && <div className="min-h-0 overflow-auto px-2 pb-2">
        {([["Design", PenTool, "design"], ["Apresentação", Presentation, "presentation"], ["Aplicação", CodeXml, "code"]] as const).map(([label, Icon, mode]) => {
          const docs = workspace.documents.filter(doc => isPresentation(doc, root) === (label === "Apresentação"));
          return (
            <div key={mode} className="relative">
              <details>
                <summary className="mr-7 cursor-pointer rounded-md p-1.5 font-medium hover:bg-hover">
                  <Icon size={14} className="mx-1 inline" /> {label}
                </summary>
                {label === "Aplicação" ? (
                  <nav aria-label="Arquivos da aplicação" className="repo-tree">
                    <FileTree path="" selected={selected ?? ""} select={onFile} revision={revision} onAttach={onAttach} />
                  </nav>
                ) : docs.length ? docs.map(doc => {
                  const path = doc.filePath && fileIn(root, doc.filePath);
                  return (
                    <div className="ml-4 flex items-center" key={doc.id}>
                      <button className={row} aria-current={selected === doc.id} onClick={() => onDocument(doc)}>
                        <Icon size={13} /><span className="truncate">{doc.name}</span>
                      </button>
                      {path && <button aria-label={`Anexar ${doc.name}`} onClick={() => onAttach(path)} className="rounded-md p-1.5 hover:bg-hover">
                        <Paperclip size={13} />
                      </button>}
                    </div>
                  );
                }) : <p className="py-1 pl-6 text-muted">Nenhum documento aberto.</p>}
                {label !== "Aplicação" && <button className={row + " ml-4 text-accent"} onClick={() => onCreate(label === "Apresentação")}>
                  <Plus size={13} />{label === "Apresentação" ? "Criar apresentação" : "Criar design"}
                </button>}
              </details>
              <button aria-label={`Acessos de ${label}`} onClick={() => onAccess(mode)} className="absolute top-0 right-0 grid size-7 place-items-center rounded-md text-muted hover:bg-hover">
                <SlidersHorizontal size={13} />
              </button>
            </div>
          );
        })}
      </div>}
    </section>
  );
}
