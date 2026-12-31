import { useEffect, useMemo, useRef, useState } from "react";
import { FileCode2, X } from "lucide-react";
import { embed, type FigImages } from "../lib/figImages";
import { layerTrail } from "../lib/interactive";
import { framesIn, startingScreen, startsOf } from "../lib/prototype";
import { pageScreens } from "../lib/presentation";
import { clipboardError } from "../lib/figmaClipboard";
import { api, pickExportAssetDialog } from "../lib/tauri";
import type { FigNode, ParsedFigDocument } from "../types";
import { drawnPaints, fileWarnings, flowScreens, leftOut, prototypeHtml } from "./htmlExport";
import { fileDevice } from "./presentationLayout";

// The limits of figma/exporter/paints.rs and figma/cli.rs.
const MAX_SIDE = 16_384;
const MAX_PIXELS = 16_777_216;
const MAX_TOTAL = 64 * 1024 * 1024;

function pixelsOf(url: string): Promise<number> {
  const image = new Image();
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image.naturalWidth * image.naturalHeight);
    image.onerror = reject;
    image.src = url;
  });
}

/** Everything of `screens` in one file, or an error that says which limit it passes. */
async function buildFile(doc: ParsedFigDocument, page: FigNode, screens: FigNode[], title: string, steps: boolean): Promise<string> {
  const large = screens.find(({ width, height }) => Math.max(width, height) > MAX_SIDE || width * height > MAX_PIXELS);
  if (large) throw new Error(`A tela “${large.name}” passa de 16.384 px em um lado ou de 16 megapixels.`);
  const smaller = "Escolha um fluxo com menos telas.";
  const images: FigImages = {};
  let [bytes, pixels] = [0, 0];
  for (const screen of screens) {
    for (const { layer, paint } of drawnPaints(screen)) {
      const hash = paint.paintType === "IMAGE" && paint.imageHash;
      if (!hash || images[hash] || !doc.images[hash]) continue;
      const unreadable = () => new Error(`A imagem da camada “${layer.name}”, na tela “${screen.name}”, não pôde ser lida. Troque a imagem em Design e tente de novo.`);
      const url = await embed(doc.images[hash]).catch(() => { throw unreadable(); });
      bytes += url.length;
      if (bytes > MAX_TOTAL) throw new Error(`As imagens passam de 64 MiB. ${smaller}`);
      const size = await pixelsOf(url).catch(() => { throw unreadable(); });
      pixels += size;
      if (size > MAX_PIXELS || pixels > MAX_TOTAL) throw new Error(`As imagens passam do limite de pixels. ${smaller}`);
      images[hash] = url;
    }
  }
  const html = prototypeHtml({ title, page, screens, doc, images, steps });
  if (new Blob([html]).size > MAX_TOTAL) throw new Error(`O arquivo passa de 64 MiB. ${smaller}`);
  return html;
}

export function ExportPrototype({ doc, node }: { doc: ParsedFigDocument; node: FigNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
        className="flex w-full items-center justify-center gap-1.5 rounded-md border border-line bg-workspace px-2 py-1.5 text-[11px] font-medium text-body hover:border-edge hover:text-ink">
        <FileCode2 size={13} aria-hidden="true" /> Exportar em HTML
      </button>
      {open && <ExportDialog doc={doc} node={node} onClose={() => setOpen(false)} />}
    </>
  );
}

