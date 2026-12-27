const MIN_MS = 3_500;
const MAX_MS = 10_000;
const MS_PER_CHARACTER = 60;

/** How long a notice stays on the screen, so that a long one can be read to the end. */
export const noticeDuration = (text: string): number =>
  Math.min(MAX_MS, Math.max(MIN_MS, text.length * MS_PER_CHARACTER));
