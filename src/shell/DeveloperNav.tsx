import { Component, Files, Globe, Palette } from "lucide-react";
import type { CodePage } from "../agent/CodeWorkspace";
import { commands } from "../lib/commands";

const pages = [
  ["browser", commands.browser.label, Globe],
  ["components", commands.components.label, Component],
  ["files", commands.files.label, Files],
] as const;

// Labels give way to icons on a narrow window, and the names stay for who reads the screen.
const item = "flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium whitespace-nowrap";
const label = "sr-only min-[1350px]:not-sr-only";

interface Props {
  page: CodePage;
  onPage: (page: CodePage) => void;
  onTheme: (() => void) | null;
}

/** The pages of the Developer view and its theme, in the top bar. */
export function DeveloperNav({ page, onPage, onTheme }: Props) {
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <nav aria-label="Páginas do app" className="flex items-center gap-0.5">
        {pages.map(([id, name, Icon]) => (
          <button
            key={id}
            type="button"
            title={name}
            aria-current={page === id ? "page" : undefined}
            onClick={() => onPage(id)}
            className={`${item} text-muted hover:bg-hover hover:text-ink aria-[current=page]:bg-selected aria-[current=page]:text-accent`}
          >
            <Icon size={15} aria-hidden="true" />
            <span className={label}>{name}</span>
          </button>
        ))}
      </nav>
      {onTheme && (
        <button type="button" title="Tema" onClick={onTheme} className={`${item} text-muted hover:bg-hover hover:text-ink`}>
          <Palette size={15} aria-hidden="true" />
          <span className={label}>Tema</span>
        </button>
      )}
    </div>
  );
}
