import { useMemo } from "react";
import { ComponentTemplates, type Part } from "./ComponentTemplates";
import { groupWorkbenchComponents } from "../lib/componentWorkbench";
import type { ComponentCatalog, DesignSystemProfile } from "../types";

/** The React components of the project, which `CodeWorkspace` shows below the header. */
export const projectSection = "No projeto";

/** What the agent of Desenvolvedor receives. */
export const pluginsSection = "Plugins";

/** Without a choice, or when the chosen section stops being offered, the first one is shown. */
export function catalogSections(chosen: string | null, offered: { registries: boolean; plugins: boolean }) {
  const sections = [
    projectSection,
    ...(offered.registries ? ["Registries"] : []),
    "Composições",
    ...(offered.plugins ? [pluginsSection] : []),
  ];
  return { sections, view: chosen && sections.includes(chosen) ? chosen : sections[0] };
}

interface ComponentCatalogViewProps {
  onUseInAgent: (text: string) => void;
  activeDesignSystem: DesignSystemProfile | null;
  catalog: ComponentCatalog;
  storageKey: string;
  section: string | null;
  onSection: (section: string) => void;
  templateName: string;
  onTemplateName: (name: string) => void;
  parts: Part[];
  onParts: (parts: Part[]) => void;
  onBrowseComponents: () => void;
  registries?: React.ReactNode;
  plugins?: React.ReactNode;
}

export function ComponentCatalogView({
  onUseInAgent,
  activeDesignSystem,
  catalog,
  storageKey,
  section,
  onSection,
  templateName,
  onTemplateName,
  parts,
  onParts,
  onBrowseComponents,
  registries,
  plugins,
}: ComponentCatalogViewProps) {
  const { sections, view } = catalogSections(section, { registries: !!registries, plugins: !!plugins });
  const components = useMemo(() => {
    const grouped = groupWorkbenchComponents(catalog.localComponents, activeDesignSystem);
    return [...grouped.designSystem, ...grouped.project];
  }, [catalog.localComponents, activeDesignSystem]);

  return (
    <section aria-label="Componentes"
      className={view === projectSection ? "flex shrink-0 flex-col" : "flex flex-1 flex-col overflow-hidden"}>
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-5 py-3">
        <div role="group" aria-label="Seções de Componentes" className="flex rounded-lg bg-workspace p-1 text-xs">
          {sections.map((label) => (
            <button key={label} aria-pressed={view === label} onClick={() => onSection(label)}
              className="rounded-md px-3 py-1.5 font-medium text-muted aria-pressed:bg-selected aria-pressed:text-accent">
              {label}
            </button>
          ))}
        </div>
      </div>

      {view === "Registries" && registries}
      {view === "Composições" && (
        <div className="flex min-h-0 flex-1">
          <ComponentTemplates storageKey={storageKey} components={components} profile={activeDesignSystem}
            name={templateName} setName={onTemplateName} parts={parts} setParts={onParts}
            onUseInAgent={onUseInAgent} onAdd={onBrowseComponents} />
        </div>
      )}
      {view === pluginsSection && plugins}
    </section>
  );
}
