import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { hexToHsv, hsvToHex, normalizeHex, type Hsv } from '../../utils/color';
import { sampleScreenColor } from '../../services/tauri';
import { PipetteIcon } from './icons';
import { useGestureSession } from '../../services/gestureSession';

// The screen dropper uses the macOS system sampler; elsewhere it's hidden.
const CAN_SAMPLE_SCREEN = /Mac/i.test(navigator.platform);

export type ColorPhase = 'live' | 'commit';

interface ColorPickerProps {
  value: string;
  /** `live` while dragging (preview), `commit` once a colour is settled. */
  onChange: (color: string, phase: ColorPhase) => void;
}

/**
 * Saturation/brightness square, hue strip, hex field, and the user's recent
 * and saved swatches (shared app-wide through preferences). The picker never
 * writes the recent list itself: the popover records the colour the user
 * ended up with when it closes, so exploring doesn't flood it.
 */
export function ColorPicker({ value, onChange }: ColorPickerProps) {
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));

  // Follow outside changes (undo, another slide) without losing the hue of
  // a grey, which hex can't carry.
  useEffect(() => {
    setHsv((current) => (hsvToHex(current) === value ? current : hexToHsv(value)));
  }, [value]);

  const emit = (next: Hsv, phase: ColorPhase) => {
    setHsv(next);
    const hex = hsvToHex(next);
    onChange(hex, phase);
  };

  const pick = (hex: string) => {
    setHsv(hexToHsv(hex));
    onChange(hex, 'commit');
  };

  // Where a drag started, so ⌘Z mid-drag can put the colour back.
  const dragStartRef = useRef<{ hsv: Hsv; hex: string } | null>(null);
  const startDrag = () => {
    dragStartRef.current = { hsv, hex: value };
  };
  const cancelDrag = () => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!start) return;
    setHsv(start.hsv);
    // 'live' restores the preview; nothing was committed during the drag.
    onChange(start.hex, 'live');
  };

  return (
    <div className="space-y-2.5">
      <DragArea
        className="h-32 rounded cursor-crosshair"
        style={{
          backgroundColor: `hsl(${hsv.h}, 100%, 50%)`,
          backgroundImage: 'linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)',
        }}
        onStart={startDrag}
        onCancel={cancelDrag}
        onDrag={(fx, fy, phase) => emit({ ...hsv, s: fx, v: 1 - fy }, phase)}
        thumb={{ x: hsv.s, y: 1 - hsv.v, color: hsvToHex(hsv) }}
        label="Saturation and brightness"
      />
      <DragArea
        className="h-3 rounded-full cursor-pointer"
        style={{
          backgroundImage:
            'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)',
        }}
        onStart={startDrag}
        onCancel={cancelDrag}
        onDrag={(fx, _fy, phase) => emit({ ...hsv, h: fx * 360 }, phase)}
        thumb={{ x: hsv.h / 360, y: 0.5, color: hsvToHex({ h: hsv.h, s: 1, v: 1 }) }}
        label="Hue"
      />
      <HexField value={value} onCommit={pick} />
      <SwatchRows current={value} onPick={pick} />
    </div>
  );
}

interface DragAreaProps {
  className: string;
  style: React.CSSProperties;
  /** Pointer position as fractions (0–1) of the area. */
  onDrag: (fx: number, fy: number, phase: ColorPhase) => void;
  /** A drag began. */
  onStart: () => void;
  /** A drag was abandoned (⌘Z): restore the colour from `onStart`. */
  onCancel: () => void;
  thumb: { x: number; y: number; color: string };
  label: string;
}

function DragArea({ className, style, onDrag, onStart, onCancel, thumb, label }: DragAreaProps) {
  const ref = useRef<HTMLDivElement>(null);
  const lastRef = useRef<{ fx: number; fy: number } | null>(null);
  const gesture = useGestureSession();

  const fractions = (e: React.PointerEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const fy = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { fx, fy };
  };

  return (
    <div
      ref={ref}
      role="slider"
      aria-label={label}
      className={clsx('relative select-none touch-none', className)}
      style={style}
      onPointerDown={(e) => {
        const target = e.currentTarget;
        const pointerId = e.pointerId;
        target.setPointerCapture(pointerId);
        onStart();
        gesture.begin('color-drag', () => {
          lastRef.current = null;
          if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
          onCancel();
        });
        lastRef.current = fractions(e);
        onDrag(lastRef.current.fx, lastRef.current.fy, 'live');
      }}
      onPointerMove={(e) => {
        if (!lastRef.current) return;
        lastRef.current = fractions(e);
        onDrag(lastRef.current.fx, lastRef.current.fy, 'live');
      }}
      onPointerUp={() => {
        const last = lastRef.current;
        lastRef.current = null;
        if (!gesture.end()) return;
        if (last) onDrag(last.fx, last.fy, 'commit');
      }}
    >
      <div
        className="absolute w-3 h-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)] pointer-events-none"
        style={{ left: `${thumb.x * 100}%`, top: `${thumb.y * 100}%`, backgroundColor: thumb.color }}
      />
    </div>
  );
}

