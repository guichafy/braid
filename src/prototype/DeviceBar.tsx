import { DraftField } from "./DraftField";
import { deviceSide, MAX_DEVICE_SIDE, type Device } from "./presentationLayout";

/** Orientation of the simulated device and, without a preset, its size. */
export function DeviceBar({ device, onTurn, onResize }: {
  device: Device;
  onTurn: () => void;
  /** Only for a custom size. */
  onResize?: (size: Device) => void;
}) {
  const side = (label: string, name: keyof Device) => onResize && (
    <label className="flex items-center gap-1.5">
      {label}
      <DraftField type="number" min={1} max={MAX_DEVICE_SIDE} step="any" title={`De 1 a ${MAX_DEVICE_SIDE.toLocaleString("pt-BR")} px`}
        className="w-20 tabular-nums" value={device[name]} parse={deviceSide} onCommit={(value) => onResize({ ...device, [name]: value })} />
    </label>
  );
  return (
    <div className="flex h-10 shrink-0 items-center justify-center gap-3 border-b border-line bg-panel px-3 text-xs text-body">
      {side("Largura", "width")}
      {side("Altura", "height")}
      <select aria-label="Orientação" title="Orientação" value={device.width > device.height ? "landscape" : "portrait"} onChange={onTurn}
        className="h-7 rounded-md border border-line bg-workspace px-2 text-xs text-ink">
        <option value="portrait">Retrato</option>
        <option value="landscape">Paisagem</option>
      </select>
    </div>
  );
}
