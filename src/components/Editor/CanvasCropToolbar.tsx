import { useRef, useState } from 'react';
import { useGestureStore } from '../../stores/gestureStore';
import { CONTENT_ROTATION_MAX, clampContentRotation } from '../../utils/contentRotation';
import { formatKeystroke } from '../../utils/keyboardShortcuts/keystroke';

const CANCEL_TITLE = `Cancel crop (${formatKeystroke('escape')})`;
const APPLY_TITLE = `Apply crop (${formatKeystroke('enter')})`;

/**
 * Enter in a toolbar number field should commit the field, not apply the
 * crop: CropOverlay's Enter listener is on window (bubble), so stopping the
 * event at the input keeps it from getting there.
 */
function stopEnterReachingCropOverlay(e: React.KeyboardEvent<HTMLInputElement>) {
  if (e.key === 'Enter') e.stopPropagation();
}

interface CanvasCropToolbarProps {
  cropAspectRatio: number | null;
  showCustomRatio: boolean;
  customRatioWidth: string;
  customRatioHeight: string;
  croppingFullBounds: { width: number; height: number } | null;
  // Content rotation (Straighten), degrees ±CONTENT_ROTATION_MAX
  contentRotation: number;
  onContentRotationChange: (deg: number) => void;
  onRatioChange: (ratio: number | null) => void;
  onCustomRatioToggle: () => void;
  onCustomWidthChange: (value: string) => void;
  onCustomHeightChange: (value: string) => void;
  onReset: () => void;
  onCancel: () => void;
  onApply: () => void;
}