function HexField({ value, onCommit }: { value: string; onCommit: (hex: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    const norm = normalizeHex(draft);
    if (norm && norm !== value) onCommit(norm);
    else setDraft(value);
  };

  return (
    <div className="flex items-center gap-2">
      <div className="w-6 h-6 rounded border border-theme-border shrink-0" style={{ backgroundColor: value }} />
      <span className="text-xs text-theme-text-muted">Hex</span>
      <input
        value={draft.replace(/^#/, '').toUpperCase()}
        onChange={(e) => setDraft(`#${e.target.value.replace(/^#/, '')}`)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setDraft(value);
        }}
        maxLength={7}
        spellCheck={false}
        className="flex-1 min-w-0 px-2 py-1 text-xs font-mono rounded bg-theme-bg-tertiary border border-theme-border text-theme-text focus:outline-none focus:border-theme-accent"
        aria-label="Hex colour"
      />
      {CAN_SAMPLE_SCREEN && <ScreenDropper onPick={onCommit} />}
    </div>
  );
}

/** Pick a colour from anywhere on screen, other apps included. */
function ScreenDropper({ onPick }: { onPick: (hex: string) => void }) {
  const [isSampling, setIsSampling] = useState(false);

  const sample = async () => {
    setIsSampling(true);
    try {
      const picked = await sampleScreenColor();
      const hex = picked ? normalizeHex(picked) : null;
      if (hex) onPick(hex);
    } catch (error) {
      console.error('Screen colour dropper failed:', error);
    } finally {
      setIsSampling(false);
    }
  };

  return (
    <button
      type="button"
      onClick={sample}
      disabled={isSampling}
      title="Pick a colour from the screen"
      aria-label="Pick a colour from the screen"
      className={clsx(
        'shrink-0 p-1 rounded text-theme-text-secondary hover:text-theme-text hover:bg-theme-bg-tertiary transition-colors',
        isSampling && 'text-theme-accent-text'
      )}
    >
      <PipetteIcon className="w-4 h-4" />
    </button>
  );
}

function SwatchRows({ current, onPick }: { current: string; onPick: (hex: string) => void }) {
  const recent = usePreferencesStore((s) => s.preferences.recentColors);
  const saved = usePreferencesStore((s) => s.preferences.savedColors);
  const toggleSaved = usePreferencesStore((s) => s.toggleSavedColor);
  const isCurrentSaved = saved.includes(current);

  return (
    <div className="space-y-2 pt-0.5">
      {recent.length > 0 && (
        <div>
          <div className="text-[11px] text-theme-text-muted mb-1">Recent</div>
          <div className="flex flex-wrap gap-1.5">
            {recent.map((c) => (
              <Swatch key={c} color={c} isActive={c === current} onClick={() => onPick(c)} />
            ))}
          </div>
        </div>
      )}
      <div>
        <div className="text-[11px] text-theme-text-muted mb-1">Saved</div>
        <div className="flex flex-wrap gap-1.5">
          {saved.map((c) => (
            <Swatch
              key={c}
              color={c}
              isActive={c === current}
              onClick={() => onPick(c)}
              onRemove={() => void toggleSaved(c)}
            />
          ))}
          <button
            onClick={() => void toggleSaved(current)}
            disabled={isCurrentSaved}
            className="w-5 h-5 rounded border border-dashed border-theme-border text-theme-text-muted hover:text-theme-text hover:border-theme-border-hover disabled:opacity-40 disabled:cursor-default flex items-center justify-center text-sm leading-none"
            title={isCurrentSaved ? 'Current colour is saved' : 'Save current colour'}
            aria-label="Save current colour"
          >
            +
          </button>
        </div>
      </div>
    </div>
  );
}

interface SwatchProps {
  color: string;
  isActive: boolean;
  onClick: () => void;
  onRemove?: () => void;
}

function Swatch({ color, isActive, onClick, onRemove }: SwatchProps) {
  return (
    <div className="relative group">
      <button
        onClick={onClick}
        onContextMenu={(e) => {
          if (!onRemove) return;
          e.preventDefault();
          onRemove();
        }}
        className={clsx(
          'block w-5 h-5 rounded border transition-shadow',
          isActive ? 'border-theme-accent ring-1 ring-theme-accent' : 'border-theme-border hover:ring-1 hover:ring-theme-border-hover'
        )}
        style={{ backgroundColor: color }}
        title={onRemove ? `${color.toUpperCase()} — right-click to remove` : color.toUpperCase()}
        aria-label={color}
      />
      {onRemove && (
        <button
          onClick={onRemove}
          className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-theme-bg-secondary border border-theme-border text-[8px] leading-none text-theme-text-muted hover:text-theme-text opacity-0 group-hover:opacity-100 flex items-center justify-center"
          aria-label={`Remove ${color}`}
          tabIndex={-1}
        >
          ×
        </button>
      )}
    </div>
  );
}
