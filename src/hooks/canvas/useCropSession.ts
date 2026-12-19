import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Element } from '../../types';
import { useCropStore } from '../../stores/cropStore';
import {
  getFullImageRect,
  isCropCommitNoop,
  toDisplayRotation,
  type CropSessionCommit,
} from '../../utils/photoFraming';

interface CropSessionOptions {
  cropModeElementId: string | null;
  elements: Element[];
  elementMap: Map<string, Element>;
  updateElement: (elementId: string, updates: Partial<Element>) => Promise<void>;
  updateElementLocal: (elementId: string, updates: Partial<Element>) => void;
  exitCropMode: () => void;
}

/**
 * CanvasArea's side of a crop session: toolbar state (ratio, custom ratio,
 * straighten), the pan modifier, the enter/exit seeding layout-effect, and
 * the confirm / cancel / live-edit handlers handed to CropOverlay and
 * CanvasCropToolbar. CropOverlay's props are unchanged.
 */
export function useCropSession({
  cropModeElementId,
  elements,
  elementMap,
  updateElement,
  updateElementLocal,
  exitCropMode,
}: CropSessionOptions) {
  // Option/Alt held while in crop mode: arms panning the image inside the
  // crop rectangle. Option is already the modifier for scaling the image in
  // crop (option+scroll), so both "move the picture under the box" gestures
  // share one key. It used to be Shift, which collided with the rotation
  // dial's Shift = fine-tune: holding Shift dropped the full-size pan drag
  // layer over the canvas and swallowed clicks on the dial.
  const [cropPanModifierPressed, setCropPanModifierPressed] = useState(false);

  // Reset key for crop overlay - increment to trigger reset to full bounds
  const [cropResetKey, setCropResetKey] = useState(0);

  // Imperative crop-apply handle, assigned by CropOverlay while mounted.
  // Lets the crop toolbar's Apply button run the exact Enter-key code path.
  const cropApplyRef = useRef<(() => void) | null>(null);

  // Crop aspect ratio state
  const [cropAspectRatio, setCropAspectRatio] = useState<number | null>(null);
  // Straighten slider state (content rotation inside the frame). Lives here
  // (not on the element) during crop mode — the CropOverlay preview is
  // imperative, so Cancel needs no element restore. Committed on Apply.
  const [cropContentRotation, setCropContentRotation] = useState(0);
  const [customRatioWidth, setCustomRatioWidth] = useState<string>('16');
  const [customRatioHeight, setCustomRatioHeight] = useState<string>('9');
  const [showCustomRatio, setShowCustomRatio] = useState(false);

  // Crop handlers
  const handleCropConfirm = (commit: CropSessionCommit) => {
    if (cropModeElementId) {
      // `commit` already holds the frame where the box was drawn (in the
      // element's rotated axes) and the stored, source-space crop window and
      // straighten angle — see commitCropSession. Don't await: let the update happen in the
      // background to avoid racing the unmount that exitCropMode triggers.
      const element = elementMap.get(cropModeElementId);
      const original = useCropStore.getState().cropOriginal;
      // Apply with nothing changed must not cost an undo step or a disk
      // write. Compare against the PRE-crop state: the live element may hold
      // local session edits that still need committing.
      const unchanged =
        !!element &&
        !!original &&
        (element.lastCropRatio ?? null) === cropAspectRatio &&
        isCropCommitNoop({ ...element, ...original }, commit);
      if (!unchanged) {
        updateElement(cropModeElementId, {
          ...commit,
          lastCropRatio: cropAspectRatio,
        });
      }
    }
    setCropPanModifierPressed(false);
    exitCropMode();
  };

  const croppingElement = cropModeElementId
    ? elementMap.get(cropModeElementId) ?? null
    : null;

  // Set initial crop ratio when entering crop mode (from element's saved ratio)
  // Also reset to null when exiting crop mode.
  // useLayoutEffect (not useEffect) so the Straighten value is seeded from the
  // element's saved contentRotation BEFORE the browser paints the first
  // crop-mode frame. As a post-paint effect it left cropContentRotation at 0
  // for one frame, so the crop-mode image (whose rotation is applied
  // imperatively from this value by CropOverlay's preview layout-effect) flashed
  // unrotated before snapping back to the saved rotation.
  const prevCropModeElementIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (cropModeElementId && cropModeElementId !== prevCropModeElementIdRef.current) {
      // Entering crop mode for a new element
      const element = elementMap.get(cropModeElementId);

      // Restore the element's saved ratio (null = Free, also the default).
      setCropAspectRatio(element?.lastCropRatio ?? null);
      setShowCustomRatio(false);
      // Seed the Straighten slider from the element's saved content rotation,
      // as the user sees it (a single flip mirrors the tilt).
      setCropContentRotation(
        toDisplayRotation(element?.contentRotation ?? 0, element?.flipX, element?.flipY)
      );
    } else if (!cropModeElementId && prevCropModeElementIdRef.current) {
      // Exiting crop mode - reset ratio
      setCropAspectRatio(null);
      setShowCustomRatio(false);
      setCropContentRotation(0);
    }
    prevCropModeElementIdRef.current = cropModeElementId;
  }, [cropModeElementId, elements]);

  const handleCropCancel = () => {
    // Restore the pre-crop position and crop as a LOCAL update (no history,
    // no backend write — the session never wrote either) and exit. The
    // snapshot lives in cropStore so every way out of crop mode shares it.
    useCropStore.getState().cancelCropMode();
    setCropPanModifierPressed(false);
  };

  const handleCropElementDrag = useCallback((x: number, y: number) => {
    if (cropModeElementId) {
      // Local-only during crop mode — committed on confirm, discarded on cancel.
      updateElementLocal(cropModeElementId, { x, y });
    }
  }, [cropModeElementId, updateElementLocal]);

  const handleCropElementScale = useCallback((props: { cropX: number; cropY: number; cropWidth: number; cropHeight: number }) => {
    if (cropModeElementId) {
      updateElementLocal(cropModeElementId, props);
    }
  }, [cropModeElementId, updateElementLocal]);

  // Uncropped image size at the current frame scale (x/y unused here).
  const croppingFullBounds = croppingElement ? getFullImageRect(croppingElement) : null;

  // Toolbar handlers (were inline props on CanvasCropToolbar; still
  // recreated every render, as before).
  const handleCustomRatioToggle = () => {
    if (!showCustomRatio) {
      setShowCustomRatio(true);
      const w = parseFloat(customRatioWidth);
      const h = parseFloat(customRatioHeight);
      if (w > 0 && h > 0) {
        setCropAspectRatio(w / h);
      }
    } else {
      setShowCustomRatio(false);
    }
  };

  const handleCustomWidthChange = (value: string) => {
    setCustomRatioWidth(value);
    const w = parseFloat(value);
    const h = parseFloat(customRatioHeight);
    if (w > 0 && h > 0) {
      setCropAspectRatio(w / h);
    }
  };

  const handleCustomHeightChange = (value: string) => {
    setCustomRatioHeight(value);
    const w = parseFloat(customRatioWidth);
    const h = parseFloat(value);
    if (w > 0 && h > 0) {
      setCropAspectRatio(w / h);
    }
  };

  const handleCropReset = () => {
    setCropResetKey((k) => k + 1);
    setCropAspectRatio(null);
    setShowCustomRatio(false);
    setCropContentRotation(0);
  };

  return {
    cropPanModifierPressed,
    setCropPanModifierPressed,
    cropResetKey,
    cropApplyRef,
    cropAspectRatio,
    setCropAspectRatio,
    cropContentRotation,
    setCropContentRotation,
    customRatioWidth,
    customRatioHeight,
    showCustomRatio,
    croppingElement,
    croppingFullBounds,
    handleCropConfirm,
    handleCropCancel,
    handleCropElementDrag,
    handleCropElementScale,
    handleCustomRatioToggle,
    handleCustomWidthChange,
    handleCustomHeightChange,
    handleCropReset,
  };
}
