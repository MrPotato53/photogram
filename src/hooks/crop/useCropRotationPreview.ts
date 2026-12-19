import { useLayoutEffect, useRef } from 'react';
import type Konva from 'konva';
import type { Element } from '../../types';
import type { Bounds } from '../../utils/coordinates';
import { cropSessionToCanvas } from '../../utils/photoFraming';
import { planCropModeImage } from '../../utils/konvaPhotoProps';
import { contentRenderScale, contentPivotDisplay } from '../../utils/contentRotation';

interface UseCropRotationPreviewOptions {
  // The element as stored on the canvas (for flips and the base attrs).
  canvasElement: Element;
  // The same element in crop-session space (see toCropSessionElement).
  element: Element;
  canvasRotation: number;
  contentRotation: number;
  fullBounds: { width: number; height: number };
  fullBoundsX: number;
  fullBoundsY: number;
  existingCropX: number;
  existingCropY: number;
  // Live crop rect as drawn (stationary during option+pan).
  overlayCropRect: Bounds;
}

/**
 * Straighten preview: the rotated image's dark-shadow footprint (render
 * value) and the imperative transform of the crop-mode image node.
 */
export function useCropRotationPreview({
  canvasElement,
  element,
  canvasRotation,
  contentRotation,
  fullBounds,
  fullBoundsX,
  fullBoundsY,
  existingCropX,
  existingCropY,
  overlayCropRect,
}: UseCropRotationPreviewOptions) {
  // When content rotation is active, the rotation-preview effect below moves
  // the image node off the axis-aligned fullBounds rect: rotated around the
  // FULL IMAGE'S OWN (fixed) center and cover-scaled to keep the live crop
  // rect covered. Compute that transform's image footprint so the dark
  // shadow tracks the rotated image instead of the stale upright rect. Must
  // mirror the preview transform exactly; flip can be ignored because
  // mirroring maps the corner set onto itself.
  let rotatedShadow: {
    footprint: { x: number; y: number }[];
    hole: Bounds;
  } | null = null;
  if (contentRotation) {
    const rect = overlayCropRect;
    // Size-and-angle only — deliberately NOT a function of where the
    // window currently is. A position-dependent scale here is what used to
    // make the image rescale as the box was dragged sideways.
    const s = contentRenderScale(
      fullBounds.width,
      fullBounds.height,
      rect.width,
      rect.height,
      contentRotation
    );
    // Pivot uses the crop SESSION's base window (existingCropX/Y — constant
    // across a plain box-drag, only moving via Option+scroll/reset/aspect
    // changes), NOT the live-dragged rect — this is what keeps the
    // underlying image visually stationary while the box is repositioned.
    const pivot = contentPivotDisplay(
      element.x,
      element.y,
      element.rotation,
      fullBounds.width,
      fullBounds.height,
      existingCropX * fullBounds.width,
      existingCropY * fullBounds.height
    );
    const rad = ((element.rotation + contentRotation) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // Image corners relative to the image's OWN (fixed) center.
    const halfW = fullBounds.width / 2;
    const halfH = fullBounds.height / 2;
    const corners = [
      { x: -halfW, y: -halfH },
      { x: halfW, y: -halfH },
      { x: halfW, y: halfH },
      { x: -halfW, y: halfH },
    ];
    rotatedShadow = {
      footprint: corners.map((p) => {
        const dx = p.x * s;
        const dy = p.y * s;
        return { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
      }),
      hole: {
        x: fullBoundsX + rect.x,
        y: fullBoundsY + rect.y,
        width: rect.width,
        height: rect.height,
      },
    };
  }

  // ── Content-rotation live preview ────────────────────────────────────
  // Imperatively transforms the crop-mode full-image node (rendered by
  // CanvasElementRenderer) so it rotates around the FULL IMAGE'S OWN fixed
  // center — not the live crop-rect center — with the cover scale the final
  // render will use for the current window. Anchoring the pivot to the
  // image itself (rather than the window being dragged) is what keeps the
  // image visually still while the crop rect is repositioned; only the
  // scale grows as the window nears the rotated image's edge. What's inside
  // the crop rect during editing is therefore exactly the final composition.
  // Runs after every render (no deps array) so it always re-applies AFTER
  // react-konva has re-applied JSX props — otherwise a re-render would
  // stomp the imperative attrs. When rotation is 0 and was never applied,
  // this is a no-op, leaving every existing crop interaction untouched.
  const rotationPreviewRef = useRef<Konva.Group>(null);
  const previewAppliedRef = useRef(false);
  // useLayoutEffect (not useEffect) so the rotation is re-applied synchronously
  // before the browser paints. Otherwise, on entering crop mode for a
  // content-rotated photo, the freshly-mounted crop-mode image node paints once
  // at its base (unrotated) attrs before this effect reapplies the rotation —
  // a one-frame flash back to the original orientation.
  useLayoutEffect(() => {
    const stage = rotationPreviewRef.current?.getStage();
    if (!stage) return;
    const node = stage.findOne(`#${element.id}`) as Konva.Image | undefined;
    if (!node) return;
    const flipSX = canvasElement.flipX ? -1 : 1;
    const flipSY = canvasElement.flipY ? -1 : 1;

    if (!contentRotation) {
      if (previewAppliedRef.current) {
        // Restore the crop-mode base attrs — the same plan the
        // renderer's isBeingCropped branch draws from.
        node.setAttrs(planCropModeImage(canvasElement));
        node.getLayer()?.batchDraw();
        previewAppliedRef.current = false;
      }
      return;
    }

    const rect = overlayCropRect;
    // Normally exactly 1 — the image draws at natural size so its edges can
    // meet the crop rect. Depends on sizes and angle only, never on the
    // window's position, which is what keeps the image dead still while the
    // box is dragged.
    const s = contentRenderScale(
      fullBounds.width,
      fullBounds.height,
      rect.width,
      rect.height,
      contentRotation
    );
    // Pivot = the full image's own center — FIXED regardless of where the
    // live crop rect currently is, so dragging the rect never moves this
    // node. Content pivot (fullBounds.width/2, .height/2) is flip-invariant
    // (W/2 == W - W/2), unlike the old window-center pivot. The display
    // position composes element.rotation with the session's BASE window
    // (existingCropX/Y — constant across a plain box-drag; only Option
    // +scroll/reset/aspect changes move it), matching the shadow above and
    // the final renderer's nested-Group composition.
    const pivot = contentPivotDisplay(
      element.x,
      element.y,
      element.rotation,
      fullBounds.width,
      fullBounds.height,
      existingCropX * fullBounds.width,
      existingCropY * fullBounds.height
    );
    // The pivot is in session space; the image node lives on the canvas,
    // outside the overlay's rotated Group, so carry it across here.
    const pivotCanvas = cropSessionToCanvas(pivot, canvasRotation);
    node.offsetX(fullBounds.width / 2);
    node.offsetY(fullBounds.height / 2);
    node.x(pivotCanvas.x);
    node.y(pivotCanvas.y);
    node.rotation(canvasRotation + contentRotation);
    node.scaleX(s * flipSX);
    node.scaleY(s * flipSY);
    node.getLayer()?.batchDraw();
    previewAppliedRef.current = true;
  });

  return { rotationPreviewRef, rotatedShadow };
}
