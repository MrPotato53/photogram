import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import { Image as KonvaImage, Group, Rect } from 'react-konva';
import type Konva from 'konva';
import type { Element } from '../../types';
import { getFullImageRect } from '../../utils/photoFraming';
import { planPhotoDraw } from '../../utils/konvaPhotoProps';
import { useNodeFollowers } from '../../hooks/canvas/useNodeFollowers';
import { applyPhotoCache, photoRasterInfo, targetRasterRatio, type RasterPolicy } from '../../utils/photoRaster';
import { registerRasterTarget } from '../../services/photoRasterQueue';
import { getBorder, getBorderRect, makeBorderedHitFunc } from '../../utils/photoBorder';

interface CanvasElementRendererProps {
  element: Element;
  loadedImage: HTMLImageElement | null;
  isSelected: boolean;
  isBeingCropped: boolean;
  onElementClick: (elementId: string, e: Konva.KonvaEventObject<MouseEvent>) => void;
  onDragStart: (elementId: string) => void;
  onDragMove: (elementId: string, e: Konva.KonvaEventObject<any>) => void;
  onDragEnd: (elementId: string, e: Konva.KonvaEventObject<any>) => void;
  onTransformEnd: (elementId: string, e: Konva.KonvaEventObject<Event>) => void;
  cropModeElementId: string | null;
  /**
   * Shared photo-raster policy (canvas-resolution preference, zoom, scale,
   * DPR). A stable ref: reading it at cache time means zoom changes never
   * re-render this component — see utils/photoRaster.
   */
  rasterPolicyRef: RefObject<RasterPolicy>;
}

/**
 * Simple rectangle hit function for Konva elements.
 * Replaces Konva's default pixel-perfect hit detection (which draws the full image
 * to a hidden canvas and calls getImageData on every mousemove) with a simple
 * rectangle fill. This reduces hit testing from O(image_pixels) to O(1) per element.
 */
// Outline widths in screen pixels. Every outline sets strokeScaleEnabled=false,
// which makes Konva stroke in screen space, so these stay constant at any zoom
// — never divide by zoom here (that made outlines thinner when zoomed in).
const SELECTED_OUTLINE_PX = 2;
const FRAME_OUTLINE_PX = 1;

function rectHitFunc(context: Konva.Context, shape: Konva.Shape) {
  context.beginPath();
  context.rect(0, 0, shape.width(), shape.height());
  context.closePath();
  context.fillStrokeShape(shape);
}

