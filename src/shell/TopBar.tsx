import { commands } from "../lib/commands";
import { useRef, useState, type ReactNode } from "react";
import logo from "../assets/braid.svg";
import {
  Check,
  ChevronDown,
  ClipboardPaste,
  FolderGit2,
  FolderOpen,
  Library,
  Plus,
  Settings,
  Search,
} from "lucide-react";
import { designSystemOptions, shadcnLibrary } from "../lib/designSystems";
import { ThemeSwitch } from "./ThemeSwitch";
import { IN_TASK } from "../lib/tasks";
import type { DesignSystemProfile, OpenTask, StudioTab } from "../types";
import type { AgentController } from "../agent/useAgent";

interface TopBarProps {
  onCommands: () => void;
  activeTab: StudioTab;
  onSelectTab: (tab: StudioTab) => void;
  designSystems: DesignSystemProfile[];
  activeDesignSystem: DesignSystemProfile | null;
  onSelectDesignSystem: (profileId: string) => void;
  onOpenDesignSystemsManager: () => void;
  targetRepoPath: string | null;
  /** The task whose copy is open, for both views. */
  task: OpenTask | null;
  canvas: AgentController;
  code: AgentController;
  runProject: ReactNode;
  /** The pages of the Developer view, while it is on screen. */
  developerNav: ReactNode;
  onProjects: () => void;
  onOpenScreenFig: () => void;
  onOpenDsFig: () => void;
  onOpenClipboardModal: () => void;
  onSelectRepo: () => void;
  onOpenSettings: () => void;
}

function agentStatus(agent: AgentController) {
  if (agent.permissions.length) return "Permissão";
  if (agent.busy) return "Em execução";
  if (agent.session.connected) return "Agente conectado";
  return "";
}

export function BraidBrand() {
  return (
    <div className="flex shrink-0 items-center gap-2 text-[22px] font-bold tracking-[-0.04em] text-ink">
      <img src={logo} alt="" className="size-7" />
      <span>braid</span>
    </div>
  );
}

const toolButton = "flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium whitespace-nowrap text-body hover:bg-hover hover:text-ink";

