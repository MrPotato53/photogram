import { useEffect, useRef, type MutableRefObject } from 'react';
import type { Bounds } from '../../utils/coordinates';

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
  // Only a dependency of the key listener (re-binds it on every rect change,
  // as it always has).
  cropRect: Bounds;
  onCancel: () => void;
  onCropConfirm: (result: CropConfirmResult) => void;
  confirmCrop: (onConfirm: (result: CropConfirmResult) => void) => void;
  applyRef?: MutableRefObject<(() => void) | null>;
}

/** Enter applies, Escape cancels; also wires the toolbar's imperative Apply. */
export function useCropConfirmKeys({
  cropRect,
  onCancel,
  onCropConfirm,
  confirmCrop,
  applyRef,
}: UseCropConfirmKeysOptions): void {
  // Listen for Enter/Escape keys
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // A modal or popover above the crop already handled this key.
      if (e.defaultPrevented) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmCrop(onCropConfirm);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cropRect, onCancel, onCropConfirm, confirmCrop]);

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
