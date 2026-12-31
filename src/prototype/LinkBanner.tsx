import { useEffect, useState } from "react";
import { Copy, ExternalLink, X } from "lucide-react";
import { addressOf } from "../lib/prototype";
import { openExternalUrl } from "../lib/tauri";
import type { PrototypeLink } from "../types";

const button = "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 font-medium text-body hover:bg-hover hover:text-ink";

/** Shows the address of an "open link" action. The file is not trusted, so nothing opens without a click here. */
export function LinkBanner({ link, onDismiss }: { link?: PrototypeLink; onDismiss: () => void }) {
  const address = link && addressOf(link);
  const [note, setNote] = useState("");
  useEffect(() => setNote(""), [link]);
  const run = async (action: () => Promise<void>, done: string, failure: string) => {
    try {
      await action();
      setNote(done);
    } catch {
      setNote(failure);
    }
  };
  // The status stays mounted, because screen readers only announce changes to a region they already know.
  return (
    <div className={link ? "flex shrink-0 flex-wrap items-center justify-center gap-x-1 gap-y-1 border-t border-line bg-panel px-3 py-1.5 text-xs text-body" : "sr-only"}>
      <p role="status" className="braid-scroll mr-1 max-h-16 min-w-0 overflow-auto break-all">
        {link && (address ? <>Link do protótipo: <strong className="font-medium text-ink">{address}</strong></>
          : "O endereço deste link não pode ser aberto. Só http e https funcionam, sem usuário e senha.")}
        {note && ` ${note}`}
      </p>
      {address && <>
        <button type="button" className={button}
          onClick={() => void run(() => openExternalUrl(address), "", "Não foi possível abrir o navegador.")}>
          <ExternalLink size={13} aria-hidden="true" /> Abrir
        </button>
        <button type="button" className={button}
          onClick={() => void run(() => navigator.clipboard.writeText(address), "Endereço copiado.", "Não foi possível copiar o endereço.")}>
          <Copy size={13} aria-hidden="true" /> Copiar
        </button>
      </>}
      {link && (
        <button type="button" className={button} aria-label="Dispensar aviso" title="Dispensar aviso" onClick={onDismiss}>
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