export function TopBar({
  activeTab,
  onSelectTab,
  designSystems,
  activeDesignSystem,
  onSelectDesignSystem,
  onOpenDesignSystemsManager,
  targetRepoPath,
  task,
  canvas,
  code,
  runProject,
  developerNav,
  onProjects,
  onCommands,
  onOpenScreenFig,
  onOpenDsFig,
  onOpenClipboardModal,
  onSelectRepo,
  onOpenSettings,
}: TopBarProps) {
  const { options } = designSystemOptions(designSystems, activeDesignSystem?.id ?? "");
  const views = [
    { id: "canvas", label: "Designer", status: agentStatus(canvas) },
    { id: "code", label: "Tarefas", status: agentStatus(code) },
  ] as const;
  const activity = views.find((view) => view.status === "Permissão")
    ?? views.find((view) => view.status === "Em execução")
    ?? views.find((view) => view.id === activeTab && view.status);
  const agentBusy = canvas.busy || code.busy;
  const [dsMenuOpen, setDsMenuOpen] = useState(false);

  const dsTrigger = useRef<HTMLButtonElement>(null);

  const repoLabel = targetRepoPath
    ? targetRepoPath.split(/[\\/]/).filter(Boolean).at(-1) || targetRepoPath
    : "Repositório";

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-panel px-3 xl:gap-3 xl:px-4">
      <div className="flex min-w-0 items-center gap-2 xl:gap-4">
        <button type="button" onClick={onProjects} disabled={agentBusy}
          className="flex shrink-0 items-center gap-2 rounded-lg py-1 text-xs min-[1350px]:pr-1.5 font-medium text-body hover:bg-hover hover:text-ink"
          title={agentBusy ? "Aguarde o agente para trocar de projeto" : "Projetos do Braid — abrir ou criar um projeto"}>
          <img src={logo} alt="" className="size-7" />
          <span className="sr-only min-[1350px]:not-sr-only">{commands.projects.label}</span>
        </button>
        <span className="h-5 w-px shrink-0 bg-line" aria-hidden="true" />

        <div
          className="relative -mx-2 min-w-0"
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setDsMenuOpen(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && dsMenuOpen) {
              event.stopPropagation();
              setDsMenuOpen(false);
              dsTrigger.current?.focus();
            }
          }}
        >
          <button
            ref={dsTrigger}
            type="button"
            disabled={agentBusy}
            aria-expanded={dsMenuOpen}
            onClick={(event) => {
              // WebKit does not focus buttons on pointer clicks.
              event.currentTarget.focus();
              setDsMenuOpen((v) => !v);
            }}
            className="flex min-h-8 max-w-full items-center gap-2 rounded-lg px-2 text-xs font-medium text-body hover:bg-surface aria-expanded:bg-surface"
            title="Trocar Design System do projeto"
          >
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-edge"
              style={{
                backgroundColor: activeDesignSystem?.brandColor ?? "var(--color-accent)",
              }}
              aria-hidden="true"
            />
            <span className="max-w-28 truncate xl:max-w-36" title={activeDesignSystem?.name}>
              {activeDesignSystem?.name ?? "Design System"}
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
          </button>

          {dsMenuOpen && (
            <>
              <div
                aria-hidden="true"
                onClick={() => setDsMenuOpen(false)}
                className="fixed inset-0 z-40"
              />
              <div className="absolute left-0 top-10 z-50 w-72 rounded-xl border border-line bg-panel p-1.5 shadow-popover">
                <div className="px-2.5 py-1.5 text-[10px] font-semibold text-muted">
                  Design Systems ({options.length})
                </div>

                <div className="max-h-[60vh] space-y-0.5 overflow-y-auto">
                  {options.map((ds) => {
                    const isActive = ds.id === activeDesignSystem?.id;
                    return (
                      <button
                        key={ds.id}
                        type="button"
                        onClick={() => {
                          // Also the active one, which gives up a switch still being checked. The
                          // focus leaves the menu first, so a question can return it.
                          dsTrigger.current?.focus();
                          setDsMenuOpen(false);
                          onSelectDesignSystem(ds.id);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                          isActive
                            ? "bg-selected text-accent"
                            : "text-body hover:bg-surface"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-edge"
                            style={{ backgroundColor: ds.brandColor }}
                          />
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{ds.name}</div>
                            <div className="truncate font-mono text-[10px] text-muted">
                              {shadcnLibrary(ds) ? "Detecção automática" : `${ds.spec} · ${ds.primitives}`} · {ds.codeConnect.entries.length} connect
                            </div>
                          </div>
                        </div>
                        {isActive && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="my-1.5 border-t border-line" />

                <button
                  type="button"
                  onClick={() => {
                    setDsMenuOpen(false);
                    onOpenDesignSystemsManager();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-accent hover:bg-accent/15"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Criar / Gerenciar Design Systems...</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <nav aria-label="Visões do projeto" className="relative flex h-8 w-36 shrink-0 items-center rounded-lg border border-line bg-selected px-3 text-xs font-medium text-accent hover:border-accent/50 focus-within:outline-2 focus-within:outline-accent">
        <span aria-hidden="true" className="min-w-0 pr-5 leading-tight">
          {activeTab === "canvas" ? "Designer" : "Tarefas"}
          {task && <span className="block truncate text-[10px] font-normal text-body">{task.title}</span>}
        </span>
        {task && <span id="view-task" className="sr-only">Tarefa aberta: {task.title}</span>}
        <select
          aria-label="Área do projeto"
          aria-describedby={[activity && "view-activity", task && "view-task"].filter(Boolean).join(" ") || undefined}
          title={[activity ? `${activity.label} · ${activity.status}` : "Área do projeto", task && `Tarefa aberta: ${task.title}`]
            .filter(Boolean).join("\n")}
          value={activeTab}
          onChange={(event) => onSelectTab(event.currentTarget.value as StudioTab)}
          className="absolute inset-0 size-full opacity-0"
        >
          {views.map(({ id, label, status }) => (
            <option key={id} value={id} className="bg-panel text-body">
              {label}{status && ` · ${status}`}
            </option>
          ))}
        </select>
        {activity && (
          <span id="view-activity"
            className={`pointer-events-none absolute right-6 size-2 rounded-full ${activity.status === "Permissão" ? "bg-warning" :
              activity.status === "Em execução" ? "motion-safe:animate-pulse bg-accent" : "bg-success"}`}>
            <span className="sr-only">{activity.label} · {activity.status}</span>
          </span>
        )}
        <ChevronDown className="pointer-events-none absolute right-2 size-3.5 text-accent" aria-hidden="true" />
      </nav>

      {developerNav}

      <div className="ml-auto flex items-center gap-1 xl:gap-1.5">
        {runProject}
        {activeTab === "canvas" && (
          <div className="flex items-center">
            <button type="button" onClick={onOpenScreenFig} className={toolButton} aria-label={commands.open.label} title="Abrir arquivo .fig de tela">
              <FolderOpen size={16} aria-hidden="true" />
              <span className="hidden xl:inline">Abrir .fig</span>
            </button>
            <button
              type="button"
              onClick={onOpenDsFig}
              className={toolButton}
              aria-label={commands.library.label}
              title="Abrir biblioteca de Design System (.fig)"
            >
              <Library size={16} aria-hidden="true" />
              <span className="hidden 2xl:inline">+ DS .fig</span>
            </button>
            <button
              type="button"
              onClick={onOpenClipboardModal}
              className={toolButton}
              aria-label={commands.paste.label}
              title="Colar do Figma (Cmd+V)"
            >
              <ClipboardPaste size={16} aria-hidden="true" />
              <span className="hidden 2xl:inline">Colar</span>
            </button>
          </div>
        )}

        <button
          type="button"
          disabled={agentBusy || !!task}
          onClick={onSelectRepo}
          className={`${toolButton} border border-line`}
          title={task ? IN_TASK : targetRepoPath ? `Trocar repositório de código · ${targetRepoPath}` : "Selecionar repositório do projeto"}
        >
          <FolderGit2 size={15} className="shrink-0" aria-hidden="true" />
          {/* The cut is on an inner element: not-sr-only would undo it on the same one. The column lets
              the name give way, like the one of the profile, when the bar is full, down to some letters.
              The limit is lower for a short name, where it would leave a gap. */}
          <span className="sr-only grid min-[1350px]:not-sr-only"
            style={{ gridTemplateColumns: `minmax(min(${repoLabel.length / 2}ch, 2.5rem), max-content)` }}>
            <span className="block max-w-16 truncate min-[1400px]:max-w-28">{repoLabel}</span>
          </span>
        </button>
        <span className="h-5 w-px shrink-0 bg-line xl:mx-1" aria-hidden="true" />
        <button type="button" className={toolButton} onClick={onCommands} aria-label="Paleta de comandos" title="Paleta de comandos (⌘K / Ctrl+K)">
          <Search size={15} aria-hidden="true" />
        </button>
        <ThemeSwitch />
        <button
          type="button"
          disabled={agentBusy}
          onClick={onOpenSettings}
          aria-label="Configurações do Harness ACP e Workspace"
          title="Configurações"
          className={toolButton}
        >
          <Settings size={17} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
