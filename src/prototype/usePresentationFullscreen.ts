import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { api, isTauriRuntime } from "../lib/tauri";

const failure = "Não foi possível alterar o modo de tela cheia.";

export function usePresentationFullscreen() {
  const native = isTauriRuntime();
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setError] = useState<string | null>(null);
  const initial = useRef<boolean | null>(null);
  const current = useRef(false);
  const pending = useRef<Promise<void> | null>(null);

  useEffect(() => {
    let closed = false;
    const sync = async () => {
      if (pending.current) return;
      try {
        const value = native ? await api.isFullscreen() : !!document.fullscreenElement;
        if (closed || pending.current) return;
        initial.current ??= value;
        current.current = value;
        setFullscreen(value);
      } catch {
        setError(failure);
      }
    };
    void sync();
    window.addEventListener("resize", sync);
    document.addEventListener("fullscreenchange", sync);
    return () => {
      closed = true;
      window.removeEventListener("resize", sync);
      document.removeEventListener("fullscreenchange", sync);
      // A close request can race the window manager's response.
      void Promise.resolve(pending.current).then(() => {
        if (initial.current === null || initial.current === current.current) return;
        if (native) return api.setFullscreen(initial.current);
        if (document.fullscreenElement) return document.exitFullscreen();
      }).catch(() => {});
    };
  }, [native]);

  const toggleFullscreen = () => {
    if (pending.current) return;
    const change = async () => {
      if (initial.current === null) initial.current = current.current = native ? await api.isFullscreen() : !!document.fullscreenElement;
      const next = !current.current;
      if (native) await api.setFullscreen(next);
      // A dialog cannot itself be the target of requestFullscreen.
      else if (next) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
      current.current = next;
      setFullscreen(next);
      setError(null);
    };
    pending.current = change().catch(() => setError(failure)).finally(() => { pending.current = null; });
  };

  const onFullscreenCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    if (!fullscreen || fullscreenError) return;
    event.preventDefault();
    toggleFullscreen();
  };
  return { fullscreen, toggleFullscreen, fullscreenError, onFullscreenCancel };
}