export function CanvasCropToolbar({
  cropAspectRatio,
  showCustomRatio,
  customRatioWidth,
  customRatioHeight,
  croppingFullBounds,
  contentRotation,
  onContentRotationChange,
  onRatioChange,
  onCustomRatioToggle,
  onCustomWidthChange,
  onCustomHeightChange,
  onReset,
  onCancel,
  onApply,
}: CanvasCropToolbarProps) {
  // Straighten wheel: a ruler seen edge-on, as if looking down at the top of
  // a wheel lying flat. Drag it left or right and it keeps going — the value
  // wraps at ±180° instead of pinning, which a slider could never do.
  // Shift damps the drag for sub-degree work, read per event so it can be
  // pressed or released mid-drag.
  const WHEEL_GESTURE_ID = 'straighten-wheel';
  const PX_PER_DEGREE = 2;
  const FINE_SENSITIVITY = 0.1;
  const lastPointerDownAtRef = useRef(0);

  const handleWheelPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const now = performance.now();
    if (now - lastPointerDownAtRef.current < 300) {
      // Double-click → reset to 0, same convention as the canvas dial.
      lastPointerDownAtRef.current = 0;
      onContentRotationChange(0);
      return;
    }
    lastPointerDownAtRef.current = now;

    let value = contentRotation;
    const startValue = contentRotation;
    let lastX = e.clientX;
    document.body.style.cursor = 'ew-resize';

    // Same coalescing as the canvas dial: integrate every event, publish once
    // per frame. Pointer devices out-run the display several times over.
    let frame = 0;
    const publish = () => {
      frame = 0;
      onContentRotationChange(Math.round(value * 10) / 10);
    };

    const move = (ev: PointerEvent) => {
      const sensitivity = ev.shiftKey ? FINE_SENSITIVITY : 1;
      // The wheel travels WITH the pointer: drag right and the angle advances
      // while the ticks slide right alongside it.
      value = clampContentRotation(
        value + ((ev.clientX - lastX) / PX_PER_DEGREE) * sensitivity
      );
      lastX = ev.clientX;
      if (!frame) frame = requestAnimationFrame(publish);
    };
    const teardown = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      document.body.style.cursor = '';
    };
    const up = () => {
      teardown();
      useGestureStore.getState().endGesture(WHEEL_GESTURE_ID);
      onContentRotationChange(Math.round(value * 10) / 10);
    };
    // Undo mid-drag abandons the turn and restores the angle it began at.
    const abort = () => {
      teardown();
      onContentRotationChange(startValue);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    useGestureStore.getState().beginGesture({ id: WHEEL_GESTURE_ID, cancel: abort });
  };

  // Ticks are repeating gradients offset by the angle, so the strip scrolls
  // forever without a DOM node per tick.
  const tickOffset = contentRotation * PX_PER_DEGREE;

  if (!croppingFullBounds) return null;

  return (
    // z-50 clears the Konva Stage, which is lifted to zIndex 40 during crop
    // so the rotation dial paints above the slide tabs. At the toolbar's old
    // z-10 the Stage covered it and swallowed every click on these buttons —
    // the Stage covers this strip too (it spans the whole visible window).
    <div className="absolute top-12 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2 py-1 bg-hud-bg/90 backdrop-blur-sm rounded-lg shadow-lg z-50">
      <span className="text-xs text-hud-text-muted mr-1">Ratio:</span>
      {[
        { label: 'Free', ratio: null },
        { label: 'Original', ratio: croppingFullBounds.width / croppingFullBounds.height },
        { label: '1:1', ratio: 1 },
        { label: '4:5', ratio: 4 / 5 },
        { label: '16:9', ratio: 16 / 9 },
        { label: '1.91:1', ratio: 1.91 },
      ].map((preset) => {
        const isSelected = cropAspectRatio === preset.ratio && !showCustomRatio;
        return (
          <button
            key={preset.label}
            onClick={() => onRatioChange(preset.ratio)}
            className={`px-1.5 py-0.5 text-xs rounded transition-colors ${
              isSelected ? 'bg-theme-accent text-theme-on-accent' : 'text-hud-text hover:bg-hud-hover'
            }`}
          >
            {preset.label}
          </button>
        );
      })}
      {/* Custom ratio toggle and inputs */}
      <button
        onClick={onCustomRatioToggle}
        className={`px-1.5 py-0.5 text-xs rounded transition-colors ${
          showCustomRatio ? 'bg-theme-accent text-theme-on-accent' : 'text-hud-text hover:bg-hud-hover'
        }`}
      >
        Custom
      </button>
      {showCustomRatio && (
        <div className="flex items-center gap-1">
          <input
            type="number"
            min="0.1"
            step="0.1"
            value={customRatioWidth}
            onChange={(e) => onCustomWidthChange(e.target.value)}
            onKeyDown={stopEnterReachingCropOverlay}
            className="w-10 px-1 py-0.5 text-xs bg-hud-hover text-hud-text rounded border border-hud-active focus:border-theme-accent focus:outline-none"
          />
          <span className="text-xs text-hud-text-muted">:</span>
          <input
            type="number"
            min="0.1"
            step="0.1"
            value={customRatioHeight}
            onChange={(e) => onCustomHeightChange(e.target.value)}
            onKeyDown={stopEnterReachingCropOverlay}
            className="w-10 px-1 py-0.5 text-xs bg-hud-hover text-hud-text rounded border border-hud-active focus:border-theme-accent focus:outline-none"
          />
        </div>
      )}
      <div className="w-px h-3 bg-hud-border mx-1" />
      {/* Straighten — rotates the image content inside the (stationary)
          crop frame. The wheel has no ends: drag as far as you like in
          either direction and the angle wraps. */}
      <span className="text-xs text-hud-text-muted">Straighten:</span>
      <div
        role="slider"
        aria-label="Straighten"
        aria-valuenow={contentRotation}
        aria-valuemin={-CONTENT_ROTATION_MAX}
        aria-valuemax={CONTENT_ROTATION_MAX}
        tabIndex={0}
        onPointerDown={handleWheelPointerDown}
        onKeyDown={(e) => {
          // Arrow keys nudge; Shift gives the same fine step as the drag.
          const step = e.shiftKey ? FINE_SENSITIVITY : 1;
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            onContentRotationChange(clampContentRotation(contentRotation + step));
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            onContentRotationChange(clampContentRotation(contentRotation - step));
          }
        }}
        className="group relative w-20 h-4 cursor-ew-resize overflow-hidden select-none focus:outline-none"
        title="Drag to rotate the image inside the frame — Shift = fine, double-click to reset"
      >
        {/* Tick ruler. Minor ticks every 5°, major every 45°; both shift by
            the current angle so the strip appears to roll under the marker.
            Kept faint — this sits among text labels and small buttons, so it
            should read as texture until you interact with it. */}
        <div
          className="absolute inset-0 opacity-85 transition-opacity group-hover:opacity-100"
          style={{
            backgroundImage:
              'repeating-linear-gradient(90deg, rgba(255,255,255,0.45) 0 1px, transparent 1px 10px),' +
              'repeating-linear-gradient(90deg, rgba(255,255,255,0.85) 0 1px, transparent 1px 90px)',
            backgroundPosition: `${tickOffset}px 0, ${tickOffset}px 0`,
          }}
        />
        {/* Curvature: fading the edges sells the "top of a wheel" read, and
            hides ticks entering and leaving the strip. */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'linear-gradient(90deg, rgb(var(--c-hud-bg)) 0%, rgb(var(--c-hud-bg) / 0) 30%, rgb(var(--c-hud-bg) / 0) 70%, rgb(var(--c-hud-bg)) 100%)',
          }}
        />
        {/* Fixed centre marker — the angle it points at is the current one. */}
        <div className="absolute left-1/2 top-0 bottom-0 w-px -translate-x-1/2 bg-theme-accent/70 pointer-events-none" />
      </div>
      <AngleInput value={contentRotation} onChange={onContentRotationChange} />
      <span className="text-xs text-hud-text-muted">°</span>
      <div className="w-px h-3 bg-hud-border mx-1" />
      <button
        onClick={onReset}
        className="px-1.5 py-0.5 text-xs text-hud-text hover:bg-hud-hover rounded"
      >
        Reset
      </button>
      <div className="w-px h-3 bg-hud-border mx-1" />
      <button
        onClick={onCancel}
        title={CANCEL_TITLE}
        className="px-1.5 py-0.5 text-xs text-hud-text hover:bg-hud-hover rounded"
      >
        Cancel
      </button>
      <button
        onClick={onApply}
        title={APPLY_TITLE}
        className="px-1.5 py-0.5 text-xs bg-theme-accent text-theme-on-accent rounded hover:bg-theme-accent-hover"
      >
        Apply
      </button>
    </div>
  );
}


/**
 * The angle box. Typing goes into a draft and is applied only once it reads
 * as a number, so in-between text like "-" or "-0." isn't reset to 0 before
 * the user can finish typing "-5". Leaving the box shows the applied angle.
 */
function AngleInput({ value, onChange }: { value: number; onChange: (deg: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      min={-CONTENT_ROTATION_MAX}
      max={CONTENT_ROTATION_MAX}
      step={0.5}
      value={draft ?? String(value)}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const deg = parseFloat(text);
        if (Number.isFinite(deg)) onChange(clampContentRotation(deg));
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={stopEnterReachingCropOverlay}
      className="w-12 px-1 py-0.5 text-xs bg-hud-hover text-hud-text rounded border border-hud-active focus:border-theme-accent focus:outline-none"
    />
  );
}
