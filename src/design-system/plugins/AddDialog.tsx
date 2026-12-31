import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { typedLines, refusalOf } from "../../lib/pluginReview";
import type { AgentSetup, CustomInput, CustomRefusal, PackageReview } from "../../types";
import { field, literal } from "../registryUi";
import { ActionDialog } from "./ActionDialog";
import { PluginReview, type Download } from "./PluginReview";

const kinds = { plugin: "Plugin", skill: "Skill", mcp: "MCP", source: "Fonte" };
const notes: Record<keyof typeof kinds, string> = {
  plugin: "Um plugin de um repositório público do GitHub.",
  skill: "Uma skill de um repositório público do GitHub.",
  mcp: "Um servidor que o agente usa como ferramenta.",
  source: "Uma fonte é um repositório com uma lista de plugins, skills ou MCPs. O que ela oferece aparece em Explorar, e você escolhe o que instalar.",
};
const servers = { npm: "Pacote do npm", remote: "Servidor remoto" };
const nothing = { package: "", args: "", variables: "", name: "", url: "", headers: "", repository: "", path: "" };
type FieldName = keyof typeof nothing;

interface Props {
  setup: AgentSetup;
  /** Why only a source can be added now. */
  blocked: string;
  download: Download;
  pending: boolean;
  locked: boolean;
  /** Why the last approval was refused. */
  error: string;
  reach: ReactNode;
  onApprove: (review: PackageReview, on: string[]) => void;
  clearError: () => void;
  /** Goes to the form that adds a source. */
  onSource: () => void;
  onClose: () => void;
}

/** **Adicionar**: what is of no source. Nothing is saved from here, because everything goes through the review first. */
export function AddDialog({ setup, blocked, download, locked, onSource, onClose, ...rest }: Props) {
  const [kind, setKind] = useState<keyof typeof kinds>(blocked ? "source" : "plugin");
  const [server, setServer] = useState<keyof typeof servers>("npm");
  const [typed, setTyped] = useState(nothing);
  const [refusal, setRefusal] = useState<CustomRefusal>();
  const [waiting, setWaiting] = useState(false);
  const [found, setFound] = useState<{ input: CustomInput; review: PackageReview }>();
  const form = useRef<HTMLFormElement>(null);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; };
  }, []);
  useEffect(() => {
    if (refusal?.field) form.current?.querySelector<HTMLElement>(`[name="${refusal.field}"]`)?.focus();
  }, [refusal]);
  const isBlocked = !!blocked && kind !== "source";

  function input(): CustomInput {
    if (kind === "plugin" || kind === "skill") return { kind, repository: typed.repository, path: typed.path };
    return server === "npm"
      ? { kind: "npm", package: typed.package, args: typedLines(typed.args), variables: typedLines(typed.variables) }
      : { kind: "remote", name: typed.name, url: typed.url, headers: typedLines(typed.headers) };
  }

  async function next() {
    if (waiting || locked || isBlocked) return;
    if (kind === "source") return onSource();
    const wanted = input();
    setRefusal(undefined);
    setWaiting(true);
    try {
      const review = await download(wanted);
      if (!left.current) setFound({ input: wanted, review });
    } catch (error) {
      if (!left.current) setRefusal(refusalOf(error));
    } finally {
      setWaiting(false);
    }
  }

  function change(name: FieldName, value: string) {
    setTyped((current) => ({ ...current, [name]: value }));
    if (refusal?.field === name || !refusal?.field) setRefusal(undefined);
  }

  if (found) {
    return (
      <PluginReview {...rest} setup={setup} download={download} wanted={found.input} first={found.review} locked={locked} dismiss="Voltar"
        kind={found.review.package.kind} name={found.review.package.name}
        onClose={() => {
          rest.clearError();
          setFound(undefined);
        }} />
    );
  }
  const of = (name: FieldName, label: string, note: string, more: Omit<FieldProps, "name" | "label" | "note" | "value" | "onChange"> = {}) => (
    <Field {...more} name={name} label={label} note={note} value={typed[name]} readOnly={waiting}
      error={refusal?.field === name ? refusal.message : undefined} onChange={(value) => change(name, value)} />
  );
  return (
    <ActionDialog title="Adicionar" confirm={kind === "source" ? "Escolher fonte" : "Revisar"} pending={false} locked={locked || waiting || isBlocked}
      error={refusal && !refusal.field ? refusal.message : ""} onConfirm={() => void next()} onClose={onClose}>
      <form ref={form} className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        void next();
      }}>
        <Choice label="O que adicionar" options={kinds} value={kind} locked={waiting} onChange={(value) => {
          setKind(value);
          setRefusal(undefined);
        }} />
        <p>{notes[kind]}</p>
        {isBlocked ? <p className="text-warning">{blocked}</p> : kind === "mcp" ? (
          <>
            <Choice label="Onde o MCP roda" options={servers} value={server} locked={waiting} onChange={(value) => {
              setServer(value);
              setRefusal(undefined);
            }} />
            {server === "npm" ? (
              <>
                {of("package", "Pacote", "Sem a versão, o Braid usa a mais recente do npm. Nos dois casos, ela fica fixa.", { placeholder: "@equipe/mcp ou mcp-docs@1.2.3" })}
                {of("args", "Argumentos (opcional)", "Um por linha. Separe a opção e o valor em linhas diferentes. Para usar uma variável, escreva ${NOME} e declare o nome em Variáveis. Nunca digite a chave aqui. Outros programas do computador podem ver o valor passado por argumento.", { lines: 3 })}
                {of("variables", "Variáveis (opcional)", "Só os nomes, um por linha. O valor é pedido depois da instalação.", { lines: 2 })}
              </>
            ) : (
              <>
                {of("name", "Nome", "Como o agente chama este MCP.", { placeholder: "docs" })}
                {of("url", "Endereço", "Precisa começar com https:// e não pode ter usuário, senha, “?” nem “#”.", { inputMode: "url", placeholder: "https://exemplo.com/mcp" })}
                {of("headers", "Cabeçalhos com chave (opcional)", "Só os nomes, um por linha. O valor inteiro, como “Bearer …”, é pedido depois da instalação.", { lines: 2, placeholder: "Authorization" })}
              </>
            )}
          </>
        ) : kind !== "source" && (
          <>
            {of("repository", "Repositório", "O Braid usa o commit de agora da branch principal e o deixa fixo.", { placeholder: "autor/repositório ou https://github.com/autor/repositório" })}
            {of("path", "Pasta (opcional)", kind === "skill"
              ? "A que tem o SKILL.md. Sem ela, o Braid procura na raiz do repositório."
              : "A que tem o plugin.json ou a pasta .claude-plugin. Sem ela, o Braid procura na raiz do repositório.",
            { placeholder: kind === "skill" ? "skills/revisao" : "plugins/entregas" })}
          </>
        )}
        <p role="status" className={waiting ? "flex items-center gap-2" : "sr-only"}>
          {waiting && (
            <>
              <LoaderCircle className="size-4 shrink-0 animate-spin text-accent" aria-hidden="true" />
              <span>Conferindo, sem executar nem instalar nada. Você pode cancelar.</span>
            </>
          )}
        </p>
        {/* Enter in a field is the same as the button below. */}
        <button type="submit" hidden />
      </form>
    </ActionDialog>
  );
}

