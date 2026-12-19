import {
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { Bounds } from '../../utils/coordinates';
import { cropOriginForStationaryWindow } from '../../utils/photoFraming';
import { minImageScaleForRotation, clampWindowToRotatedImage } from '../../utils/contentRotation';
import { useLatest } from './useLatest';
import type { CropZoomLiveRefs } from './useCropZoom';

type CropRect = Bounds;

interface UseCropRotationRefitOptions {
  cropRect: CropRect;
  setCropRect: Dispatch<SetStateAction<CropRect>>;
  fullBounds: { width: number; height: number };
  existingCropW: number;
  existingCropH: number;
  contentRotation: number;
  contentRotationLiveRef: MutableRefObject<number>;
  // Set by useCropHistorySync while an undo/redo is restoring the angle.
  rotationRestoreInProgressRef: MutableRefObject<boolean>;
  zoomRefs: CropZoomLiveRefs;
  onElementScale: (crop: { cropX: number; cropY: number; cropWidth: number; cropHeight: number }) => void;
}

export function useCropRotationRefit({
  cropRect,
  setCropRect,
  fullBounds,
  existingCropW,
  existingCropH,
  contentRotation,
  contentRotationLiveRef,
  rotationRestoreInProgressRef,
  zoomRefs,
  onElementScale,
}: UseCropRotationRefitOptions) {
  const {
    scaleCropRectRef,
    scaleCropWRef,
    scaleCropHRef,
    scaleFullBoundsRef,
    scaleElementRef,
    cropRectCanvasPosRef,
  } = zoomRefs;

  // ── Refit on angle change ────────────────────────────────────────────
  // Turning the image can leave the crop window hanging over a corner the
  // rotation just emptied. When that happens, zoom the image in by exactly
  // the shortfall and re-seat the window — Lightroom's behaviour.
  //
  // This is the ONLY place the image is allowed to change scale, and it
  // fires only when the ANGLE changes. Dragging or resizing the box never
  // reaches here, which is precisely why the image now stays put while the
  // box moves. The zoom is folded into the crop values, so the renderer
  // keeps drawing at natural size.
  // ── Zoom reference ───────────────────────────────────────────────────
  // The un-zoomed ("natural") image size this session measures against.
  //
  // The refit used to re-fit the CURRENT window against the CURRENT bounds,
  // which compounds: each angle change measured against an image the previous
  // angle change had already enlarged, so the zoom only ever ratcheted up.
  // Rotating out and back left the photo permanently larger, and a full 180°
  // — which geometrically needs exactly the same room as 0° — grew it twice.
  //
  // Anchoring to a fixed reference makes the applied scale a pure function of
  // the angle: the same angle always yields the same size, the zoom shrinks
  // back on the way out exactly as it grew on the way in, and ±180° lands on
  // the size it started at.
  // Holds the window's ORIGIN as well as the image size, both in natural
  // units. Position has to be anchored for the same reason size does: the
  // per-angle clamp that keeps the box inside the tilted image is lossy, so
  // deriving each frame from the previous frame's already-clamped position
  // lets the offset creep and never walk back. A crop framed hard against the
  // top edge would drift down and stay there once the angle returned to 0.
  const naturalBoundsRef = useRef({
    width: fullBounds.width,
    height: fullBounds.height,
    rectX: cropRect.x,
    rectY: cropRect.y,
  });
  const naturalSeededRef = useRef(false);
  if (!naturalSeededRef.current && fullBounds.width > 0 && fullBounds.height > 0) {
    naturalSeededRef.current = true;
    naturalBoundsRef.current = {
      width: fullBounds.width,
      height: fullBounds.height,
      rectX: cropRect.x,
      rectY: cropRect.y,
    };
  }

  /** Scale the reference image needs so `rect` fits at `deg`. Never below 1. */
  const appliedScaleFor = useCallback((rectW: number, rectH: number, deg: number) => {
    const nat = naturalBoundsRef.current;
    if (!nat.width || !nat.height) return 1;
    return Math.max(1, minImageScaleForRotation(nat.width, nat.height, rectW, rectH, deg));
  }, []);

  /**
   * Re-anchor the reference after a non-rotation change to the window
   * (resize, pan, option+scroll zoom, aspect-ratio change, undo restore).
   * Those legitimately redefine what "natural" means, so divide out whatever
   * zoom the current angle is responsible for and keep the remainder.
   */
  const reanchorNaturalBounds = useCallback(() => {
    const fb = scaleFullBoundsRef.current;
    const rect = scaleCropRectRef.current;
    if (!fb.width || !fb.height) return;
    const applied = appliedScaleFor(rect.width, rect.height, contentRotationLiveRef.current);
    naturalBoundsRef.current = {
      width: fb.width / applied,
      height: fb.height / applied,
      // Same divisor for the origin — the anchor is the window's position on
      // the un-zoomed image, so it survives any amount of angle-driven zoom.
      rectX: rect.x / applied,
      rectY: rect.y / applied,
    };
  }, [appliedScaleFor]);
  const reanchorRef = useLatest(reanchorNaturalBounds);

  // Set by the refit so the invalidation watcher below can tell the refit's
  // own write apart from a genuine user change to the window.
  const refitJustAppliedRef = useRef(false);

  // Anything that resizes the crop box or re-zooms the image (handle drag,
  // option+scroll, aspect-ratio change, undo restore) redefines the baseline.
  // Watching the window's SIZE catches all of them — the required scale for
  // an angle depends only on the reference bounds and the box's dimensions,
  // never on where the box sits — and covers the Straighten slider path too,
  // which has no gesture start/end to hook.
  useEffect(() => {
    if (refitJustAppliedRef.current) {
      refitJustAppliedRef.current = false;
      return;
    }
    reanchorRef.current();
  }, [cropRect.width, cropRect.height, existingCropW, existingCropH]);

  const refitAngleRef = useRef(contentRotation);
  useLayoutEffect(() => {
    if (refitAngleRef.current === contentRotation) return;
    refitAngleRef.current = contentRotation;

    // Undo/redo restored the angle together with the rect and crop values of
    // a consistent history entry. Refitting from the zoom reference here
    // would overwrite that entry with a re-derived framing (the reference was
    // re-anchored by any resize in between), so redo stopped being an exact
    // inverse. Keep the restored state; just re-anchor the reference to it.
    // (Layout effects run before the restore watcher clears the flag.)
    if (rotationRestoreInProgressRef.current) {
      reanchorRef.current();
      return;
    }

    const rect = scaleCropRectRef.current;
    const fb = scaleFullBoundsRef.current;
    if (!fb.width || !fb.height) return;

    // Size AND position for THIS angle, both measured against the fixed
    // reference — never against the current (already zoomed, already clamped)
    // state. Deriving from the anchor each time is what makes the whole
    // gesture reversible: the framing you started with is reproduced exactly
    // whenever the angle comes back, however far it wandered in between.
    const nat = naturalBoundsRef.current;
    const scale = appliedScaleFor(rect.width, rect.height, contentRotation);
    const newFullW = nat.width * scale;
    const newFullH = nat.height * scale;
    const zoom = newFullW / fb.width;
    if (!Number.isFinite(zoom) || zoom <= 0) return;

    // The window keeps its offset on the image: a crop framed against the top
    // edge stays against the top edge. It moves only where the tilt leaves it
    // no choice, and the clamp is the minimum correction for that.
    const seated = clampWindowToRotatedImage(newFullW, newFullH, contentRotation, {
      x: nat.rectX * scale,
      y: nat.rectY * scale,
      width: rect.width,
      height: rect.height,
    });
    const newRect = { x: seated.x, y: seated.y, width: rect.width, height: rect.height };

    if (zoom !== 1) {
      refitJustAppliedRef.current = true;
      // Same rule as option+scroll: the box holds its canvas position.
      const origin = cropOriginForStationaryWindow(
        scaleElementRef.current,
        cropRectCanvasPosRef.current,
        newRect,
        { width: newFullW, height: newFullH }
      );
      onElementScale({
        cropX: origin.cropX,
        cropY: origin.cropY,
        cropWidth: scaleCropWRef.current / zoom,
        cropHeight: scaleCropHRef.current / zoom,
      });
      setCropRect(newRect);
      return;
    }

    if (newRect.x !== rect.x || newRect.y !== rect.y) setCropRect(newRect);
  }, [contentRotation, onElementScale, setCropRect, appliedScaleFor]);

  return { reanchorRef };
}
