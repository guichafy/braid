import { useRef, useState, type ReactNode } from "react";
import { Code2, Copy, Ellipsis, FileCode2, Link2, Plus, RotateCcw } from "lucide-react";
import { buildExample, exampleRecipe, simpleExampleProp, type ExampleNode } from "../lib/componentExample";
import { exampleJsx } from "../lib/componentSnippet";
import { providerKey } from "../lib/previewContext";
import type { LibraryCard, LocalGroup } from "../lib/componentLibrary";
import type { ComponentPropSpec } from "../types";
import type { LibraryActions, LibraryView } from "./ComponentExplorer";
import { control, linksOf, stage, Status } from "./LibraryGallery";
import { RegistryInstallReview } from "./RegistryInstallReview";

interface Props extends LibraryView {
  actions?: LibraryActions;
  card: LibraryCard;
  group: LocalGroup;
  back: ReactNode;
  installation?: {
    item: string;
    busy: boolean;
    stylesheet?: string | null;
    onInstalled: React.ComponentProps<typeof RegistryInstallReview>["onInstalled"];
  };
}

const recipes: Record<string, string[]> = {
  Accordion: ["title", "description"], Avatar: ["fallback"], Badge: ["children"], Button: ["children"], Label: ["children"],
  Alert: ["title", "description"], Card: ["title", "children"], Select: ["placeholder"],
  Tabs: ["tab1", "tab2", "tab3"], Table: ["header1", "header2", "header3"],
  Dialog: ["title", "description"], DropdownMenu: ["item1", "item2", "item3"], Tooltip: ["text"],
};
const labels: Record<string, string> = {
  children: "Conteúdo", fallback: "Iniciais", placeholder: "Texto de apoio", title: "Título",
  description: "Descrição", text: "Texto", size: "Tamanho", variant: "Variante", disabled: "Desativado",
};

function findExampleNode(node: ExampleNode, key: string): ExampleNode | null {
  if (node.exportKey === key) return node;
  for (const child of node.children) {
    if (typeof child === "string") continue;
    const match = findExampleNode(child, key);
    if (match) return match;
  }
  return null;
}

function fieldsFor(group: LocalGroup) {
  const { root } = group;
  const extras = recipes[exampleRecipe(group)];
  const fields = root.props.filter(spec => simpleExampleProp(spec) &&
    (!extras || spec.name !== "children" || extras.includes("children")));
  for (const name of extras ?? []) {
    if (!root.props.some(spec => spec.name === name)) {
      fields.push({ name, propType: "string", options: [], defaultValue: null, required: false });
    }
  }
  return fields;
}

function Field({ spec, value, update }: { spec: ComponentPropSpec; value: string; update: (value: string) => void }) {
  const { name, options, propType } = spec;
  const bool = /^boolean\b/.test(propType);
  const input = "h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-body";
  return <label className="grid min-w-0 gap-1.5 text-muted">
    <span className="truncate" title={name}>{labels[name] ?? name}{spec.required && " *"}</span>
    {options.length || bool ?
      <select className={input} value={value} onChange={e => update(e.target.value)}>
        <option value="">Padrão</option>
        {(bool ? ["true", "false"] : options).map(option =>
          <option key={option} value={option}>{bool ? option === "true" ? "Sim" : "Não" : option}</option>)}
      </select> :
      <input className={input} value={value} placeholder={spec.required ? "Preencha o valor" : "Padrão"}
        type={/^number\b/.test(propType) ? "number" : "text"} onChange={e => update(e.target.value)} />}
  </label>;
}