function Choice<T extends string>({ label, options, value, locked, onChange }: {
  label: string; options: Record<T, string>; value: T; locked: boolean; onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {(Object.entries(options) as [T, string][]).map(([id, text]) => (
        <label key={id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-workspace px-3 py-2 font-medium text-body has-checked:border-accent has-checked:text-ink">
          <input type="radio" name={name} className="accent-accent" checked={value === id} onChange={() => { if (!locked) onChange(id); }} />
          {text}
        </label>
      ))}
    </div>
  );
}

interface FieldProps {
  name: FieldName;
  label: string;
  note: string;
  value: string;
  placeholder?: string;
  /** More than one line. */
  lines?: number;
  inputMode?: "url";
  error?: string;
  readOnly?: boolean;
  onChange: (value: string) => void;
}

function Field({ label, note, lines, error, onChange, ...input }: FieldProps) {
  const id = useId();
  const shared = {
    ...input, ...literal, id, autoComplete: "off", "aria-invalid": !!error || undefined, "aria-describedby": `${id}-note${error ? ` ${id}-error` : ""}`,
    className: `${field} block w-full ${error ? "border-danger" : ""}`,
  };
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block font-medium text-ink">{label}</label>
      {lines ? <textarea {...shared} rows={lines} onChange={(event) => onChange(event.target.value)} />
        : <input {...shared} onChange={(event) => onChange(event.target.value)} />}
      {error && <p id={`${id}-error`} role="alert" className="text-danger wrap-anywhere">{error}</p>}
      <p id={`${id}-note`} className="text-xs text-muted">{note}</p>
    </div>
  );
}
