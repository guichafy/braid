import { useEffect, useState } from "react";
import { formatElapsed } from "./turn";

/** Outside the status text, so that screen readers do not announce every second. */
export function Elapsed({ since, title }: { since: number; title: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="shrink-0 whitespace-nowrap tabular-nums text-muted" title={title}>{formatElapsed(now - since)}</span>;
}
