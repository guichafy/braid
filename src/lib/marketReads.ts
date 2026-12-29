import type { UnavailableSource } from "../types/index.ts";

/** GitHub answers 60 questions an hour to a computer without an account, and the reviews need them too. */
const lifetime = 60 * 60 * 1000;

/** When each source was read, and why it failed. It is outside the screens, so that a visit does not read all of them
 *  again. One that failed also waits, because the limit of GitHub is the usual reason. */
export function marketReads(refresh: (sources: string[]) => Promise<UnavailableSource[]>, now = () => Date.now()) {
  const done = new Map<string, { at: number; reason?: string }>();
  const reading = new Set<string>();
  let last: Promise<void> = Promise.resolve();

  function isRecent(source: string) {
    const age = now() - (done.get(source)?.at ?? -Infinity);
    return age >= 0 && age < lifetime;
  }

  return {
    isRecent: (sources: string[]) => sources.every(isRecent),
    failures: (sources: string[]): UnavailableSource[] => sources.flatMap((source) => {
      const reason = done.get(source)?.reason;
      return reason ? [{ source, reason }] : [];
    }),
    /** It was read in another way. */
    record(source: string, reason?: string) {
      done.set(source, { at: now(), reason });
    },
    /** The next read asks for it. An answer that is on its way does not count, because the backend leaves it out. */
    forget(source: string) {
      done.delete(source);
      reading.delete(source);
    },
    clear() {
      done.clear();
      reading.clear();
    },
    /** Reads the ones without a recent read, or all of them when the person asks. One read at a time, so that a second
     *  screen uses the first one. */
    read(sources: string[], again = false): Promise<void> {
      const next = last.then(async () => {
        const wanted = again ? sources : sources.filter((source) => !isRecent(source));
        if (!wanted.length) return;
        for (const source of wanted) reading.add(source);
        const failed = await refresh(wanted);
        const at = now();
        for (const source of wanted) {
          if (reading.delete(source)) done.set(source, { at, reason: failed.find((it) => it.source === source)?.reason });
        }
      });
      last = next.catch(() => {});
      return next;
    },
  };
}
