import { useEffect, useState } from "react";
import { shortest } from "../lib/prototypeState";
import type { RgbaColor } from "../types";

export const field = "w-full rounded-md border border-line bg-workspace px-2 py-1.5 text-xs text-ink";
export const smallButton = "flex items-center justify-center gap-1.5 rounded-md border border-line bg-workspace px-2 py-1.5 text-[11px] font-medium text-body hover:border-edge hover:text-ink disabled:hover:border-line";

/**
 * Text committed on Enter or blur, so typing does not fill the undo history. A number stays between `min` and `max`.
 * `verbatim` also keeps spaces and an empty text.
 */
export function DraftInput({ value: saved, verbatim, onCommit, ...props }: {
  value: string;
  verbatim?: boolean;
  onCommit: (value: string) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const value = props.type === "number" ? String(shortest(Number(saved))) : saved;
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const next = props.type === "number" ? String(Math.min(Number(props.max), Math.max(Number(props.min), Number(draft) || 0))) : verbatim ? draft : draft.trim();
  return (
    <input {...props} className={field} value={draft} onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if ((verbatim || draft.trim()) && next !== value) onCommit(next);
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

/** The opacity stays the same. */
export function ColorInput({ color, onChange }: { color: RgbaColor; onChange: (color: RgbaColor, live: boolean) => void }) {
  return (
    <input type="color" className="h-7 w-full cursor-pointer rounded border border-edge bg-transparent p-0"
      value={"#" + [color.r, color.g, color.b].map((n) => Math.round(n * 255).toString(16).padStart(2, "0")).join("")}
      onChange={(event) => {
        const [r, g, b] = event.target.value.slice(1).match(/../g)!.map((pair) => parseInt(pair, 16) / 255);
        onChange({ ...color, r, g, b }, true);
      }} />
  );
}
