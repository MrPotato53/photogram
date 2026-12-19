import { useEffect, useRef } from 'react';
import type { Element } from '../../types';
import { createNudgeSession, type NudgeSession } from './nudgeSession';
import { getRotatedBounds } from '../../utils/coordinates';

interface UseCanvasKeyboardOptions {
  selectedElementId: string | null;
  elements: Element[];
  cropModeElementId: string | null;
  onSelectElement: (id: string | null) => void;
  // Like onSelectElement but also bumps focusRequestId so the canvas
  // switches slides and scrolls the element into view. Used by Tab cycle.
  onFocusElement: (id: string) => void;
  onUpdateElement: (id: string, updates: Partial<Element>) => void;
  /**
   * No-history update for a nudge in progress. When given, a held arrow key
   * or a quick run of taps becomes ONE undo step (see nudgeSession);
   * without it every keypress goes through onUpdateElement.
   */
  onUpdateElementLocal?: (id: string, updates: Partial<Element>) => void;
  /**
   * Live element lookup (the store, not the last render). Nudges read their
   * start position through it, and read back where a local step actually
   * landed after clamping. Defaults to searching `elements`.
   */
  getElement?: (id: string) => Element | undefined;
  onToggleLock?: (id: string) => void;
  onRemoveElement: (id: string) => void;
  onEnterCropMode: (id: string) => void;
  onExitCropMode: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onRestoreCropState?: () => void;
  onCopy?: () => void;
  onPaste?: () => void;
  onDuplicate?: () => void;
  onBringForward?: (id: string) => void;
  onSendBackward?: (id: string) => void;
  onBringToFront?: (id: string) => void;
  onSendToBack?: (id: string) => void;
  onPrevSlide?: () => void;
  onNextSlide?: () => void;
}

/**
 * True when a key event's target handles keys itself — text fields, selects,
 * contentEditable, and ARIA sliders (e.g. the crop Straighten wheel, a
 * focusable div whose arrows rotate). Global shortcut handlers ignore these.
 */
export function isKeyboardEditableTarget(target: EventTarget | null): boolean {
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.getAttribute('role') === 'slider';
}

const NUDGE_KEYS: Record<string, { dx: number; dy: number }> = {
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
};
const MODIFIER_KEYS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'CapsLock']);

/** A keydown that will (or may) continue a nudge burst rather than end it. */
function continuesNudge(e: KeyboardEvent): boolean {
  if (MODIFIER_KEYS.has(e.key)) return true;
  return (
    e.key in NUDGE_KEYS &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !isKeyboardEditableTarget(e.target)
  );
}

/**
 * Hook for handling keyboard shortcuts in the canvas
 */
