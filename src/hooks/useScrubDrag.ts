import { useCallback, useEffect, useRef } from 'react';
import { getCurrentWindow, LogicalPosition } from '@tauri-apps/api/window';
import { useGestureStore } from '../stores/gestureStore';

/**
 * Adobe-style "scrubby" numbers: press on a value and drag left/right to
 * change it. A press that never travels past the threshold is a plain click
 * and is handed back so the field can enter text editing.
 *
 * The cursor is warped back to where the drag started whenever it strays too
 * far, so a long drag never runs into the edge of the screen. The warp itself
 * shows up as one big pointer jump; that event re-bases the delta instead of
 * counting as movement.
 */

/** Pixels the pointer must travel before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 3;
/** Distance from the anchor at which the cursor is warped back. */
const RECENTER_DISTANCE_PX = 150;
/** A jump this large right after a warp request is the warp landing. */
const WARP_JUMP_PX = RECENTER_DISTANCE_PX * 0.6;
/** Shift slows the drag down for fine adjustment. */
const FINE_MULTIPLIER = 0.1;
const GESTURE_ID = 'number-scrub';

export interface ScrubOptions {
  /** Value at the start of the drag. */
  startValue: number;
  /** Change in value per pixel dragged. */
  ratePerPx: number;
  /** Live value while dragging (already passed through `clamp`). */
  onScrub: (value: number) => void;
  /** Drag released after moving: the final value. */
  onCommit: (value: number) => void;
  /** Drag abandoned (Escape / undo): restore `startValue`. */
  onCancel: () => void;
  /** Press released without dragging. */
  onClick: () => void;
  clamp: (value: number) => number;
}

/** Move the OS cursor, in webview (logical) pixels. Resolves false if unsupported. */
async function warpCursor(x: number, y: number): Promise<boolean> {
  try {
    await getCurrentWindow().setCursorPosition(new LogicalPosition(x, y));
    return true;
  } catch {
    // Outside Tauri (plain browser dev) or permission missing: scrub without
    // recentering rather than failing the whole gesture.
    return false;
  }
}

export function useScrubDrag(): (event: React.PointerEvent, options: ScrubOptions) => void {
  const teardownRef = useRef<(() => void) | null>(null);

  // Unmounting mid-drag (e.g. the selection changes) must not leave window
  // listeners or the resize cursor behind.
  useEffect(() => () => teardownRef.current?.(), []);

  return useCallback((event: React.PointerEvent, options: ScrubOptions) => {
    if (event.button !== 0) return;
    event.preventDefault();
    teardownRef.current?.();

    const anchor = { x: event.clientX, y: event.clientY };
    let lastX = anchor.x;
    let value = options.startValue;
    let isDragging = false;
    let isAwaitingWarp = false;
    let canWarp = true;

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey, true);
      document.body.style.cursor = '';
      teardownRef.current = null;
    };

    const cancel = () => {
      finish();
      options.onCancel();
    };

    const recenter = () => {
      isAwaitingWarp = true;
      void warpCursor(anchor.x, anchor.y).then((ok) => {
        if (ok) return;
        canWarp = false;
        isAwaitingWarp = false;
      });
    };

    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - lastX;
      if (!isDragging) {
        if (Math.abs(e.clientX - anchor.x) < DRAG_THRESHOLD_PX) return;
        isDragging = true;
        document.body.style.cursor = 'ew-resize';
        useGestureStore.getState().beginGesture({ id: GESTURE_ID, cancel });
      }
      lastX = e.clientX;
      if (isAwaitingWarp && Math.abs(dx) > WARP_JUMP_PX) {
        isAwaitingWarp = false;
        return;
      }
      const rate = options.ratePerPx * (e.shiftKey ? FINE_MULTIPLIER : 1);
      value = options.clamp(value + dx * rate);
      options.onScrub(value);
      if (canWarp && !isAwaitingWarp && Math.abs(e.clientX - anchor.x) > RECENTER_DISTANCE_PX) {
        recenter();
      }
    };

    const onUp = () => {
      finish();
      if (!isDragging) {
        options.onClick();
        return;
      }
      useGestureStore.getState().endGesture(GESTURE_ID);
      options.onCommit(value);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isDragging) return;
      e.preventDefault();
      e.stopPropagation();
      useGestureStore.getState().endGesture(GESTURE_ID);
      cancel();
    };

    teardownRef.current = finish;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey, true);
  }, []);
}
