import { useEffect, useState, type InputHTMLAttributes } from "react";
import { flushSync } from "react-dom";

/** Commits with Enter or when the focus leaves, and only what `parse` accepts. Escape and anything else give the last value back. */
export function DraftField<T extends string | number>({ value, parse, onCommit, className = "", ...input }: {
  value: T | undefined;
  parse: (text: string) => T | null;
  onCommit: (value: T) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const text = String(value ?? "");
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  const next = parse(draft);
  const invalid = draft !== text && next === null;
  const commit = () => {
    if (draft !== text && next !== null && next !== value) onCommit(next);
  };
  return (
    <input {...input} value={draft} aria-invalid={invalid}
      className={`h-7 min-w-0 rounded-md border border-line bg-workspace px-2 text-xs text-ink aria-invalid:border-danger ${className}`}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        // The same key can close the panel and take the focus away, which would commit the draft.
        if (event.key === "Escape" && !event.nativeEvent.isComposing) flushSync(() => setDraft(text));
      }}
      onBlur={() => {
        if (invalid) setDraft(text);
        else commit();
      }} />
  );
}
