import { useHistoryStore } from '../stores/historyStore';
import { useCropStore } from '../stores/cropStore';
import { useGestureStore } from '../stores/gestureStore';

/**
 * Undo/redo for the editor, routed to whichever history stack is in charge.
 *
 * There are two, deliberately: the global project history, and a local one
 * that exists only while crop mode is open so adjusting the crop rectangle
 * doesn't bury the user's real edits under a pile of entries. Which stack
 * applies is a single question — "is crop mode open?" — but it was answered
 * in only one of the two places that can trigger an undo. The keyboard
 * shortcut was crop-aware; the toolbar button was not, so clicking Undo
 * inside crop mode reverted the whole project behind an open crop overlay,
 * and the button's enabled state described the wrong stack.
 *
 * Anything that offers undo/redo should use this hook rather than reaching
 * for a store directly.
 */
export interface EditorHistoryControls {
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

export function useEditorHistory(): EditorHistoryControls {
  const isCropping = useCropStore((s) => s.cropModeElementId !== null);
  const cropIndex = useCropStore((s) => s.cropHistoryIndex);
  const cropLength = useCropStore((s) => s.cropHistory.length);

  // A pending (debounced) transform counts: undo commits it, then reverts it.
  const globalCanUndo = useHistoryStore(
    (s) => !s.isUndoRedoInProgress && (s.currentIndex > 0 || s.pendingSnapshot !== null)
  );
  const globalCanRedo = useHistoryStore(
    (s) => !s.isUndoRedoInProgress && s.currentIndex < s.entries.length - 1
  );

  return {
    undo: undoEditor,
    redo: redoEditor,
    canUndo: isCropping ? cropIndex > 0 : globalCanUndo,
    canRedo: isCropping ? cropIndex < cropLength - 1 : globalCanRedo,
  };
}

// Read crop mode from the store at call time, not from a render-time value:
// a keyboard shortcut can fire between the state change and the re-render,
// and undoing against the stack that just closed would apply a stale
// snapshot. Non-reactive, so the editor's undo scope can use these without
// re-rendering on every history change.
export function undoEditor(): void {
  // A gesture in flight is an edit the user hasn't committed yet, so undo
  // applies to THAT: abandon it and put things back where the gesture
  // started. Reaching past it into history would revert some earlier,
  // unrelated edit while the live gesture kept running on top of it.
  if (useGestureStore.getState().cancelActiveGesture()) return;

  if (useCropStore.getState().cropModeElementId) {
    useCropStore.getState().undoCropRect();
    return;
  }
  useHistoryStore.getState().undo();
}

export function redoEditor(): void {
  // Nothing to redo into while a gesture owns the state — replaying an
  // entry underneath a live drag would leave the two fighting.
  if (useGestureStore.getState().activeGesture) return;

  if (useCropStore.getState().cropModeElementId) {
    useCropStore.getState().redoCropRect();
    return;
  }
  useHistoryStore.getState().redo();
}