export const CanvasElementRenderer = memo(function CanvasElementRenderer({
  element,
  loadedImage,
  isSelected,
  isBeingCropped,
  onElementClick,
  onDragStart,
  onDragMove,
  onDragEnd,
  onTransformEnd,
  cropModeElementId,
  rasterPolicyRef,
}: CanvasElementRendererProps) {
  // Stable callbacks to avoid re-creating inline functions
  const handleClick = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => onElementClick(element.id, e),
    [element.id, onElementClick]
  );
  const handleTap = useCallback(
    (e: Konva.KonvaEventObject<TouchEvent>) =>
      onElementClick(element.id, e as unknown as Konva.KonvaEventObject<MouseEvent>),
    [element.id, onElementClick]
  );
  const handleDragStart = useCallback(
    () => onDragStart(element.id),
    [element.id, onDragStart]
  );
  const strokeRef = useRef<Konva.Rect>(null);
  // Photo border: drawn beneath the photo, follows it like the stroke.
  const borderRef = useRef<Konva.Rect>(null);
  const border = getBorder(element);
  const borderWidth = border?.width ?? 0;
  // Clicking or dragging the border acts on the photo.
  const hitFunc = useMemo(
    () => (borderWidth > 0 ? makeBorderedHitFunc(borderWidth) : rectHitFunc),
    [borderWidth]
  );
  // Visual group for the content-rotation branch. Follows the interaction
  // node via useNodeFollowers, same as the selection stroke.
  const clipGroupRef = useRef<Konva.Group>(null);
  // Whichever node actually receives input: the image itself normally, or
  // the invisible proxy Rect when content rotation splits the tree.
  const interactiveRef = useRef<Konva.Node | null>(null);
  const handleDragMove = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      // Followers (selection stroke, clip group) track the node through
      // useNodeFollowers, including any snap adjustment this handler makes.
      onDragMove(element.id, e);
    },
    [element.id, onDragMove]
  );
  const handleDragEnd = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      onDragEnd(element.id, e);
    },
    [element.id, onDragEnd]
  );
  const handleTransformEnd = useCallback(
    (e: Konva.KonvaEventObject<Event>) => {
      // Invalidate the cache before committing new dimensions. Konva stores the
      // cached bitmap at its original pixel size; blitting it inside the new
      // bounds would show the image at its old size for one frame. Clearing
      // here makes the post-commit paint use raw drawScene at the correct new
      // size (one slow frame) before useLayoutEffect rebuilds the cache.
      // Content-rotated elements cache the clip Group instead of the image.
      imageRef.current?.clearCache();
      clipGroupRef.current?.clearCache();
      onTransformEnd(element.id, e);
    },
    [element.id, onTransformEnd]
  );

  // Konva node cache: converts the KonvaImage's scene output to an offscreen
  // canvas at display resolution so Layer.draw() blits a small bitmap instead
  // of resampling the full source JPEG on every frame. Huge perf win on drag
  // (measured: ~200ms per drawImage → ~1ms per blit on large images).
  // Invalidate only on cache-relevant props — position changes (x/y) don't
  // require re-caching, and Transformer uses scaleX/Y during drag so width/height
  // only change on transformEnd.
  const imageRef = useRef<Konva.Image | null>(null);
  // useLayoutEffect so the cache is rebuilt synchronously before the browser
  // paints — otherwise the first post-commit paint draws with a stale cache
  // against the new dimensions, producing a one-frame flash on resize.
  // Density this photo's cache was last built at (undefined = not built).
  // Read by the adaptive-raster queue to decide whether zoom changed it.
  const appliedRatioRef = useRef<number | null | undefined>(undefined);
  // Content-rotated elements draw the FULL image clipped to the frame, so
  // the cache target is the clip Group — its raster is frame-sized (the
  // clip bounds), while caching the oversized image node would rasterize
  // the whole source extent.
  const getCacheNode = (rotatedNow: boolean): Konva.Node | null =>
    rotatedNow ? clipGroupRef.current : imageRef.current;

  useLayoutEffect(() => {
    const rotated = !isBeingCropped && (element.contentRotation ?? 0) !== 0;
    const node = getCacheNode(rotated);
    if (!node || !loadedImage) return;
    // In crop mode we render the full uncropped image and want live updates
    // (pan, aspect change), so cache would freeze the view. Clear it.
    if (isBeingCropped) {
      node.clearCache();
      appliedRatioRef.current = undefined;
      node.getLayer()?.batchDraw();
      return;
    }
    // Density from the shared policy (canvas-resolution preference + zoom,
    // capped by the photo's own pixels); null = "Full", draw from source.
    // Zoom changes don't re-run this effect — useAdaptiveRaster re-targets
    // existing caches through the queue registered below.
    const policy = rasterPolicyRef.current;
    const ratio = policy ? targetRasterRatio(policy, photoRasterInfo(element, loadedImage)) : null;
    applyPhotoCache(node, ratio);
    appliedRatioRef.current = ratio;
    node.getLayer()?.batchDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    loadedImage,
    isBeingCropped,
    element.width,
    element.height,
    element.cropX,
    element.cropY,
    element.cropWidth,
    element.cropHeight,
    // Toggling content rotation 0 ↔ non-zero remounts the image node into a
    // different tree shape; including it here re-caches the fresh node.
    element.contentRotation,
  ]);

  // Latest render inputs for the queue callbacks, which outlive renders.
  const rasterInputsRef = useRef({ element, loadedImage, isBeingCropped });
  rasterInputsRef.current = { element, loadedImage, isBeingCropped };
  useEffect(
    () =>
      registerRasterTarget(element.id, {
        currentRatio: () => appliedRatioRef.current,
        node: () => interactiveRef.current ?? imageRef.current,
        info: () => {
          const { element: el, loadedImage: img } = rasterInputsRef.current;
          return img ? photoRasterInfo(el, img) : null;
        },
        rebuild: (ratio) => {
          const { element: el, loadedImage: img, isBeingCropped: cropping } = rasterInputsRef.current;
          if (!img || cropping) return;
          const node = getCacheNode((el.contentRotation ?? 0) !== 0);
          if (!node) return;
          applyPhotoCache(node, ratio);
          appliedRatioRef.current = ratio;
          node.getLayer()?.batchDraw();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [element.id]
  );

  // Glue the decorative siblings to the interactive node. Binding to Konva's
  // attribute-change events covers every way an element can move — drag,
  // snap, imperative restore, aborted gesture — so no future code path has
  // to remember to re-seat them.
  useNodeFollowers(
    interactiveRef,
    [strokeRef, clipGroupRef, borderRef],
    [
      element.id,
      isSelected,
      !!border,
      isBeingCropped,
      (element.contentRotation ?? 0) !== 0,
      loadedImage,
    ]
  );

  const isDraggable = !element.locked && !cropModeElementId;

  // Render placeholder/frame elements
  if (element.type === 'placeholder') {
    const plusSize = Math.min(element.width, element.height) * 0.3;
    const centerX = element.width / 2;
    const centerY = element.height / 2;

    return (
      <>
      {/* Border: a sibling that follows the group (a child would enlarge
          the transform handles' box, which Konva measures from children). */}
      {border && (
        <Rect ref={borderRef} {...getBorderRect(element, border)} listening={false} perfectDrawEnabled={false} />
      )}
      <Group
        ref={(node) => {
          interactiveRef.current = node;
        }}
        key={element.id}
        id={element.id}
        x={element.x}
        y={element.y}
        width={element.width}
        height={element.height}
        rotation={element.rotation}
        draggable={isDraggable}
        onClick={handleClick}
        onTap={handleTap}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
        onTransformEnd={handleTransformEnd}
      >
        {/* Gray background */}
        <Rect
          width={element.width}
          height={element.height}
          fill="#e5e7eb"
          stroke={isSelected ? '#3b82f6' : '#d1d5db'}
          strokeWidth={isSelected ? SELECTED_OUTLINE_PX : FRAME_OUTLINE_PX}
          strokeScaleEnabled={false}
          dash={isSelected ? undefined : [8, 4]}
          hitFunc={hitFunc}
        />
        {/* Plus icon - horizontal line */}
        <Rect
          x={centerX - plusSize / 2}
          y={centerY - plusSize / 12}
          width={plusSize}
          height={plusSize / 6}
          fill="#9ca3af"
          listening={false}
        />
        {/* Plus icon - vertical line */}
        <Rect
          x={centerX - plusSize / 12}
          y={centerY - plusSize / 2}
          width={plusSize / 6}
          height={plusSize}
          fill="#9ca3af"
          listening={false}
        />
      </Group>
      </>
    );
  }

  // Render photo elements
  if (element.type !== 'photo') return null;

  // Show placeholder for missing/broken images
  if (!loadedImage) {
    return (
      <>
      {/* Border: a sibling that follows the group (a child would enlarge
          the transform handles' box, which Konva measures from children). */}
      {border && (
        <Rect ref={borderRef} {...getBorderRect(element, border)} listening={false} perfectDrawEnabled={false} />
      )}
      <Group
        ref={(node) => {
          interactiveRef.current = node;
        }}
        key={element.id}
        id={element.id}
        x={element.x}
        y={element.y}
        width={element.width}
        height={element.height}
        rotation={element.rotation}
        draggable={isDraggable}
        onClick={handleClick}
        onTap={handleTap}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
        onTransformEnd={handleTransformEnd}
      >
        {/* Error background */}
        <Rect
          width={element.width}
          height={element.height}
          fill="#fef2f2"
          stroke={isSelected ? '#3b82f6' : '#fca5a5'}
          strokeWidth={isSelected ? SELECTED_OUTLINE_PX : FRAME_OUTLINE_PX}
          strokeScaleEnabled={false}
          hitFunc={hitFunc}
        />
        {/* X icon - diagonal lines */}
        <Rect
          x={element.width / 2 - 2}
          y={element.height / 2 - 15}
          width={4}
          height={30}
          fill="#ef4444"
          rotation={45}
          offsetX={2}
          offsetY={15}
          listening={false}
        />
        <Rect
          x={element.width / 2 - 2}
          y={element.height / 2 - 15}
          width={4}
          height={30}
          fill="#ef4444"
          rotation={-45}
          offsetX={2}
          offsetY={15}
          listening={false}
        />
      </Group>
      </>
    );
  }

  const flipScaleX = element.flipX ? -1 : 1;
  const flipScaleY = element.flipY ? -1 : 1;

  if (isBeingCropped) {
    // Crop mode shows the WHOLE image behind the crop rectangle, so the node
    // is grown out to the full image's rect rather than the frame's.
    const full = getFullImageRect(element);
    const fullOffsetX = element.flipX ? full.width : 0;
    const fullOffsetY = element.flipY ? full.height : 0;

    return (
      <KonvaImage
        ref={imageRef}
        // Distinct key from the normal-mode node: crop enter/exit must
        // REMOUNT the image. The CropOverlay rotation preview mutates node
        // attrs imperatively; if React reused the node on exit, the prop
        // diff would see unchanged JSX values (e.g. rotation) and never
        // reset the imperative residue — leaving a cancelled straighten
        // visually applied.
        key={`${element.id}-cropmode`}
        id={element.id}
        image={loadedImage}
        x={full.x}
        y={full.y}
        width={full.width}
        height={full.height}
        rotation={element.rotation}
        scaleX={flipScaleX}
        scaleY={flipScaleY}
        offsetX={fullOffsetX}
        offsetY={fullOffsetY}
        draggable={false}
        listening={false}
        perfectDrawEnabled={false}
      />
    );
  }

  // Shared with the slide-thumbnail renderer so a photo can only look one
  // way — see planPhotoDraw.
  const plan = planPhotoDraw(element, loadedImage.naturalWidth, loadedImage.naturalHeight);

  // ── Content-rotation branch ──────────────────────────────────────────
  // Image rotated INSIDE an upright frame. Structure:
  //   1. clipped Group (visual only, listening=false) — frame-shaped clip
  //      containing the FULL image (no Konva crop) positioned so the crop
  //      window lands on the frame, rotated around the frame center and
  //      scaled by the adaptive cover factor. Drawing the full image (same
  //      as the crop-mode preview) lets content outside the stored window
  //      show through the frame when the rotation calls for it — a crop
  //      attr can't sample beyond its window.
  //   2. invisible proxy Rect carrying the element id + all interaction
  //      (drag, click, Transformer attachment). Its geometry == frame, so
  //      the Transformer box is correct (a clipped Group's getClientRect
  //      would report the oversized rotated content instead).
  // The proxy imperatively syncs the Group during drag/transform, same
  // pattern as the selection-stroke sync above. The zero-rotation path
  // below is byte-identical to the pre-feature renderer.
  if (plan.kind === 'rotated') {
    return (
      <>
        {border && (
          <Rect ref={borderRef} {...getBorderRect(element, border)} listening={false} perfectDrawEnabled={false} />
        )}
        <Group
          ref={clipGroupRef}
          key={`${element.id}-clip`}
          // width/height carry the frame size so cache bounds (here and in
          // the export path's re-cache) cover exactly the clipped area.
          {...plan.clip}
          clipFunc={(ctx) => {
            ctx.rect(0, 0, element.width, element.height);
          }}
          listening={false}
        >
          <KonvaImage
            ref={imageRef}
            image={loadedImage}
            {...plan.image}
            listening={false}
            perfectDrawEnabled={false}
          />
        </Group>
        {/* Interaction proxy — invisible, frame-shaped. Carries the element
            id so Transformer/selection lookups attach here. */}
        <Rect
          ref={interactiveRef as React.RefObject<Konva.Rect>}
          key={element.id}
          id={element.id}
          x={element.x}
          y={element.y}
          width={element.width}
          height={element.height}
          rotation={element.rotation}
          fill="#000"
          opacity={0}
          draggable={isDraggable}
          onClick={handleClick}
          onTap={handleTap}
          onDragStart={handleDragStart}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onTransformEnd={handleTransformEnd}
          perfectDrawEnabled={false}
          hitFunc={hitFunc}
        />
        {isSelected && (
          <Rect
            ref={strokeRef}
            x={element.x}
            y={element.y}
            width={element.width}
            height={element.height}
            rotation={element.rotation}
            stroke="#3b82f6"
            strokeWidth={SELECTED_OUTLINE_PX}
            strokeScaleEnabled={false}
            listening={false}
            perfectDrawEnabled={false}
          />
        )}
      </>
    );
  }

  return (
    <>
      {border && (
        <Rect
          ref={borderRef}
          // Same flip scale as the image node it follows (see getBorderRect).
          {...getBorderRect(element, border, flipScaleX, flipScaleY)}
          listening={false}
          perfectDrawEnabled={false}
        />
      )}
      <KonvaImage
        // Two roles: the cache target, and the node the user drags — so the
        // selection stroke follows THIS node.
        ref={(node) => {
          imageRef.current = node;
          interactiveRef.current = node;
        }}
        key={element.id}
        id={element.id}
        image={loadedImage}
        {...plan.image}
        draggable={isDraggable}
        onClick={handleClick}
        onTap={handleTap}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
        onTransformEnd={handleTransformEnd}
        perfectDrawEnabled={false}
        hitFunc={hitFunc}
      />
      {/* Selection stroke — separate node so selecting/deselecting doesn't
          invalidate the KonvaImage cache (a full re-rasterize of the source). */}
      {isSelected && (
        <Rect
          ref={strokeRef}
          x={element.x}
          y={element.y}
          width={element.width}
          height={element.height}
          rotation={element.rotation}
          scaleX={flipScaleX}
          scaleY={flipScaleY}
          offsetX={plan.image.offsetX}
          offsetY={plan.image.offsetY}
          stroke="#3b82f6"
          strokeWidth={SELECTED_OUTLINE_PX}
          strokeScaleEnabled={false}
          listening={false}
          perfectDrawEnabled={false}
        />
      )}
    </>
  );
});
