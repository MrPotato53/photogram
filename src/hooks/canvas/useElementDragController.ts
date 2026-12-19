import { useCallback, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react';
import type Konva from 'konva';
import type { Element, Guide, Project } from '../../types';
import type { HistoryOperationContext } from '../../types/history';
import { useElementStore } from '../../stores/elementStore';
import { useSnapStore, type SnapSettings } from '../../stores/snapStore';
import { useHistoryStore } from '../../stores/historyStore';
import { useGestureStore } from '../../stores/gestureStore';
import { useLatest } from '../crop/useLatest';
import { persistProjectNow } from '../../services/projectPersistence';
import { calculateSnapLines, findSnap, guidesEqual, type SnapLines } from '../../utils/snapping';
import { getRotatedBounds, type Bounds } from '../../utils/coordinates';
import { cropForFrame } from '../../utils/photoFraming';
import { getDesignPointer } from '../../utils/canvasViewport';
import { getSlideIndexFromCenter } from '../../utils/slideUtils';
import { findPlaceholderAt, type ReplaceTarget, type useCanvasFillMode } from './useCanvasFillMode';
import type { useCanvasAutoScroll } from './useCanvasAutoScroll';
import { buildReplacePayload, buildSwappedProject } from './elementDropTransfers';

type FillMode = ReturnType<typeof useCanvasFillMode>;
type AutoScroll = ReturnType<typeof useCanvasAutoScroll>;
type ClampToVisibleBounds = (
  x: number,
  y: number,
  elementWidth: number,
  elementHeight: number,
  rotation?: number
) => { x: number; y: number };

interface ElementDragControllerOptions {
  stageRef: RefObject<Konva.Stage>;
  project: Project | null;
  elements: Element[];
  /** Latest elements, for hit tests that must not add `elements` to deps. */
  elementsRef: MutableRefObject<Element[]>;
  elementMap: Map<string, Element>;
  designSize: { width: number; height: number };
  totalDesignWidth: number;
  numSlides: number;
  snapEnabled: boolean;
  snapSettings: SnapSettings;
  setActiveGuides: (guides: Guide[]) => void;
  clampToVisibleBounds: ClampToVisibleBounds;
  stopAutoScroll: AutoScroll['stopAutoScroll'];
  updateScrollSpeed: AutoScroll['updateScrollSpeed'];
  fillKeyRef: FillMode['fillKeyRef'];
  replaceKeyRef: FillMode['replaceKeyRef'];
  swapKeyRef: FillMode['swapKeyRef'];
  getFillBoundsExcluding: FillMode['getFillBoundsExcluding'];
  getReplacementTarget: FillMode['getReplacementTarget'];
  getSwapTarget: FillMode['getSwapTarget'];
  setFillPreviewState: Dispatch<SetStateAction<Bounds | null>>;
  setReplacePreviewState: Dispatch<SetStateAction<Bounds | null>>;
  setSwapPreviewState: Dispatch<SetStateAction<Bounds | null>>;
  selectElement: (id: string | null) => void;
  setCurrentSlide: (index: number) => void;
  updateElement: (elementId: string, updates: Partial<Element>) => Promise<void>;
  updateElementLocal: (elementId: string, updates: Partial<Element>) => void;
  setProject: (project: Project, context?: HistoryOperationContext) => void;
}

/**
 * Canvas element drag: snapping, the undo-cancel gesture, F/R/S drop
 * previews, and the swap / replace / fill transfers on drop. Handler
 * identities (and their dependency lists) are exactly those CanvasArea had
 * inline — CanvasElementRenderer is memoized on them.
 */
export function useElementDragController({
  stageRef,
  project,
  elements,
  elementsRef,
  elementMap,
  designSize,
  totalDesignWidth,
  numSlides,
  snapEnabled,
  snapSettings,
  setActiveGuides,
  clampToVisibleBounds,
  stopAutoScroll,
  updateScrollSpeed,
  fillKeyRef,
  replaceKeyRef,
  swapKeyRef,
  getFillBoundsExcluding,
  getReplacementTarget,
  getSwapTarget,
  setFillPreviewState,
  setReplacePreviewState,
  setSwapPreviewState,
  selectElement,
  setCurrentSlide,
  updateElement,
  updateElementLocal,
  setProject,
}: ElementDragControllerOptions) {
  const isDraggingRef = useRef<boolean>(false); // Track if we're currently dragging
  // True only while an undo-cancel is stopping the drag. Konva's stopDrag()
  // fires dragend synchronously, and without this flag handleDragEnd would
  // commit the half-finished move (or a held F/R/S drop) into history —
  // leaving a phantom entry that made the NEXT undo appear to do nothing.
  const isCancellingDragRef = useRef<boolean>(false);

  // Snap lines for the active drag. Computed once on drag start (they
  // depend only on other elements + slide geometry, which are frozen during
  // the gesture) and reused by every move event — recomputing them per-move
  // was the dominant per-frame drag cost.
  const dragSnapLinesRef = useRef<SnapLines | null>(null);

  // Element drag with snapping and fill/replace/swap previews.
  // Fill preview for element drag (updated during handleDragMove)
  const elementFillPreviewRef = useRef<Bounds | null>(null);
  // Replace preview for element drag (updated during handleDragMove)
  const elementReplacePreviewRef = useRef<Bounds | null>(null);
  // Swap preview for element drag (updated during handleDragMove)
  const elementSwapPreviewRef = useRef<Bounds | null>(null);

  // The document as of the latest render, read by the drag handlers instead
  // of closed over: depending on it re-created the handlers on every edit,
  // which re-rendered every memoized element renderer on the canvas.
  const liveRef = useLatest({ project, elements, elementMap });

  const handleDragMove = useCallback(
    (elementId: string, e: Konva.KonvaEventObject<DragEvent>) => {
      const { elementMap } = liveRef.current;
      const node = e.target;
      const element = elementMap.get(elementId);
      if (!element) return;

      let newX = node.x();
      let newY = node.y();

      // Compute cursor position in design space (shared by fill + replace)
      const pointer = getDesignPointer(node.getStage());
      const cursorX = pointer ? pointer.x : newX + element.width / 2;
      const cursorY = pointer ? pointer.y : newY + element.height / 2;

      // Fill mode preview during element drag. A placeholder frame under
      // the cursor wins over the snap-line region (the frame is the fill
      // target; region lookup splits multi-slide frames at the slide
      // boundary). Frame fill moves the element's media, so only preview
      // it for elements that have media.
      if (fillKeyRef.current) {
        const frame = element.mediaId
          ? findPlaceholderAt(elementsRef.current, cursorX, cursorY, elementId)
          : null;
        const bounds = frame ?? getFillBoundsExcluding(cursorX, cursorY, elementId);
        if (bounds && (
          !elementFillPreviewRef.current ||
          elementFillPreviewRef.current.x !== bounds.x ||
          elementFillPreviewRef.current.y !== bounds.y ||
          elementFillPreviewRef.current.width !== bounds.width ||
          elementFillPreviewRef.current.height !== bounds.height
        )) {
          elementFillPreviewRef.current = bounds;
          setFillPreviewState(bounds);
        }
      } else if (elementFillPreviewRef.current) {
        elementFillPreviewRef.current = null;
        setFillPreviewState(null);
      }

      // Replace mode preview during element drag
      if (replaceKeyRef.current) {
        const target = getReplacementTarget(cursorX, cursorY, elementId);
        if (target && (
          !elementReplacePreviewRef.current ||
          elementReplacePreviewRef.current.x !== target.x ||
          elementReplacePreviewRef.current.y !== target.y
        )) {
          elementReplacePreviewRef.current = target;
          setReplacePreviewState(target);
        } else if (!target && elementReplacePreviewRef.current) {
          elementReplacePreviewRef.current = null;
          setReplacePreviewState(null);
        }
      } else if (elementReplacePreviewRef.current) {
        elementReplacePreviewRef.current = null;
        setReplacePreviewState(null);
      }

      // Swap mode preview: highlight the frame this one will trade with.
      // Valid in both directions — dragging a photo onto an empty frame
      // (leaving an empty frame behind) or an empty frame onto a photo.
      if (swapKeyRef.current) {
        const target = getSwapTarget(cursorX, cursorY, elementId);
        if (target && (
          !elementSwapPreviewRef.current ||
          elementSwapPreviewRef.current.x !== target.x ||
          elementSwapPreviewRef.current.y !== target.y
        )) {
          elementSwapPreviewRef.current = target;
          setSwapPreviewState(target);
        } else if (!target && elementSwapPreviewRef.current) {
          elementSwapPreviewRef.current = null;
          setSwapPreviewState(null);
        }
      } else if (elementSwapPreviewRef.current) {
        elementSwapPreviewRef.current = null;
        setSwapPreviewState(null);
      }

      // Apply snapping (snap to slide boundaries and other elements).
      // Snap lines are computed ONCE per drag in handleDragStart (they
      // depend only on other elements + slide geometry, which are frozen
      // while dragging), so per-move work is just the cheap findSnap scan —
      // no throttle needed, and snapping responds on every frame.
      if (snapEnabled && !fillKeyRef.current && !replaceKeyRef.current && !swapKeyRef.current && dragSnapLinesRef.current) {
        // Snap the element's VISIBLE box. A rotated element's footprint is
        // not [x, x+width] (it rotates about its top-left anchor), so
        // snapping raw x/y would align an invisible box and leave the image
        // sitting somewhere off the guide.
        const elementRect = getRotatedBounds(
          newX,
          newY,
          element.width,
          element.height,
          element.rotation
        );
        const snapResult = findSnap(elementRect, dragSnapLinesRef.current, 10);
        // findSnap moved the visible box; shift the element's anchor by the
        // same amount (identical to assigning directly when unrotated).
        newX += snapResult.x - elementRect.x;
        newY += snapResult.y - elementRect.y;
        // Only push guides to the store when they actually changed — a
        // store set per mousemove would re-render CanvasSnapGuides for
        // nothing on most frames.
        if (!guidesEqual(useSnapStore.getState().activeGuides, snapResult.guides)) {
          setActiveGuides(snapResult.guides);
        }
      }

      // Clamp to bounds (cheap operation, always do it)
      const clamped = clampToVisibleBounds(newX, newY, element.width, element.height, element.rotation);
      node.x(clamped.x);
      node.y(clamped.y);

      // Update auto-scroll based on mouse position
      updateScrollSpeed(e.evt.clientX);
    },
    [liveRef, snapEnabled, setActiveGuides, clampToVisibleBounds, updateScrollSpeed, fillKeyRef, replaceKeyRef, swapKeyRef, getFillBoundsExcluding, getReplacementTarget, getSwapTarget, setFillPreviewState, setReplacePreviewState, setSwapPreviewState]
  );

  // Handle drag start — compute this drag's snap lines once (see ref above)
  const handleDragStart = useCallback((elementId: string) => {
    const { elements, elementMap } = liveRef.current;
    isDraggingRef.current = true;
    // Publish the drag so crop mode refuses to open mid-move and so `s`
    // switches from "toggle slides panel" to "swap" for its duration.
    useElementStore.getState().setDraggingElement(true);

    // Register the drag so undo can abandon it. Cancel puts the element back
    // where it was picked up and stops Konva's drag, so the pointer has to be
    // released and pressed again before the move can resume.
    const origin = elementMap.get(elementId);
    if (origin) {
      const { x: originX, y: originY } = origin;
      useGestureStore.getState().beginGesture({
        id: `element-drag:${elementId}`,
        cancel: () => {
          const node = stageRef.current?.findOne(`#${elementId}`);
          if (node) {
            isCancellingDragRef.current = true;
            try {
              node.stopDrag();
            } finally {
              isCancellingDragRef.current = false;
            }
            node.x(originX);
            node.y(originY);
          }
          stopAutoScroll();
          isDraggingRef.current = false;
          useElementStore.getState().setDraggingElement(false);
          dragSnapLinesRef.current = null;
          // Drop any in-flight drop previews so nothing commits behind us.
          elementFillPreviewRef.current = null;
          setFillPreviewState(null);
          elementReplacePreviewRef.current = null;
          setReplacePreviewState(null);
          elementSwapPreviewRef.current = null;
          setSwapPreviewState(null);
          setActiveGuides([]);
          // Local-only: the element never left its committed position, so
          // there is nothing to persist and nothing to add to history.
          updateElementLocal(elementId, { x: originX, y: originY });
        },
      });
    }
    // Dragging is an interaction: select the element (border + transformer
    // + current slide), same as a click. Konva fires dragstart without a
    // click when the user presses and immediately moves, which previously
    // left the dragged element unselected.
    if (useElementStore.getState().selectedElementId !== elementId) {
      selectElement(elementId);
      const el = elementMap.get(elementId);
      if (el) {
        const eb = getRotatedBounds(el.x, el.y, el.width, el.height, el.rotation);
        const slideIndex = getSlideIndexFromCenter(eb.x, eb.width, designSize.width);
        if (slideIndex >= 0 && slideIndex < numSlides) {
          setCurrentSlide(slideIndex);
        }
      }
    }
    dragSnapLinesRef.current = snapEnabled
      ? calculateSnapLines(
          elements,
          elementId,
          totalDesignWidth,
          designSize.height,
          snapSettings,
          designSize.width,
          numSlides
        )
      : null;
  }, [liveRef, snapEnabled, totalDesignWidth, designSize.height, designSize.width, numSlides, snapSettings, selectElement, setCurrentSlide, stopAutoScroll]);

  // Handle drag end - apply final snap (or fill mode) and persist position
  const handleDragEnd = useCallback(
    (elementId: string, e: Konva.KonvaEventObject<DragEvent>) => {
      // Undo cancelled this drag; the cancel handler restores and cleans up.
      if (isCancellingDragRef.current) return;

      const { project, elementMap } = liveRef.current;
      const node = e.target;
      const element = elementMap.get(elementId);
      if (!element) return;

      // Stop auto-scroll and reset drag state
      stopAutoScroll();
      isDraggingRef.current = false;
      useElementStore.getState().setDraggingElement(false);
      useGestureStore.getState().endGesture(`element-drag:${elementId}`);

      // Take this drag's snap lines and clear the ref (covers every exit
      // path below, including the replace/fill early returns)
      const dragSnapLines = dragSnapLinesRef.current;
      dragSnapLinesRef.current = null;

      // Clear fill/replace/swap previews
      elementFillPreviewRef.current = null;
      setFillPreviewState(null);
      elementReplacePreviewRef.current = null;
      setReplacePreviewState(null);
      elementSwapPreviewRef.current = null;
      setSwapPreviewState(null);

      let newX = node.x();
      let newY = node.y();

      // Cursor position in design space (shared by replace + fill modes)
      const pointer = getDesignPointer(node.getStage());
      const cursorX = pointer ? pointer.x : newX + element.width / 2;
      const cursorY = pointer ? pointer.y : newY + element.height / 2;

      // Replace mode: swap dragged element's media into the target
      // (photo or placeholder frame). Fill mode over a frame is the same
      // operation — the frame consumes the dragged element's media.
      // ── Swap: trade the two photos between their frames ────────────────
      // Both frames keep their own geometry (position, size, rotation,
      // z-order); only the image payloads change places. Each photo's own
      // edits travel with it — its straighten angle, flips, and crop — with
      // the crop re-shaped for the frame it lands in so nothing stretches.
      if (swapKeyRef.current) {
        const target = getSwapTarget(cursorX, cursorY, elementId);
        const partner = target && project
          ? project.elements.find(el => el.id === target.elementId) ?? null
          : null;
        // At least one side must hold an image — trading two empty frames
        // would be a no-op.
        if (project && partner && (element.mediaId || partner.mediaId)) {
          const updatedProject = buildSwappedProject(project, element, partner);

          // Neither asset is orphaned — both are still referenced, just by
          // the other element — so unlike replace there is nothing to
          // register for cleanup. One history entry for the whole swap.
          setProject(updatedProject, { source: 'element', actionType: 'update', elementId: element.id });
          // Return the dragged node to where it started: a swap moves
          // images, never frames.
          node.x(element.x);
          node.y(element.y);
          selectElement(element.id);
          void persistProjectNow();

          setActiveGuides([]);
          return;
        }
        // S held but not over a swappable frame — fall through and treat it
        // as an ordinary move rather than silently doing nothing.
      }

      if (element.mediaId && (replaceKeyRef.current || fillKeyRef.current)) {
        const target: ReplaceTarget | null = replaceKeyRef.current
          ? getReplacementTarget(cursorX, cursorY, elementId)
          : findPlaceholderAt(elementsRef.current, cursorX, cursorY, elementId);
        if (target && element.mediaId) {
          const mediaPool = project?.mediaPool || [];
          const payload = buildReplacePayload(element, element.mediaId, target, mediaPool);

          // Apply both mutations (update target + remove source) as a single
          // atomic operation so undo/redo treats it as one step.
          if (project) {
            const targetElement = project.elements.find(el => el.id === target.elementId);
            const updatedElements = project.elements
              .filter(el => el.id !== elementId) // remove the replacer
              .map(el => (el.id === target.elementId ? { ...el, ...payload } : el));

            const updatedProject = { ...project, elements: updatedElements };

            // Synchronous local update for immediate UI, as a single
            // history entry.
            setProject(updatedProject, { source: 'element', actionType: 'update', elementId: target.elementId });

            // The dragged element no longer exists — select the target
            // that received its media so the selection border lands on
            // the result instead of lingering on the destroyed node.
            selectElement(target.elementId);

            // Persist to backend
            void persistProjectNow();

            // The target's old embedded asset is no longer referenced by
            // the live project — register it for cleanup when it falls off
            // the history stack (mirrors removeElement).
            const oldAssetPath = targetElement?.assetPath;
            if (oldAssetPath && oldAssetPath !== element.assetPath) {
              useHistoryStore.getState().trackOrphanedAsset(oldAssetPath, targetElement?.mediaId);
            }
          }

          setActiveGuides([]);
          return;
        }
      }

      // Fill mode: snap element into the bounded region (use cursor, not
      // element center). Frame targets were already handled above.
      if (fillKeyRef.current) {
        const bounds = getFillBoundsExcluding(cursorX, cursorY, elementId);
        if (bounds) {
          // The element keeps its own image and stays selected — only its
          // frame changes — so this is a re-cover for the new bounds rather
          // than a transfer. The straighten angle stays with it, and the
          // crop is re-fitted for that angle so the tilt can't expose blank
          // corners in the new shape.
          const mediaPool = project?.mediaPool || [];
          const media = element.mediaId ? mediaPool.find(m => m.id === element.mediaId) : null;
          const crop = cropForFrame({
            mediaWidth: media?.width ?? element.width,
            mediaHeight: media?.height ?? element.height,
            frameWidth: bounds.width,
            frameHeight: bounds.height,
            contentRotation: element.contentRotation ?? 0,
          });

          // Filling means "become this area", which is an upright rectangle,
          // so the frame drops its canvas tilt. The photo's own properties —
          // straighten angle and flips — stay, as they do on swap/replace;
          // the crop above is re-fitted for the straighten angle.
          const fillUpdates = {
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            rotation: 0,
            ...crop,
            lastCropRatio: null,
          };

          // Set node position immediately so Konva doesn't flash the drag position
          node.x(bounds.x);
          node.y(bounds.y);
          node.rotation(0);

          // Synchronous local update so React renders correct position immediately
          // (updateElement is async — without this, a re-render from setFillPreviewState
          // would briefly show the element at its pre-drag position)
          updateElementLocal(elementId, fillUpdates);
          // Persist + push history entry
          updateElement(elementId, fillUpdates);

          setActiveGuides([]);

          const slideIndex = getSlideIndexFromCenter(bounds.x, bounds.width, designSize.width);
          if (slideIndex >= 0 && slideIndex < numSlides) {
            setCurrentSlide(slideIndex);
          }
          return;
        }
      }

      // Apply final snap on drop, reusing the lines computed at drag start
      if (snapEnabled && dragSnapLines) {
        // Snap the element's VISIBLE box. A rotated element's footprint is
        // not [x, x+width] (it rotates about its top-left anchor), so
        // snapping raw x/y would align an invisible box and leave the image
        // sitting somewhere off the guide.
        const elementRect = getRotatedBounds(
          newX,
          newY,
          element.width,
          element.height,
          element.rotation
        );
        const snapResult = findSnap(elementRect, dragSnapLines, 10);
        // findSnap moved the visible box; shift the element's anchor by the
        // same amount (identical to assigning directly when unrotated).
        newX += snapResult.x - elementRect.x;
        newY += snapResult.y - elementRect.y;
      }

      setActiveGuides([]);
      const clamped = clampToVisibleBounds(newX, newY, element.width, element.height, element.rotation);
      updateElement(elementId, { x: clamped.x, y: clamped.y });

      // Update current slide based on where element was dropped
      const db = getRotatedBounds(clamped.x, clamped.y, element.width, element.height, element.rotation);
      const slideIndex = getSlideIndexFromCenter(db.x, db.width, designSize.width);
      if (slideIndex >= 0 && slideIndex < numSlides) {
        setCurrentSlide(slideIndex);
      }
    },
    [liveRef, updateElement, updateElementLocal, setProject, setActiveGuides, clampToVisibleBounds, designSize.width, designSize.height, numSlides, setCurrentSlide, stopAutoScroll, snapEnabled, snapSettings, totalDesignWidth, fillKeyRef, replaceKeyRef, swapKeyRef, getFillBoundsExcluding, getReplacementTarget, getSwapTarget, setFillPreviewState, setReplacePreviewState, setSwapPreviewState, selectElement]
  );

  return { handleDragStart, handleDragMove, handleDragEnd };
}
