import { useEffect, useState } from "react";

export const field = "w-full rounded-md border border-line bg-workspace px-2 py-1.5 text-xs text-ink";
export const smallButton = "flex items-center justify-center gap-1.5 rounded-md border border-line bg-workspace px-2 py-1.5 text-[11px] font-medium text-body hover:border-edge hover:text-ink disabled:hover:border-line";

/** The file has 32-bit numbers, so 0.1 comes back as 0.10000000149011612. */
function shortest(text: string): string {
  const number = Number(text);
  const short = [6, 7, 8, 9].map((digits) => Number(number.toPrecision(digits))).find((item) => Math.fround(item) === number);
  return short === undefined ? text : String(short);
}

/** Text committed on Enter or blur, so typing does not fill the undo history. A number stays between `min` and `max`. */
export function DraftInput({ value: saved, onCommit, ...props }: {
  value: string;
  onCommit: (value: string) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const value = props.type === "number" ? shortest(saved) : saved;
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const next = props.type === "number" ? String(Math.min(Number(props.max), Math.max(Number(props.min), Number(draft) || 0))) : draft.trim();
  return (
    <input {...props} className={field} value={draft} onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (draft.trim() && next !== value) onCommit(next);
        else setDraft(value);
      }}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
  );
}

export function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0 flex-1">
      <span className="mb-1 block text-[11px] text-muted">{label}</span>
      {children}
    </label>
  );
}