function ExportDialog({ doc, node, onClose }: { doc: ParsedFigDocument; node: FigNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const flows = startsOf(doc);
  const [start, setStart] = useState(() => {
    const id = startingScreen(doc, node.id);
    return flows.some((flow) => flow.screenId === id) ? id! : "";
  });
  const [status, setStatus] = useState<{ saving?: boolean; error?: string; saved?: string }>({});
  useEffect(() => dialog.current?.showModal(), []);

  const current = doc.pages.find((page) => layerTrail(page, node.id).length) ?? doc.pages[0];
  const flow = flows.find((item) => item.screenId === start);
  const { screens, page, warnings } = useMemo(() => {
    const screens = start ? flowScreens(doc, start) : pageScreens(current);
    const page = start ? doc.pages.find((item) => framesIn(item).some((screen) => screen.id === start))! : current;
    const others = start ? leftOut(doc, start, screens) : [];
    return { screens, page, warnings: [
      ...(others.length ? [`Nenhum clique do arquivo leva a estas telas, que ficam de fora: ${others.map((screen) => screen.name).join(", ")}.`] : []),
      ...fileWarnings(screens, doc, doc.images),
    ] };
  }, [doc, start, current]);
  const device = fileDevice(page);

  async function save() {
    setStatus({ saving: true });
    try {
      const name = flow?.name ?? page.name;
      const payload = await buildFile(doc, page, screens, name, !start);
      // The person closed this dialog in the meantime.
      if (!dialog.current?.open) return;
      const path = await pickExportAssetDialog(name, "html");
      if (!path) return setStatus({});
      const saved = await api.exportAssetFile({ path, format: "html", payload, widthPt: 1, heightPt: 1, pixelWidth: 1, pixelHeight: 1 });
      setStatus({ saved: saved.path });
    } catch (error) {
      setStatus({ error: error instanceof Error ? error.message : clipboardError(error) });
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="export-prototype-title" className="braid-dialog text-xs"
      style={{ maxWidth: "min(560px, calc(100vw - 32px))" }} onClose={onClose} onKeyDown={(event) => event.stopPropagation()}>
      <div className="flex shrink-0 items-start gap-3 px-5 pt-5 pb-4">
        <div className="min-w-0 space-y-1.5">
          <h2 id="export-prototype-title" className="text-base font-semibold">Exportar em HTML</h2>
          <p className="leading-relaxed text-muted">
            Um único arquivo, que abre no navegador sem internet. Os cliques que levam a uma tela, voltam e abrem, trocam ou fecham
            overlays funcionam, sem animações. Os textos usam as fontes do computador que abrir o arquivo.
          </p>
        </div>
        <button type="button" aria-label="Fechar" onClick={() => dialog.current?.close()}
          className="ml-auto rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="shrink-0 space-y-2 px-5 pb-4">
        <label className="block">
          <span className="mb-1 block text-[11px] text-muted">Conteúdo</span>
          <select value={start} disabled={status.saving} onChange={(event) => { setStart(event.target.value); setStatus({}); }}
            className="w-full rounded-md border border-line bg-workspace px-2 py-1.5 text-xs text-ink">
            {flows.map((item) => <option key={item.screenId} value={item.screenId}>Fluxo · {item.name}</option>)}
            <option value="">Página · {current.name}</option>
          </select>
        </label>
        <p className="text-muted">
          {screens.length === 1 ? "1 tela" : `${screens.length} telas`}
          {!start && screens.length > 1 && ", com botões para passar de uma à outra"}
          {device && `. Dispositivo: ${device.label} (${Math.round(device.width)}×${Math.round(device.height)})`}
        </p>
      </div>
      {warnings.length > 0 && (
        <div className="flex min-h-0 flex-col border-t border-line">
          <h3 id="export-prototype-warnings" className="shrink-0 px-5 pt-3 pb-2 font-semibold">O que não funciona no arquivo</h3>
          <ul aria-labelledby="export-prototype-warnings" tabIndex={0}
            className="braid-scroll max-h-56 min-h-0 list-disc space-y-1 overflow-y-auto pr-5 pb-3 pl-9 leading-relaxed text-body">
            {warnings.map((warning, index) => <li key={index} className="wrap-anywhere">{warning}</li>)}
          </ul>
        </div>
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-4 font-medium">
        {status.error && <p role="alert" className="mr-auto min-w-0 basis-full wrap-anywhere text-danger">{status.error}</p>}
        {status.saved && <p role="status" className="mr-auto min-w-0 basis-full wrap-anywhere text-body">Arquivo salvo em {status.saved}</p>}
        <button type="button" className="rounded-lg px-4 py-2 hover:bg-hover" onClick={() => dialog.current?.close()}>
          {status.saved ? "Concluir" : "Cancelar"}
        </button>
        <button type="button" disabled={status.saving || !screens.length} onClick={() => void save()}
          className="rounded-lg bg-action px-4 py-2 text-white hover:bg-action-hover disabled:opacity-50">
          {status.saving ? "Exportando…" : "Exportar"}
        </button>
      </div>
    </dialog>
  );
}