export function useCanvasKeyboard({
  selectedElementId,
  elements,
  cropModeElementId,
  onSelectElement,
  onFocusElement,
  onUpdateElement,
  onUpdateElementLocal,
  getElement,
  onToggleLock,
  onRemoveElement,
  onEnterCropMode,
  onExitCropMode,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onRestoreCropState,
  onCopy,
  onPaste,
  onDuplicate,
  onBringForward,
  onSendBackward,
  onBringToFront,
  onSendToBack,
  onPrevSlide,
  onNextSlide,
}: UseCanvasKeyboardOptions) {
  // ── Nudge coalescing ──────────────────────────────────────────────────
  // The session outlives the keydown effect below (which re-subscribes on
  // every render), so it reads the latest callbacks through a ref.
  const lookupElement = (id: string): Element | undefined =>
    getElement ? getElement(id) : elements.find((el) => el.id === id);
  const nudgeCallbacksRef = useRef({ onUpdateElement, onUpdateElementLocal, lookupElement });
  nudgeCallbacksRef.current = { onUpdateElement, onUpdateElementLocal, lookupElement };
  const nudgeSessionRef = useRef<NudgeSession | null>(null);
  if (!nudgeSessionRef.current) {
    nudgeSessionRef.current = createNudgeSession({
      applyLocal: (id, position) => {
        const { onUpdateElementLocal: applyLocal, lookupElement: lookup } = nudgeCallbacksRef.current;
        applyLocal?.(id, position);
        const landed = lookup(id);
        return landed ? { x: landed.x, y: landed.y } : position;
      },
      commit: (id, position) => nudgeCallbacksRef.current.onUpdateElement(id, position),
      schedule: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    });
  }
  const nudgeSession = nudgeSessionRef.current;

  // Anything other than another nudge ends the burst FIRST, so the moved
  // position is in history before that action runs: ⌘Z (window capture
  // runs before the undo handler) undoes the whole burst, C / the crop
  // button never open crop mode over an uncommitted move, a click or drag
  // starts from a recorded state. Blur and unmount flush too, so a burst is
  // never left only in memory.
  useEffect(() => {
    const flush = () => nudgeSession.flush();
    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (!continuesNudge(e)) flush();
    };
    const handleKeyUp = (e: KeyboardEvent) => nudgeSession.release(e.key);
    window.addEventListener('keydown', handleKeyDownCapture, true);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('pointerdown', flush, true);
    window.addEventListener('blur', flush);
    return () => {
      window.removeEventListener('keydown', handleKeyDownCapture, true);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('pointerdown', flush, true);
      window.removeEventListener('blur', flush);
      flush();
    };
  }, [nudgeSession]);

  // Backstop for selection / crop changes that arrive without a key or
  // pointer event (e.g. programmatic selection).
  useEffect(() => {
    const active = nudgeSession.activeElementId();
    if (active && (active !== selectedElementId || cropModeElementId)) {
      nudgeSession.flush();
    }
  }, [nudgeSession, selectedElementId, cropModeElementId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Another handler (a modal, a focused panel, the crop toolbar) already
      // claimed this key — don't act on the canvas behind it.
      if (e.defaultPrevented) return;
      if (isKeyboardEditableTarget(e.target)) return;

      if (e.key === 'Escape') {
        if (cropModeElementId) {
          // Claim it so CropOverlay's own Escape (same cancel) doesn't run twice.
          e.preventDefault();
          // Restore original element state if it was changed during crop mode
          if (onRestoreCropState) {
            onRestoreCropState();
          }
          onExitCropMode();
          return;
        }
        onSelectElement(null);
        return;
      }

      // Zoom with Cmd/Ctrl + Plus/Minus
      if ((e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        onZoomIn();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '-') {
        e.preventDefault();
        onZoomOut();
        return;
      }
      // Reset zoom with Cmd/Ctrl + 0
      if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault();
        onResetZoom();
        return;
      }

      // Crop mode owns the keyboard: the element's live state holds TRANSIENT
      // crop values (committed on Apply, discarded on Cancel). Any command
      // that writes the project now (nudge, duplicate, paste, reorder,
      // delete) would bake them into history/disk, so only Escape and zoom
      // stay live. Enter/Escape for the crop itself live in CropOverlay.
      if (cropModeElementId) return;

      // Copy with Cmd/Ctrl + C
      if ((e.metaKey || e.ctrlKey) && e.key === 'c') {
        e.preventDefault();
        if (onCopy) {
          onCopy();
        }
        return;
      }

      // Paste with Cmd/Ctrl + V
      if ((e.metaKey || e.ctrlKey) && e.key === 'v') {
        e.preventDefault();
        if (onPaste) {
          onPaste();
        }
        return;
      }

      // Undo/redo are not handled here: hooks/undo/useUndoShortcuts routes
      // them to the active area's history (the editor registers its own).

      // Duplicate with Cmd/Ctrl + D
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (onDuplicate) onDuplicate();
        return;
      }

      // Layer order: Cmd/Ctrl + [ / ] (one step), + Shift for front/back.
      // Checking e.key instead of e.code so the shortcut fires on the
      // resolved bracket character regardless of keyboard layout.
      if ((e.metaKey || e.ctrlKey) && (e.key === ']' || e.key === '[')) {
        e.preventDefault();
        if (!selectedElementId) return;
        if (elements.find((el) => el.id === selectedElementId)?.locked) return;
        const forward = e.key === ']';
        if (e.shiftKey) {
          if (forward) onBringToFront?.(selectedElementId);
          else onSendToBack?.(selectedElementId);
        } else {
          if (forward) onBringForward?.(selectedElementId);
          else onSendBackward?.(selectedElementId);
        }
        return;
      }

      // Prev/next slide: PageUp/PageDown, or Cmd/Ctrl + Arrow left/right.
      // Cmd+Arrow gets precedence over the selection-gated arrow nudge below.
      if (e.key === 'PageUp' || ((e.metaKey || e.ctrlKey) && e.key === 'ArrowLeft')) {
        e.preventDefault();
        onPrevSlide?.();
        return;
      }
      if (e.key === 'PageDown' || ((e.metaKey || e.ctrlKey) && e.key === 'ArrowRight')) {
        e.preventDefault();
        onNextSlide?.();
        return;
      }

      // Lock / unlock the selection: Cmd/Ctrl + Shift + L.
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        if (selectedElementId) onToggleLock?.(selectedElementId);
        return;
      }

      // Tab / Shift+Tab — cycle selection left-to-right through elements,
      // using x (then y as tiebreak). Wraps at either end. Uses focusElement
      // so the canvas switches slides and scrolls the new selection into
      // view (matches the behavior of clicking an element).
      if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (elements.length === 0) return;
        e.preventDefault();
        // By visible position: a rotated element's footprint isn't at x.
        const visible = (el: Element) => getRotatedBounds(el.x, el.y, el.width, el.height, el.rotation);
        const ordered = [...elements].sort((a, b) => {
          const va = visible(a);
          const vb = visible(b);
          return va.x - vb.x || va.y - vb.y;
        });
        const currentIdx = selectedElementId
          ? ordered.findIndex((el) => el.id === selectedElementId)
          : -1;
        const step = e.shiftKey ? -1 : 1;
        const nextIdx = currentIdx === -1
          ? (step === 1 ? 0 : ordered.length - 1)
          : (currentIdx + step + ordered.length) % ordered.length;
        onFocusElement(ordered[nextIdx].id);
        return;
      }

      // Enter crop mode with 'c' key (photos only — placeholders have no
      // image to crop, and CropOverlay assumes one exists)
      if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey) {
        if (selectedElementId) {
          const selected = elements.find((el) => el.id === selectedElementId);
          if (selected?.type === 'photo' && !selected.locked) {
            e.preventDefault();
            onEnterCropMode(selectedElementId);
            return;
          }
        }
      }

      if (!selectedElementId) return;

      // Live state, not this render's `elements`: during a held nudge the
      // store can be a step ahead of the last render.
      const element = lookupElement(selectedElementId);
      if (!element) return;
      if (element.locked) {
        // Swallow edit keys on a locked element so the webview doesn't treat
        // them as navigation (Backspace = back) or scrolling (arrows).
        const isEditKey = e.key === 'Backspace' || e.key === 'Delete' || e.key in NUDGE_KEYS;
        if (isEditKey) e.preventDefault();
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        onRemoveElement(selectedElementId);
        return;
      }

      const direction = NUDGE_KEYS[e.key];
      if (!direction) return;
      e.preventDefault();
      const amount = e.shiftKey ? 10 : 1;
      const origin = { x: element.x, y: element.y };
      const next = {
        x: element.x + direction.dx * amount,
        y: element.y + direction.dy * amount,
      };
      if (onUpdateElementLocal) {
        nudgeSession.nudge(selectedElementId, e.key, origin, next);
      } else {
        onUpdateElement(selectedElementId, direction.dx ? { x: next.x } : { y: next.y });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    selectedElementId,
    elements,
    cropModeElementId,
    onSelectElement,
    onUpdateElement,
    onUpdateElementLocal,
    getElement,
    onToggleLock,
    nudgeSession,
    onRemoveElement,
    onEnterCropMode,
    onExitCropMode,
    onZoomIn,
    onZoomOut,
    onResetZoom,
    onRestoreCropState,
    onCopy,
    onPaste,
    onDuplicate,
    onBringForward,
    onSendBackward,
    onBringToFront,
    onSendToBack,
    onPrevSlide,
    onNextSlide,
  ]);
}