export function LibraryDetail({ group, card, location, onNavigate, back, controls, preview, actions: local, installation }: Props) {
  const { links = [], linkTarget, onLink, onOpenLink, onAddToTemplate, onUseInAgent, onOpenComponentCode } = local ?? {};
  const { root, parts } = group;
  const [activeTab, setTab] = useState(location.partKey ? "Partes" : "Propriedades");
  const tab = activeTab === "Partes" && !parts.length ? "Propriedades" : activeTab;
  const [values, setValues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [reset, setReset] = useState(0);
  const [actions, setActions] = useState(false);
  const [review, setReview] = useState(false);
  const confirm = useRef<HTMLDialogElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const selected = parts.find(part => providerKey(part) === location.partKey) ?? root;
  const entries = linksOf(links, selected);
  const fields = fieldsFor(group);
  const example = buildExample(group, values);
  const tree = "tree" in example ? example.tree : null;
  const exampleNode = tree && findExampleNode(tree, providerKey(selected));
  let jsx = "";
  if (tree) {
    try { jsx = exampleJsx(tree, [root, ...parts]); }
    catch { /* A removed or unsupported export cannot be copied. */ }
  }

  function showTab(next: string) {
    setTab(next);
    setMessage("");
    if (next !== "Partes" && location.partKey) onNavigate({ ...location, partKey: null });
    requestAnimationFrame(() => void tabs.current?.scrollIntoView({ block: "nearest" }));
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(jsx);
      setMessage("JSX copiado.");
    } catch { setMessage("Não foi possível copiar. Selecione o código na aba JSX."); }
  }
  function add() {
    const { name, importPath, exportType } = selected;
    const props: Record<string, string> = {};
    if (exampleNode) {
      for (const [key, value] of Object.entries(exampleNode.props)) props[key] = String(value);
      const text = exampleNode.children.filter(child => typeof child === "string").join("");
      if (text) props.children = text;
    }
    onAddToTemplate?.({ name, importPath, exportType, props });
    confirm.current?.close();
  }
  function useInCode() {
    const request = `Implemente a seleção com ${selected.name} de ${selected.importPath}. Confira a API local.`;
    const context = exampleNode ? `Exemplo de ${root.name}` :
      `Exemplo de ${root.name} para contexto. Inclua também a parte ${selected.name}, ausente neste exemplo.`;
    onUseInAgent?.(jsx ? `${request}\n${context}\n${jsx}` : request);
  }
  const menu = "flex w-full items-center gap-2 rounded-md p-2 text-left hover:bg-hover";
  if (review && installation) return <RegistryInstallReview items={[installation.item]} busy={installation.busy}
    stylesheet={installation.stylesheet} onCancel={() => setReview(false)} onInstalled={(result, summary, current) => {
      if (current) setReview(false);
      installation.onInstalled(result, summary, current);
    }} />;
  return <div className="braid-scroll flex-1 overflow-y-auto p-4 @4xl:px-6">
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">{back}<span className="flex-1" />{controls}</div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate font-mono text-xl font-semibold text-ink">{root.name}</h1>
            <Status status={card.status} />
          </div>
          <code className="mt-1 block truncate text-accent" title={root.filePath}>{root.importPath}</code>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {installation && <button className={control} disabled={installation.busy} onClick={() => setReview(true)}>
            Revisar instalação
          </button>}
          <button className={control} onClick={() => showTab("JSX")}><Code2 size={15} />Ver JSX</button>
          {local && <>
          <button className="rounded-lg bg-action px-3 py-2 font-medium text-white hover:bg-action-hover"
            onClick={useInCode}>
            Usar no código
          </button>
          <div className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setActions(false); }}
            onKeyDown={e => { if (e.key === "Escape") { setActions(false); e.currentTarget.querySelector("button")?.focus(); } }}>
            <button className={control} aria-label="Mais ações" aria-expanded={actions} onClick={() => setActions(!actions)}><Ellipsis size={16} /></button>
            {actions && <div className="absolute top-full right-0 z-20 mt-1 w-56 rounded-xl border border-line bg-panel p-1.5 shadow-lg"
              onClick={() => setActions(false)}>
              <p className="truncate px-2 py-1 font-medium text-muted">{selected.name}</p>
              <button className={menu} onClick={() => onOpenComponentCode?.(selected)}><FileCode2 size={14} />Abrir código</button>
              <button className={menu} onClick={() => onLink?.(selected)}><Link2 size={14} />
                <span className="truncate">{linkTarget ? `Vincular a “${linkTarget}”` : "Vincular ao Figma"}</span>
              </button>
              <button className={menu} onClick={() => !exampleNode || parts.length
                ? confirm.current?.showModal() : add()}><Plus size={14} />Adicionar ao template</button>
            </div>}
          </div>
          </>}
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-line bg-panel">
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2 text-muted">
          <span>{local ? "Prévia do projeto" : "Ambiente temporário"}{card.status === "installed" && " · " + card.source}</span>
          <button className="flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-hover" onClick={() => {
            setValues({}); setMessage(""); setReset(n => n + 1);
          }}><RotateCcw size={13} />Restaurar valores</button>
        </div>
        <div key={reset} className={stage + (local ? " h-[clamp(212px,31vh,400px)]" : " h-[clamp(280px,40vh,410px)]")}>{preview("detail", example, root.name, reset)}</div>
      </div>
      <div ref={tabs} role="tablist" aria-label="Detalhes do componente" className="flex gap-5 border-b border-line">
        {["Propriedades", "JSX", ...(parts.length ? ["Partes"] : [])].map(name =>
          <button key={name} role="tab" aria-selected={tab === name} onClick={() => showTab(name)}
            className="border-b-2 border-transparent px-1 py-2.5 font-medium text-muted hover:text-ink aria-selected:border-accent aria-selected:text-accent">
            {name}{name === "Partes" && ` (${parts.length})`}
          </button>)}
      </div>
      <div role="tabpanel" aria-label={tab}>
        {tab === "Propriedades" && <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
          {fields.map(spec => <Field key={spec.name} spec={spec} value={values[spec.name] ?? ""}
            update={value => setValues({ ...values, [spec.name]: value })} />)}
          {!fields.length && <p className="col-span-full text-muted">Nenhuma propriedade simples detectada.</p>}
        </div>}
        {tab === "JSX" && (jsx ? <div className="space-y-2">
          {!local && <h3 className="font-medium">Exemplo JSX</h3>}
          <button className={control} onClick={copy}><Copy size={14} />Copiar JSX</button>
          <pre className="rounded-xl border border-line bg-panel p-4 wrap-anywhere whitespace-pre-wrap text-accent">{jsx}</pre>
        </div> : <p>{"issue" in example ? example.issue : "Export incompatível com JSX."}</p>)}
        {tab === "Partes" && <div className="flex flex-wrap gap-2">
          {[root, ...parts].map(part => <button key={providerKey(part)} aria-pressed={selected === part}
            className={control + " font-mono aria-pressed:border-accent aria-pressed:text-accent"}
            onClick={() => onNavigate({ ...location, partKey: part === root ? null : providerKey(part) })}>
            {part.name}
          </button>)}
        </div>}
      </div>
      {!!entries.length && <div role="group" aria-label="Vínculos do componente" className="flex flex-wrap items-center gap-2 text-muted">
        Vínculos de {selected.name}
        {entries.map(entry => <button className={control} key={entry.id} onClick={() => onOpenLink?.(entry.id)}>
          <Link2 size={13} />{entry.figmaNamePattern}
        </button>)}
      </div>}
      {message && <p role="status">{message}</p>}
    </div>
    {local && <dialog ref={confirm} className="braid-dialog gap-4 p-5!" aria-label="Adicionar à composição" onKeyDown={e => e.stopPropagation()}>
      <h2 className="text-base font-semibold">Adicionar {selected.name} à composição</h2>
      {exampleNode ?
        <p>O template recebe apenas o export selecionado, as propriedades simples e o texto. Para manter os filhos configurados, copie o JSX completo.</p> :
        <p>{"issue" in example ? example.issue : `${selected.name} não aparece no exemplo.`} O template receberá o export sem valores de propriedades.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button className={control} onClick={() => confirm.current?.close()}>Cancelar</button>
        <button className={control} disabled={!jsx} onClick={copy}>Copiar JSX completo</button>
        <button className={control} onClick={add}>Adicionar</button>
      </div>
      {message && <p role="status">{message}</p>}
    </dialog>}
  </div>;
}
