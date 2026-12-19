import { useEffect, useRef, type MutableRefObject } from 'react';
import { useCropStore, type CropHistoryEntry } from '../../stores/cropStore';
import { useLatest } from './useLatest';

interface UseCropHistorySyncOptions {
  // Shared with useCropPan's element-move watcher (pre-seeded on restore).
  elementPositionRef: MutableRefObject<{ x: number; y: number }>;
  contentRotation: number;
  contentRotationLiveRef: MutableRefObject<number>;
  onElementDrag: (x: number, y: number) => void;
  onElementScale: (crop: { cropX: number; cropY: number; cropWidth: number; cropHeight: number }) => void;
  onContentRotationChange: (deg: number) => void;
  makeCropHistoryEntry: () => CropHistoryEntry;
}

/**
 * Crop-local undo/redo glue: applies the element side of a history restore
 * and banks Straighten changes (debounced slider edits, one entry per dial
 * drag) as history entries.
 */
export function useCropHistorySync({
  elementPositionRef,
  contentRotation,
  contentRotationLiveRef,
  onElementDrag,
  onElementScale,
  onContentRotationChange,
  makeCropHistoryEntry,
}: UseCropHistorySyncOptions) {
  // Restore element position on undo/redo signal. useCropRect already
  // handles the rect side of the restore; this effect applies the element
  // position portion so undo reverts option+pan moves too.
  // (Declared here, used by both the restore effect and the rotation
  // watcher below it; returned for useCropRotationRefit's layout effect.)
  const rotationRestoreInProgressRef = useRef(false);
  const restoreVersion = useCropStore((s) => s.restoreVersion);
  const restoreDidMountRef = useRef(false);
  useEffect(() => {
    if (!restoreDidMountRef.current) {
      restoreDidMountRef.current = true;
      return;
    }
    const target = useCropStore.getState().restoreTarget;
    if (!target) return;
    // Pre-seed the compensation ref so the element.x/y watcher sees zero
    // delta when the element prop updates and does not double-apply an
    // adjustment to cropRect.
    elementPositionRef.current = { x: target.elementX, y: target.elementY };
    onElementDrag(target.elementX, target.elementY);
    // Restore element crop values (needed for undo/redo of in-crop scaling)
    onElementScale({
      cropX: target.elementCropX,
      cropY: target.elementCropY,
      cropWidth: target.elementCropWidth,
      cropHeight: target.elementCropHeight,
    });
    // Restore Straighten. Mark as history-driven so the rotation-change
    // watcher below doesn't push this restore as a NEW history entry
    // (which would truncate the redo stack).
    if ((target.contentRotation ?? 0) !== contentRotationLiveRef.current) {
      rotationRestoreInProgressRef.current = true;
      onContentRotationChange(target.contentRotation ?? 0);
    }
  }, [restoreVersion, onElementDrag, onElementScale, onContentRotationChange]);

  // Push a (debounced) history entry when the Straighten slider changes.
  // Debounce groups a continuous slider drag into one undo step, matching
  // how the option+scroll scale path batches its entries.
  const rotationHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const makeEntryRef = useLatest(makeCropHistoryEntry);
  const rotationMountedRef = useRef(false);
  // True from dial pointerdown until pointerup. A drag is ONE user action, so
  // the debounce must not carve it up: rotating slowly, or pausing mid-turn,
  // used to let the 400ms timer fire repeatedly and bank an entry each time,
  // which is why undoing a single fast spin took several presses. The gesture
  // pushes exactly one entry, from onRotateEnd.
  const rotationDragActiveRef = useRef(false);
  useEffect(() => {
    if (!rotationMountedRef.current) {
      // Initial mount: the seed value comes from the element, already
      // captured by initCropHistory — don't double-push.
      rotationMountedRef.current = true;
      return;
    }
    if (rotationRestoreInProgressRef.current) {
      // Undo/redo applied this change; not a user edit.
      rotationRestoreInProgressRef.current = false;
      return;
    }
    if (rotationDragActiveRef.current) return;
    if (rotationHistoryTimerRef.current) clearTimeout(rotationHistoryTimerRef.current);
    rotationHistoryTimerRef.current = setTimeout(() => {
      rotationHistoryTimerRef.current = null;
      useCropStore.getState().pushCropHistory(makeEntryRef.current());
    }, 400);
    return () => {
      if (rotationHistoryTimerRef.current) {
        clearTimeout(rotationHistoryTimerRef.current);
        rotationHistoryTimerRef.current = null;
      }
    };
  }, [contentRotation]);

  /** Dial pointerdown: the whole drag becomes one undo step. */
  const beginRotationDrag = () => {
    rotationDragActiveRef.current = true;
    // Drop any debounce still armed from an earlier gesture so it can't
    // land mid-drag and split this one into two undo steps.
    if (rotationHistoryTimerRef.current) {
      clearTimeout(rotationHistoryTimerRef.current);
      rotationHistoryTimerRef.current = null;
    }
  };

  /** Dial pointerup: bank the gesture's single entry at its final angle. */
  const endRotationDrag = (deg: number) => {
    rotationDragActiveRef.current = false;
    // Push immediately so Cmd+Z right after the drag finds the entry —
    // the debounced watcher alone loses an undo pressed within its
    // 400ms window (and then pushes the entry afterwards, making undo
    // look dead). Cancel the pending debounce; if it were left to
    // fire it would be deduped by entriesEqual anyway. The final
    // value is passed explicitly so this doesn't depend on the last
    // pointermove's render having committed.
    if (rotationHistoryTimerRef.current) {
      clearTimeout(rotationHistoryTimerRef.current);
      rotationHistoryTimerRef.current = null;
    }
    useCropStore
      .getState()
      .pushCropHistory({ ...makeEntryRef.current(), contentRotation: deg });
  };

  return { rotationRestoreInProgressRef, beginRotationDrag, endRotationDrag };
}
