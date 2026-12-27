import { useEffect, useRef, useState } from "react";
import { api } from "../lib/tauri";
import type { LocalGroup } from "../lib/componentLibrary";
import type { LibraryChoice, LibraryState } from "../types";
import { control } from "./LibraryGallery";

interface Props {
  groups: LocalGroup[];
  library: LibraryState;
  onChange: (next: LibraryState) => void;
  onClose: () => void;
}

export function LibraryManage({ groups, library, onChange, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  async function change(key: string, choice: LibraryChoice | null) {
    setSaving(true);
    setFailed(false);
    try { onChange(await api.setLibraryChoice(library.scope, key, choice)); }
    catch { setFailed(true); }
    finally { setSaving(false); }
  }
  const matches = groups.filter(({ root }) => (root.name + " " + root.filePath).toLowerCase().includes(query.toLowerCase()));
  return <dialog ref={dialog} aria-label="Gerenciar biblioteca" className="figmify-dialog gap-4 p-5!"
    onKeyDown={e => e.stopPropagation()} onCancel={e => saving ? e.preventDefault() : onClose()}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-base font-semibold">Gerenciar biblioteca</h2>
      <button className={control} disabled={saving} onClick={onClose}>Fechar</button>
    </div>
    <p className="text-muted">As escolhas valem para este projeto e perfil neste computador. Use Automático para voltar à detecção do Figmify.</p>
    <input type="search" aria-label="Buscar arquivo ou export" placeholder="Buscar arquivo ou export…"
      className="rounded-lg border border-line bg-workspace p-2" value={query} onChange={e => setQuery(e.target.value)} />
    {failed && <p role="alert" className="text-danger">Não foi possível salvar. Confira se o export ainda existe.</p>}
    <ul className="figmify-scroll divide-y divide-line overflow-y-auto">
      {matches.map(({ key, root, reason, visible }) => <li key={key} className="flex items-center gap-3 py-3 pr-1">
        <div className="min-w-0 flex-1 wrap-anywhere">
          <strong>{root.name}</strong> · {root.exportType === "default" ? "Padrão" : "Nomeado"}
          <code className="my-1 block text-[11px] text-accent">{root.filePath}</code>
          <span className="text-muted">{visible ? "Visível" : "Oculto"} · {reason}</span>
        </div>
        <select className={control} disabled={saving} value={library.choices[key] ?? ""}
          aria-label={`Exibição de ${root.name} em ${root.filePath}`}
          onChange={e => void change(key, e.target.value as LibraryChoice || null)}>
          <option value="">Automático</option>
          <option value="include">Incluir</option>
          <option value="hide">Ocultar</option>
        </select>
      </li>)}
      {!matches.length && <li>Nenhum export encontrado.</li>}
    </ul>
  </dialog>;
}
