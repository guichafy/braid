import { createContext, useContext, useEffect, useRef, useState, type CSSProperties } from "react";
import { api } from "../lib/tauri";
import { button, primary } from "./registryUi";
import type { ExampleOffer, LibraryExample } from "../types";

export const ExampleContext = createContext<{
  scope: string; configRevision: string; generating?: string; versions: Record<string, number>;
}>({ scope: "", configRevision: "", versions: {} });

// Match the complete ID so homonyms from other sources never borrow an example.
const captures = import.meta.glob<string>("./registry-examples/*/*.webp", {
  eager: true, import: "default", query: "?no-inline",
});

export function bundledExample(id: string) {
  const path = "./registry-examples/" + id.slice(1);
  const light = captures[path + "-light.webp"];
  const dark = captures[path + "-dark.webp"];
  return light && dark ? { light, dark } : null;
}

// Cupertino's macos-theme needs CSS outside the isolated runtime. Only link
// known public demos, never a project registry address or an arbitrary slug.
export function externalDemo(id: string) {
  const slug = /^@cupertinoui\/([a-z0-9-]+)$/.exec(id)?.[1];
  return slug && bundledExample(id) ? "https://www.cupertino-ui.com/docs/components/" + slug : null;
}

export function RegistryExample({ id, detail = false }: { id: string; detail?: boolean }) {
  const { scope, configRevision, generating, versions } = useContext(ExampleContext);
  const bundled = bundledExample(id);
  const [cached, setCached] = useState<{ key: string; image: LibraryExample }>();
  const key = JSON.stringify([scope, configRevision, id]);
  useEffect(() => {
    if (bundled || !scope) return;
    let current = true;
    void api.libraryExample(scope, configRevision, id).then(image => {
      if (current && image) setCached({ key, image: {
        light: "data:image/webp;base64," + image.light, dark: "data:image/webp;base64," + image.dark,
      } });
    }).catch(() => {});
    return () => { current = false; };
  }, [key, versions[id]]);
  const example = bundled ?? (cached?.key === key ? cached.image : null);
  if (!example && generating && id.startsWith(generating + "/")) return <span>Gerando prévia…</span>;
  if (!example) return <span className="max-w-md">{detail ?
    "Sem captura disponível. Para gerar a prévia, o Braid precisa do Chrome ou Chromium e de um exemplo público compatível." :
    "Sem miniatura"}</span>;
  const { light, dark } = example;

  return <div role="img" aria-label={`Exemplo de ${id}`}
    className={"absolute inset-0 flex justify-center bg-white " +
      (id.startsWith("@cupertinoui/") ? "[[data-theme=dark]_&]:bg-[#1e1f20]" : "[[data-theme=dark]_&]:bg-[#0a0a0a]")}>
    <div className="h-full w-full max-w-2xl bg-(image:--example-light) bg-contain bg-center bg-no-repeat [[data-theme=dark]_&]:bg-(image:--example-dark)"
      style={{ "--example-light": `url("${light}")`, "--example-dark": `url("${dark}")` } as CSSProperties} />
  </div>;
}

export function ExampleConsent({ offer, decide }: {
  offer: ExampleOffer & { source: string }; decide: (allow: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const count = offer.items.length;
  return <dialog ref={dialog} aria-labelledby="example-consent-title" className="braid-dialog max-w-lg! gap-4 p-5! text-xs leading-relaxed"
    onKeyDown={event => event.stopPropagation()} onCancel={() => decide(false)}>
    <h2 id="example-consent-title" className="break-all text-base font-semibold">Gerar prévias com JavaScript de {offer.source}?</h2>
    <p>Para capturar {count === 1 ? "1 componente" : count + " componentes"}, o Braid pode executar scripts da documentação
      em um Chrome temporário e isolado, sem rede, acesso ao projeto ou à sua sessão pessoal.</p>
    {offer.components.length > 0 && <p>Se a demonstração não funcionar, os itens indicados podem executar o código do componente
      e suas dependências no mesmo tipo de isolamento. O npm baixa ferramentas e pacotes verificados em uma pasta temporária.</p>}
    <details className="min-h-0 overflow-auto rounded-lg border border-line bg-workspace px-3 py-2">
      <summary className="cursor-pointer font-medium">Componentes deste lote</summary>
      <ul className="mt-2 break-all font-mono text-muted">{offer.items.map(item => <li key={item}>{item}{offer.components.includes(item) && " · código do componente"}</li>)}</ul>
    </details>
    <p className="text-muted">Autorize apenas se confiar nessa origem. A permissão vale só para esta captura e não altera o projeto.
      Se recusar, as imagens já disponíveis serão mantidas.</p>
    <div className="flex flex-wrap justify-end gap-2">
      <button className={button} onClick={() => decide(false)}>Agora não</button>
      <button className={primary} onClick={() => decide(true)}>Autorizar e gerar prévias</button>
    </div>
  </dialog>;
}
