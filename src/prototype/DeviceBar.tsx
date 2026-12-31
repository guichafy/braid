import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { deviceSide, MAX_DEVICE_SIDE, type Device } from "./presentationLayout";

/** Orientation of the simulated device and, without a preset, its size. */
export function DeviceBar({ device, onTurn, onResize }: {
  device: Device;
  onTurn: () => void;
  /** Only for a custom size. */
  onResize?: (size: Device) => void;
}) {
  return (
    <div className="flex h-10 shrink-0 items-center justify-center gap-3 border-b border-line bg-panel px-3 text-xs text-body">
      {onResize && <>
        <SideField label="Largura" value={device.width} onCommit={(width) => onResize({ ...device, width })} />
        <SideField label="Altura" value={device.height} onCommit={(height) => onResize({ ...device, height })} />
      </>}
      <select aria-label="Orientação" title="Orientação" value={device.width > device.height ? "landscape" : "portrait"} onChange={onTurn}
        className="h-7 rounded-md border border-line bg-workspace px-2 text-xs text-ink">
        <option value="portrait">Retrato</option>
        <option value="landscape">Paisagem</option>
      </select>
    </div>
  );
}

function SideField({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const side = deviceSide(draft);
  const commit = () => {
    if (side !== null && side !== value) onCommit(side);
  };
  return (
    <label className="flex items-center gap-1.5">
      {label}
      <input type="number" min={1} max={MAX_DEVICE_SIDE} step="any" value={draft} aria-invalid={side === null}
        title={`De 1 a ${MAX_DEVICE_SIDE.toLocaleString("pt-BR")} px`}
        className="h-7 w-20 rounded-md border border-line bg-workspace px-2 text-xs text-ink tabular-nums aria-invalid:border-danger"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          // The same key can close the drawer and take the focus away, which would commit the draft.
          if (event.key === "Escape" && !event.nativeEvent.isComposing) flushSync(() => setDraft(String(value)));
        }}
        onBlur={() => {
          if (side === null) setDraft(String(value));
          else commit();
        }} />
    </label>
  );
}
