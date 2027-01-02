import { ChevronLeft, ChevronRight, Play, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DomSvgRenderer } from "../canvas/DomSvgRenderer";
import type { ParsedFigDocument } from "../types";
import { slideFrames } from "./slideFrames";

export { isPresentation, presentationName } from "./slideFrames";

export function Slides({ doc, frameId }: { doc: ParsedFigDocument; frameId?: string | null }) {
  const slides = slideFrames(doc);
  const [current, setCurrent] = useState<string | null>(null);
  const index = Math.max(0, slides.findIndex(slide => slide.id === current));
  const slide = slides[index];
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const board = stage.current;
    const viewer = dialog.current;
    if (!board || !viewer || !slide || !current) return;
    if (!viewer.open) viewer.showModal();
    const fit = () => setScale(Math.min(board.clientWidth / slide.width, board.clientHeight / slide.height));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(board);
    return () => observer.disconnect();
  }, [current, slide]);

  function move(step: number) {
    const next = slides[index + step];
    if (next) setCurrent(next.id);
  }

  return (
    <>
      <button type="button" aria-label="Apresentar slides" disabled={!slide}
        title={slide ? "Apresentar slides" : "Crie um frame visível para apresentar"}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-1 text-xs text-ink hover:bg-hover disabled:opacity-50"
        onClick={() => setCurrent(slides.find(item => item.id === frameId)?.id ?? slides[0].id)}>
        <Play size={14} /><span className="hidden xl:inline">Apresentar</span>
      </button>
      {current && slide && createPortal(
        <dialog ref={dialog} aria-label={doc.name} className="braid-dialog overflow-hidden"
          style={{ maxWidth: "calc(100vw - 48px)", height: "calc(100vh - 48px)" }}
          onClose={() => setCurrent(null)}
          onKeyDown={event => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              move(event.key === "ArrowLeft" ? -1 : 1);
            }
            event.stopPropagation();
          }}>
          <div ref={stage} className="grid min-h-0 flex-auto place-items-center overflow-hidden bg-black">
            <div className="relative isolate overflow-hidden bg-white" style={{ width: slide.width * scale, height: slide.height * scale }}>
              <DomSvgRenderer rootFrame={slide} images={doc.images} zoom={scale} pan={{ x: 0, y: 0 }}
                optimisticRect={null} editingTextNodeId={null} />
            </div>
          </div>
          <footer className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 py-2 text-xs text-ink">
            <span className="truncate">{slide.name}</span>
            <div className="flex items-center gap-2">
              {/* A disabled native button would drop keyboard focus at either end. */}
              <button type="button" aria-label="Anterior" aria-disabled={!index} onClick={() => move(-1)}
                className="rounded-md p-2 hover:bg-hover aria-disabled:opacity-40"><ChevronLeft size={16} /></button>
              <span role="status" className="tabular-nums">{index + 1} / {slides.length}</span>
              <button type="button" aria-label="Próximo" aria-disabled={!slides[index + 1]} onClick={() => move(1)}
                className="rounded-md p-2 hover:bg-hover aria-disabled:opacity-40"><ChevronRight size={16} /></button>
            </div>
            <button type="button" className="flex items-center gap-2 justify-self-end rounded-md px-3 py-2 hover:bg-hover"
              onClick={() => dialog.current?.close()}><X size={14} />Sair</button>
          </footer>
        </dialog>, document.body,
      )}
    </>
  );
}
