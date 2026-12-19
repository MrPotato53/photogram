import { useEffect, useRef, type MutableRefObject } from 'react';
import { useLatest } from './useLatest';

/** Live Shift-key state for proportional resizing (window listener). */
export function useShiftPressedRef(): MutableRefObject<boolean> {
  // Track shift key for proportional resizing
  const isShiftPressed = useRef(false);

  // Track shift key state
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') isShiftPressed.current = true;
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') isShiftPressed.current = false;
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  return isShiftPressed;
}

interface CropConfirmResult {
  cropX: number;
  cropY: number;
  cropWidth: number;
  cropHeight: number;
  newWidth: number;
  newHeight: number;
}

interface UseCropConfirmKeysOptions {
  onCancel: () => void;
  onCropConfirm: (result: CropConfirmResult) => void;
  confirmCrop: (onConfirm: (result: CropConfirmResult) => void) => void;
  applyRef?: MutableRefObject<(() => void) | null>;
}

/** Enter applies, Escape cancels; also wires the toolbar's imperative Apply. */
export function useCropConfirmKeys({
  onCancel,
  onCropConfirm,
  confirmCrop,
  applyRef,
}: UseCropConfirmKeysOptions): void {
  // Attached once for the session and reading the latest handlers. It used
  // to re-attach whenever the crop box changed, which moved it to the end of
  // the window's keydown listeners and changed which handler saw Enter or
  // Escape first.
  const latest = useLatest({ onCancel, onCropConfirm, confirmCrop });
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // A modal or popover above the crop already handled this key.
      if (e.defaultPrevented) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        latest.current.confirmCrop(latest.current.onCropConfirm);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        latest.current.onCancel();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [latest]);

  // Expose the confirm path imperatively so the toolbar Apply button can
  // invoke it directly (same code path as the Enter key above).
  useEffect(() => {
    if (!applyRef) return;
    applyRef.current = () => confirmCrop(onCropConfirm);
    return () => {
      applyRef.current = null;
    };
  }, [applyRef, confirmCrop, onCropConfirm]);
}
