// The confidence slider on an answer card: four stops on one hairline track, a glass thumb.
// It snaps to the existing four-level scale (1 Guess … 4 Certain), so calibration stats keep
// their bins. It starts unset, so it never suggests a level; drag, click a stop, or use the keys.
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { CONFIDENCE_LABEL, CONFIDENCE_PROB } from "@shared/stats";
import { GlassLayer } from "../liquid-glass/glass-layer";

const LEVELS = [1, 2, 3, 4] as const;
const MAX = LEVELS.length;
/** Where level `c` sits along the track, 0…1. */
const at = (c: number): number => (c - 1) / (MAX - 1);

export function ConfidenceSlider({
  value,
  onChange,
  onCommit,
  disabled,
}: {
  value: number | null;
  onChange: (level: number) => void;
  /** Enter on the slider: submit with the level that is set. */
  onCommit: () => void;
  disabled?: boolean;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const levelAt = (clientX: number): number => {
    const r = trackRef.current?.getBoundingClientRect();
    if (!r || r.width === 0) return value ?? 1;
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return Math.round(f * (MAX - 1)) + 1;
  };
  const set = (c: number): void => {
    const next = Math.min(MAX, Math.max(1, c));
    if (next !== value) onChange(next);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    setDragging(true);
    set(levelAt(e.clientX));
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    if (dragging) set(levelAt(e.clientX));
  };
  const endDrag = (): void => setDragging(false);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (disabled) return;
    const k = e.key;
    let next: number | null = null;
    if (k === "ArrowRight" || k === "ArrowUp") next = value === null ? 1 : value + 1;
    else if (k === "ArrowLeft" || k === "ArrowDown") next = value === null ? 1 : value - 1;
    else if (k === "Home") next = 1;
    else if (k === "End") next = MAX;
    else if (/^[1-4]$/.test(k)) next = Number(k);
    else if (k === "Enter" && value !== null) {
      e.preventDefault();
      onCommit();
      return;
    }
    if (next === null) return;
    e.preventDefault();
    set(next);
  };

  const f = value === null ? 0 : at(value);
  return (
    <div
      className={`conf-slider${value === null ? " unset" : ""}${dragging ? " dragging" : ""}`}
      aria-disabled={disabled || undefined}
    >
      <div
        ref={trackRef}
        className="conf-track"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="How sure are you?"
        aria-valuemin={1}
        aria-valuemax={MAX}
        aria-valuenow={value ?? undefined}
        aria-valuetext={
          value === null
            ? "Not set"
            : `${CONFIDENCE_LABEL[value]}, about ${Math.round(CONFIDENCE_PROB[value] * 100)}%`
        }
        aria-disabled={disabled || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={onKeyDown}
        style={{ ["--conf-f" as string]: f }}
      >
        <span className="conf-rail" aria-hidden />
        <span className="conf-fill" aria-hidden />
        {LEVELS.map((c) => (
          <span
            key={c}
            aria-hidden
            className={`conf-tick${value !== null && c <= value ? " on" : ""}`}
            style={{ left: `${at(c) * 100}%` }}
          />
        ))}
        <span className="conf-thumb" data-glass-host="" aria-hidden>
          <GlassLayer material="tinted" trigger=".conf-track" pull={false} disabled={disabled} />
        </span>
      </div>
      <div className="conf-stops">
        {LEVELS.map((c) => (
          <button
            key={c}
            type="button"
            tabIndex={-1}
            className={`conf-stop${c === value ? " on" : ""}`}
            style={{ left: `${at(c) * 100}%` }}
            disabled={disabled}
            onClick={() => set(c)}
          >
            <span className="t">{CONFIDENCE_LABEL[c]}</span>
            <span className="p">~{Math.round(CONFIDENCE_PROB[c] * 100)}%</span>
          </button>
        ))}
      </div>
    </div>
  );
}
