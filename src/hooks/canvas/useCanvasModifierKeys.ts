import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

interface CanvasModifierKeysOptions {
  cropModeElementId: string | null;
  /** Shift held: the Transformer scales about the centre. */
  isShiftPressedRef: MutableRefObject<boolean>;
  setCropPanModifierPressed: Dispatch<SetStateAction<boolean>>;
}

// Track modifier keys: Shift = centered scaling, Option/Alt = crop pan.
export function useCanvasModifierKeys({
  cropModeElementId,
  isShiftPressedRef,
  setCropPanModifierPressed,
}: CanvasModifierKeysOptions): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        isShiftPressedRef.current = true;
      }
      // `altKey` rather than `e.key === 'Alt'`: on macOS, Option held with
      // another key reports that key's (accented) character, so keying off
      // the flag is the only reliable read.
      if (e.altKey && cropModeElementId) {
        setCropPanModifierPressed(true);
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        isShiftPressedRef.current = false;
      }
      if (!e.altKey) {
        setCropPanModifierPressed(false);
      }
    };
    // A modifier's keyup is lost if focus leaves mid-press (Option triggers
    // menu focus on some systems). Without this the pan layer would stay
    // armed and keep swallowing clicks — the exact failure being fixed here.
    const handleBlur = () => {
      isShiftPressedRef.current = false;
      setCropPanModifierPressed(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [cropModeElementId]);
}
