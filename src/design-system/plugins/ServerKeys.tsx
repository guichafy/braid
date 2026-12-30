import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isOn, itemName, keyState } from "../../lib/agentSetup";
import { api } from "../../lib/tauri";
import type { SetupItem, SetupPackage, ShownProject } from "../../types";
import { button, field, literal } from "../registryUi";
import { ActionButton, Foreign, Refusal } from "./controls";
import type { SetupChanges } from "./useAgentSetup";

/** What the rows need to ask for keys. */
export interface KeyPlace {
  /** What is on the screen. Only a default goes without it. */
  shown: ShownProject | null;
  /** The server, as `<package>/<item>`, whose first field takes the focus. Empty when there is none. */
  wanted: string;
  /** It did. */
  onWanted: () => void;
  /** The key of `<package>/<item>`, a server that is on, was saved, replaced or removed. */
  onChanged: (server: string) => void;
  /** The page itself says when it counts, and not the row. */
  hasBar?: boolean;
  /** Opens the default that gave the package, where its keys are. */
  onDefault?: () => void;
}

interface Props {
  pkg: Pick<SetupPackage, "key" | "digest" | "inDefault" | "byHand">;
  item: SetupItem;
  locked: boolean;
  changes: SetupChanges;
  keys: KeyPlace;
}

/** The only place of the app where a key of an MCP is typed. */
export function ServerKeys({ pkg, item, locked, changes, keys }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const isWanted = keys.wanted === `${pkg.key}/${item.id}`;
  useEffect(() => {
    if (!isWanted) return;
    box.current?.scrollIntoView({ block: "center" });
    box.current?.querySelector("input")?.focus({ preventScroll: true });
    keys.onWanted();
  }, [isWanted]);
  const isOfDefault = pkg.inDefault && changes.scope.kind === "project";
  return (
    <div ref={box} role="group" aria-label={`Chaves de ${itemName(item)}`} className="space-y-3 rounded-lg border border-line bg-workspace p-3">
      {item.keyRefusal ? <p><Foreign>{item.keyRefusal}</Foreign></p> : isOfDefault ? (
        <>
          <p>Este MCP vem do padrão. A chave é informada em Configurações e vale para os projetos que usam esse padrão.</p>
          <ul className="space-y-1">{item.variables.map((name) => <li key={name}><Name item={item} variable={name} /></li>)}</ul>
          {keys.onDefault && <ActionButton label={`Informar em Configurações a chave de ${itemName(item)}`} onClick={keys.onDefault}>Informar em Configurações</ActionButton>}
        </>
      ) : (
        <>
          <p>
            {pkg.byHand && item.remote && "Informe o valor inteiro do cabeçalho, como “Bearer …”. "}
            A chave fica no cofre do sistema deste computador e vai só para este MCP. O Braid não a mostra de novo.
          </p>
          {item.variables.map((name) => (
            <KeyField key={name} {...{ pkg, item, locked, changes, keys }} variable={name} />
          ))}
        </>
      )}
    </div>
  );
}

const states = {
  saved: ["Informada", "text-success"],
  missing: ["Falta", "text-warning"],
  optional: ["Opcional, já tem um valor", "text-muted"],
} as const;

function Name({ item, variable }: { item: SetupItem; variable: string }) {
  const [text, color] = states[keyState(item, variable)];
  return <><Foreign className="font-mono text-ink">{variable}</Foreign> · <span className={`font-medium ${color}`}>{text}</span></>;
}

function KeyField({ pkg, item, variable, locked, changes, keys }: Props & { variable: string }) {
  const isSaved = item.savedKeys.includes(variable);
  const [replacing, setReplacing] = useState(false);
  const [told, setTold] = useState(false);
  const row = useRef<HTMLFormElement>(null);
  // The value is only in the field, and never in the state of the screen.
  const typed = useRef<HTMLInputElement>(null);
  const refocus = useRef(false);
  const at = `${pkg.key}/${item.id}/${variable}`;
  const asks = !isSaved || replacing;
  const pending = changes.pending === at;
  // What had the focus leaves when the field and the buttons change places.
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    row.current?.querySelector<HTMLElement>("input, button")?.focus();
  }, [asks]);

  function turn(on: boolean) {
    refocus.current = true;
    setReplacing(on);
  }

  async function send(value: string) {
    setTold(false);
    refocus.current = true;
    if (await changes.change(at, () => api.setServerKey(changes.scope, keys.shown, pkg, item.id, variable, value))) {
      setReplacing(false);
      if (!isOn(item)) return;
      keys.onChanged(`${pkg.key}/${item.id}`);
      if (!keys.hasBar) setTold(true);
    } else refocus.current = false;
  }

  function save() {
    const input = typed.current;
    if (locked || !input?.value) return;
    const { value } = input;
    input.value = "";
    void send(value);
  }

  const label = `${variable} de ${itemName(item)}`;
  return (
    <form ref={row} className="space-y-1.5" onSubmit={(event) => {
      event.preventDefault();
      save();
    }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="min-w-0 flex-1"><Name item={item} variable={variable} /></p>
        {!asks && (
          <>
            <ActionButton label={`Trocar ${label}`} locked={locked} onClick={() => turn(true)}>Trocar</ActionButton>
            <ActionButton label={`Remover ${label}`} locked={locked} onClick={() => void send("")}>{pending ? "Aguarde…" : "Remover"}</ActionButton>
          </>
        )}
      </div>
      {asks && (
        <div className="flex flex-wrap items-center gap-2">
          <input ref={typed} type="password" className={field + " flex-1"} aria-label={label} {...literal} autoComplete="off" readOnly={locked}
            placeholder={isSaved ? "Novo valor" : "Valor"} onKeyDown={(event) => {
              if (event.key !== "Escape" || !replacing) return;
              // Only this, and not the settings around it.
              event.preventDefault();
              event.stopPropagation();
              turn(false);
            }} />
          <button type="submit" aria-label={`Salvar ${label}`} aria-disabled={locked || undefined}
            className={button + " aria-disabled:cursor-default aria-disabled:opacity-50"}>{pending ? "Aguarde…" : "Salvar"}</button>
          {replacing && <ActionButton label={`Manter ${label}`} locked={locked} onClick={() => turn(false)}>Cancelar</ActionButton>}
        </div>
      )}
      <Refusal at={at} failure={changes.failure} />
      {told && <p role="status" className="text-muted">Vale a partir da próxima conexão do agente.</p>}
    </form>
  );
}
