import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useScrubDrag } from '../../hooks/useScrubDrag';

/** Scrubbed values are kept to this many decimals (Shift-drag can go finer than 1). */
const SCRUB_DECIMALS = 2;

export interface NumberInputProps {
  value: number;
  /** A settled value: typed + Enter/blur, a spinner click, or the end of a drag. */
  onChange: (value: number) => void;
  /**
   * Live value while dragging. When provided, `onChange` fires once at the
   * end of the drag (one undo step); without it, `onChange` fires live.
   */
  onScrub?: (value: number) => void;
  onDoubleClick?: () => void;
  min?: number;
  max?: number;
  /** Spinner-arrow increment. */
  step?: number;
  /** Value change per pixel dragged. Defaults to `step`. */
  scrubRate?: number;
  disabled?: boolean;
  suffix?: string;
  className?: string;
  title?: string;
}

function roundTo(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/**
 * Number field with spinner arrows. Drag on the value left/right to scrub it
 * (Shift = fine), click to type, like the numeric fields in Adobe apps.
 */
export function NumberInput({
  value,
  onChange,
  onScrub,
  onDoubleClick,
  min,
  max,
  step = 1,
  scrubRate,
  disabled = false,
  suffix,
  className = '',
  title,
}: NumberInputProps) {
  const [localValue, setLocalValue] = useState(value.toString());
  const [isEditing, setIsEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const startScrub = useScrubDrag();

  useEffect(() => {
    setLocalValue(value.toString());
  }, [value]);

  const clamp = (v: number): number => {
    let next = v;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    return next;
  };

  const handleBlur = () => {
    setIsEditing(false);
    const parsed = parseFloat(localValue);
    if (isNaN(parsed)) {
      setLocalValue(value.toString());
      return;
    }
    const clamped = clamp(parsed);
    onChange(clamped);
    setLocalValue(clamped.toString());
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLInputElement>) => {
    // While typing, presses place the caret / select text as usual.
    if (disabled || isEditing) return;
    const live = onScrub ?? onChange;
    startScrub(e, {
      startValue: value,
      ratePerPx: scrubRate ?? step,
      clamp: (v) => roundTo(clamp(v), SCRUB_DECIMALS),
      onScrub: live,
      onCommit: onChange,
      onCancel: () => live(value),
      onClick: () => {
        setIsEditing(true);
        inputRef.current?.focus();
        inputRef.current?.select();
      },
    });
  };

  const increment = () => {
    const next = value + step;
    if (max === undefined || next <= max) onChange(next);
  };

  const decrement = () => {
    const next = value - step;
    if (min === undefined || next >= min) onChange(next);
  };

  return (
    <div
      className={clsx(
        'flex items-center bg-theme-bg border border-theme-border rounded overflow-hidden',
        disabled && 'opacity-50',
        className
      )}
      title={title}
    >
      <input
        ref={inputRef}
        type="text"
        value={localValue}
        onChange={(e) => setLocalValue(e.target.value)}
        onFocus={() => setIsEditing(true)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onDoubleClick={onDoubleClick}
        disabled={disabled}
        className={clsx(
          'w-full px-1.5 py-0.5 text-xs bg-transparent text-theme-text focus:outline-none text-center',
          !disabled && !isEditing && 'cursor-ew-resize'
        )}
      />
      {suffix && <span className="text-xs text-theme-text-muted pr-1">{suffix}</span>}
      <div className="flex flex-col border-l border-theme-border">
        <button
          onClick={increment}
          disabled={disabled}
          className="px-1 py-0 hover:bg-theme-bg-tertiary text-theme-text-muted hover:text-theme-text disabled:hover:bg-transparent disabled:hover:text-theme-text-muted"
          tabIndex={-1}
        >
          <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
          </svg>
        </button>
        <button
          onClick={decrement}
          disabled={disabled}
          className="px-1 py-0 hover:bg-theme-bg-tertiary text-theme-text-muted hover:text-theme-text disabled:hover:bg-transparent disabled:hover:text-theme-text-muted border-t border-theme-border"
          tabIndex={-1}
        >
          <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      </div>
    </div>
  );
}
