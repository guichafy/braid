import { useEffect, useMemo, useState } from "react";
import type { FigNode } from "../types";
import { api } from "../lib/tauri";
import { applyPresentationBoxes, preparePresentation, type Device } from "./presentationLayout";

export function usePresentationLayout(screen: FigNode | null, device: Device | null, changed: boolean) {
  const width = device?.width;
  const height = device?.height;
  const request = useMemo(() => {
    if (!screen) return null;
    const size = width != null && height != null ? { width, height } : null;
    return { ...preparePresentation(screen, size, changed), size };
  }, [screen, width, height, changed]);
  const [result, setResult] = useState<{ request: typeof request; screen: FigNode; error: string | null } | null>(null);

  useEffect(() => {
    if (!request?.layers.length) return;
    let stale = false;
    const frame = requestAnimationFrame(() => {
      void api.layoutPresentation(request.layers).then((boxes) => {
        if (stale) return;
        const screen = applyPresentationBoxes(request.screen, boxes, request.size, request.viewport);
        setResult({ request, screen, error: null });
      }).catch(() => {
        if (!stale) setResult({ request, screen: request.screen, error: "Não foi possível recalcular o layout desta tela." });
      });
    });
    return () => {
      stale = true;
      cancelAnimationFrame(frame);
    };
  }, [request]);

  return result?.request === request
    ? { screen: result.screen, error: result.error, pending: false }
    : { screen: request?.screen ?? null, error: request?.error ?? null, pending: !!request?.layers.length };
}
