import { useEffect, useMemo, useRef, useState } from "react";
import type { FigNode } from "../types";
import { api } from "../lib/tauri";
import { applyPresentationBoxes, preparePresentation, sameLayers, type Device, type PresentationBox } from "./presentationLayout";

export function usePresentationLayout(screen: FigNode | null, device: Device | null, changed: boolean) {
  const width = device?.width;
  const height = device?.height;
  const request = useMemo(() => {
    if (!screen) return null;
    const size = width != null && height != null ? { width, height } : null;
    return { ...preparePresentation(screen, size, changed), size };
  }, [screen, width, height, changed]);
  const [result, setResult] = useState<{ turn: number; request: NonNullable<typeof request>; screen: FigNode; boxes?: PresentationBox[]; error: string | null } | null>(null);
  const turns = useRef(0);

  useEffect(() => {
    if (!request?.layers.length) return;
    const turn = ++turns.current;
    let stale = false;
    const frame = requestAnimationFrame(() => {
      void api.layoutPresentation(request.layers).then((boxes) => {
        const screen = applyPresentationBoxes(request.screen, boxes, request.size, request.viewport);
        // During a long drag no answer is ever the current one, so an earlier one also counts until a newer one comes.
        setResult((old) => (old && old.turn > turn ? old : { turn, request, screen, boxes, error: null }));
      }).catch(() => {
        if (!stale) setResult({ turn, request, screen: request.screen, error: "Não foi possível recalcular o layout desta tela." });
      });
    });
    return () => {
      stale = true;
      cancelAnimationFrame(frame);
    };
  }, [request]);

  // While the answer does not come, the layers stay where the last one put them, and not where the document has them.
  const waiting = useMemo(() => {
    if (!request?.layers.length || !result?.boxes || result.request === request) return null;
    const { size, screen: last } = result.request;
    return size?.width === width && size?.height === height && sameLayers(last, request.screen)
      ? applyPresentationBoxes(request.screen, result.boxes, request.size, request.viewport) : null;
  }, [request, result]);

  return result?.request === request
    ? { screen: result.screen, error: result.error, pending: false }
    : { screen: waiting ?? request?.screen ?? null, error: request?.error ?? null, pending: !!request?.layers.length };
}
