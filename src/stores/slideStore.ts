import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import type { Slide, Template, Element } from '../types';
import { persistProjectNow } from '../services/projectPersistence';
import { withOwnAssetCopy } from '../services/elementAssets';
import { MAX_SLIDES } from '../constants/canvasLayout';
import { nextZIndex } from '../utils/zIndex';
import { getSlideWidth } from '../utils/designConstants';
import { getSlideIndexFromCenter } from '../utils/slideUtils';
import { getRotatedBounds } from '../utils/coordinates';
import { inheritedBackground } from '../utils/slideBackground';
import { slideFromTemplate } from '../utils/templateSlide';
import { useProjectStore } from './projectStore';
import { useHistoryStore } from './historyStore';
import { useElementStore } from './elementStore';
import { useCropStore } from './cropStore';
import { settleCropForProjectWrite } from './cropWriteGuard';
import type { AspectRatio } from '../types';

// Home slide = the slide under the element's CENTER — the same rule the
// rest of the app uses (selection, slide indicators, template capture via
// getElementsOnSlide). Slide ops previously homed by left edge, which
// disagreed for multi-slide spreads: a 2-panel image spanning slides
// [N, N+1] reads as belonging to N+1 everywhere in the UI (center floors
// to the right slide on the exact boundary), but reorder/remove treated
// it as N's content — so moving the spread's slide shifted the image into
// the wrong slot (off-canvas when it was the last slide).
// Clamped to [0, numSlides-1]: elements can hang off either canvas edge
// (drag clamp allows up to -width+50 / totalWidth-50), which would give
// out-of-range indices and silently exempt them from remove/reorder/shift
// logic.
function getHomeSlideIndex(element: Element, slideWidth: number, numSlides: number): number {
  // Measure the element's VISIBLE centre: elements rotate about their
  // top-left anchor, so for a rotated element x + width/2 is not where it
  // appears (at 90° the footprint is entirely left of x) and it would be
  // filed under a slide it isn't on — which then misdirects reorder and
  // remove, exactly the class of bug the comment above describes.
  const b = getRotatedBounds(element.x, element.y, element.width, element.height, element.rotation);
  const idx = getSlideIndexFromCenter(b.x, b.width, slideWidth);
  return Math.max(0, Math.min(numSlides - 1, idx));
}

interface SlideState {
  currentSlideIndex: number;

  setCurrentSlide: (index: number) => void;
  addSlide: () => Promise<void>;
  addSlideWithTemplate: (template: Template) => Promise<void>;
  removeSlide: (slideIndex: number) => Promise<void>;
  reorderSlides: (fromIndex: number, toIndex: number) => Promise<void>;
  duplicateSlide: (slideIndex: number) => Promise<void>;
}

export const useSlideStore = create<SlideState>((set, get) => ({
  currentSlideIndex: 0,

  setCurrentSlide: (index: number) => {
    const project = useProjectStore.getState().project;
    if (project && index >= 0 && index < project.slides.length) {
      set({ currentSlideIndex: index });
    }
  },

  addSlide: async () => {
    const peek = useProjectStore.getState().project;
    if (!peek || peek.slides.length >= MAX_SLIDES) return;
    const project = settleCropForProjectWrite();
    if (!project) return;

    if (project.slides.length >= MAX_SLIDES) return;

    const newSlideIndex = project.slides.length;
    const newSlide: Slide = {
      id: uuidv4(),
      order: newSlideIndex,
      // Continue the colour of the slide it's appended after.
      ...inheritedBackground(project.slides[project.slides.length - 1]),
    };

    const updatedProject = {
      ...project,
      slides: [...project.slides, newSlide],
    };

    useProjectStore.getState().setProject(updatedProject, {
      source: 'slide',
      actionType: 'add',
    });
    set({ currentSlideIndex: newSlideIndex });
    void persistProjectNow();
  },

  addSlideWithTemplate: async (template: Template) => {
    const peek = useProjectStore.getState().project;
    if (!peek || peek.slides.length >= MAX_SLIDES) return;
    const project = settleCropForProjectWrite();
    if (!project) return;

    if (project.slides.length >= MAX_SLIDES) return;

    const newSlideIndex = project.slides.length;
    const { slide: newSlide, elements: newElements } = slideFromTemplate(template, {
      slideIndex: newSlideIndex,
      designWidth: getSlideWidth(project.aspectRatio),
      previousSlide: project.slides[project.slides.length - 1],
      baseZIndex: nextZIndex(project.elements),
    });

    const updatedProject = {
      ...project,
      slides: [...project.slides, newSlide],
      elements: [...project.elements, ...newElements],
    };

    useProjectStore.getState().setProject(updatedProject, {
      source: 'template',
      actionType: 'apply',
    });
    set({ currentSlideIndex: newSlideIndex });
    void persistProjectNow();
  },

  removeSlide: async (slideIndex: number) => {
    const peek = useProjectStore.getState().project;
    if (!peek || peek.slides.length <= 1) return;
    const project = settleCropForProjectWrite();
    const { currentSlideIndex } = get();
    if (!project) return;

    // Must have at least 1 slide
    if (project.slides.length <= 1) return;

    // Calculate slide width for element repositioning
    const aspectRatio: AspectRatio = project.aspectRatio;
    const slideWidth = getSlideWidth(aspectRatio);

    // Find elements "homed" on this slide (slide under the element center)
    // and remove them
    const removedElements = project.elements.filter(
      (element) => getHomeSlideIndex(element, slideWidth, project.slides.length) === slideIndex
    );
    const updatedElements = project.elements.filter(
      (element) => getHomeSlideIndex(element, slideWidth, project.slides.length) !== slideIndex
    );

    // Adjust x coordinates for elements on slides after the deleted one
    const adjustedElements = updatedElements.map((element) => {
      const homeSlideIndex = getHomeSlideIndex(element, slideWidth, project.slides.length);
      if (homeSlideIndex > slideIndex) {
        return { ...element, x: element.x - slideWidth };
      }
      return element;
    });

    // New objects for order updates — never mutate current store state
    const updatedSlides = project.slides
      .filter((_, index) => index !== slideIndex)
      .map((slide, index) => ({ ...slide, order: index }));

    const updatedProject = { ...project, slides: updatedSlides, elements: adjustedElements };

    // Adjust current slide index if needed
    let newCurrentIndex = currentSlideIndex;
    if (currentSlideIndex >= updatedSlides.length) {
      newCurrentIndex = updatedSlides.length - 1;
    } else if (currentSlideIndex > slideIndex) {
      newCurrentIndex = currentSlideIndex - 1;
    }

    useProjectStore.getState().setProject(updatedProject, {
      source: 'slide',
      actionType: 'delete',
      slideIndex,
    });
    set({ currentSlideIndex: newCurrentIndex });

    // If the selected element was deleted with the slide, clear the
    // selection so the transformer border doesn't linger on a node
    // that no longer exists.
    const elementStore = useElementStore.getState();
    if (
      elementStore.selectedElementId &&
      removedElements.some((el) => el.id === elementStore.selectedElementId)
    ) {
      elementStore.selectElement(null);
    }

    // Leave crop mode if the cropping element went with the slide (same
    // as elementStore.removeElement). Otherwise cropModeElementId outlives
    // its element: no overlay renders, every element stays undraggable,
    // and Cmd+Z routes to the empty crop stack so the deletion can't be
    // undone.
    const { cropModeElementId } = useCropStore.getState();
    if (cropModeElementId && removedElements.some((el) => el.id === cropModeElementId)) {
      useCropStore.getState().exitCropMode();
    }

    // Track embedded assets of removed elements so their files are
    // cleaned up when the deletion falls off the history stack (same
    // pattern as elementStore.removeElement — without this, slide
    // deletion orphans asset files on disk forever).
    for (const element of removedElements) {
      if (element.assetPath) {
        useHistoryStore.getState().trackOrphanedAsset(element.assetPath, element.mediaId);
      }
    }
    void persistProjectNow();
  },

  reorderSlides: async (fromIndex: number, toIndex: number) => {
    const peek = useProjectStore.getState().project;
    if (!peek || fromIndex === toIndex) return;
    if (fromIndex < 0 || fromIndex >= peek.slides.length) return;
    if (toIndex < 0 || toIndex >= peek.slides.length) return;
    const project = settleCropForProjectWrite();
    const { currentSlideIndex } = get();
    if (!project) return;
    if (fromIndex === toIndex) return;
    if (fromIndex < 0 || fromIndex >= project.slides.length) return;
    if (toIndex < 0 || toIndex >= project.slides.length) return;

    const aspectRatio: AspectRatio = project.aspectRatio;
    const slideWidth = getSlideWidth(aspectRatio);

    // Reorder slides array — new objects for order updates, never mutate
    // current store state
    const reordered = [...project.slides];
    const [movedSlide] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, movedSlide);
    const newSlides = reordered.map((slide, index) => ({ ...slide, order: index }));

    // Adjust element positions based on slide movement
    // Elements stay with their "home" slide (slide under the element center)
    const adjustedElements = project.elements.map((element) => {
      const homeSlideIndex = getHomeSlideIndex(element, slideWidth, project.slides.length);

      if (homeSlideIndex === fromIndex) {
        // Element is homed on the moved slide - move it to new position
        const offsetWithinSlide = element.x - fromIndex * slideWidth;
        return { ...element, x: toIndex * slideWidth + offsetWithinSlide };
      } else if (fromIndex < toIndex) {
        // Slide moved right: elements on slides between fromIndex+1 and toIndex shift left
        if (homeSlideIndex > fromIndex && homeSlideIndex <= toIndex) {
          return { ...element, x: element.x - slideWidth };
        }
      } else {
        // Slide moved left: elements on slides between toIndex and fromIndex-1 shift right
        if (homeSlideIndex >= toIndex && homeSlideIndex < fromIndex) {
          return { ...element, x: element.x + slideWidth };
        }
      }
      return element;
    });

    const updatedProject = { ...project, slides: newSlides, elements: adjustedElements };

    // Update current slide index to follow the moved slide if it was selected
    let newCurrentIndex = currentSlideIndex;
    if (currentSlideIndex === fromIndex) {
      newCurrentIndex = toIndex;
    } else if (fromIndex < toIndex) {
      if (currentSlideIndex > fromIndex && currentSlideIndex <= toIndex) {
        newCurrentIndex = currentSlideIndex - 1;
      }
    } else {
      if (currentSlideIndex >= toIndex && currentSlideIndex < fromIndex) {
        newCurrentIndex = currentSlideIndex + 1;
      }
    }

    useProjectStore.getState().setProject(updatedProject, {
      source: 'slide',
      actionType: 'reorder',
    });
    set({ currentSlideIndex: newCurrentIndex });
    void persistProjectNow();
  },

  duplicateSlide: async (slideIndex: number) => {
    const peek = useProjectStore.getState().project;
    if (!peek || peek.slides.length >= MAX_SLIDES) return;
    const project = settleCropForProjectWrite();
    if (!project) return;

    if (project.slides.length >= MAX_SLIDES) return;

    const slideWidth = getSlideWidth(project.aspectRatio);
    const slideLeft = slideIndex * slideWidth;
    const slideRight = (slideIndex + 1) * slideWidth;

    // Find all elements that are on this slide
    const slideElements = project.elements.filter((element) => {
      const elementLeft = element.x;
      const elementRight = element.x + element.width;
      return elementRight > slideLeft && elementLeft < slideRight;
    });

    // Photo elements get their own embedded asset copy so the duplicate
    // doesn't share a file with the original — asset cleanup on history
    // prune would delete the shared file out from under the survivor.
    const copies: { source: Element; copy: Element }[] = [];
    for (const element of slideElements) {
      copies.push({ source: element, copy: await withOwnAssetCopy(project, { ...element, id: uuidv4() }) });
    }

    // Build the result from the LATEST state: the copies take time, and
    // edits made meanwhile (a drag, a colour change) must survive. Each
    // duplicate takes its source's current values; one deleted meanwhile
    // is skipped, one whose photo was replaced meanwhile drops the stale
    // asset copy (it falls back to the media file; the sweep collects it).
    const latest = settleCropForProjectWrite();
    if (!latest || latest.id !== project.id) return;
    if (latest.slides.length >= MAX_SLIDES || slideIndex >= latest.slides.length) return;
    // Create new slide immediately after the source slide
    const newSlideIndex = slideIndex + 1;
    const newSlide: Slide = {
      id: uuidv4(),
      order: newSlideIndex,
      ...inheritedBackground(latest.slides[slideIndex]),
    };

    const latestById = new Map(latest.elements.map((e) => [e.id, e]));
    const baseZIndex = nextZIndex(latest.elements);
    const duplicatedElements: Element[] = copies.flatMap(({ source, copy }, index) => {
      const current = latestById.get(source.id);
      if (!current) return [];
      const sameImage = current.mediaId === source.mediaId && current.assetPath === source.assetPath;
      return [{
        ...current,
        id: copy.id,
        x: current.x + slideWidth, // Shift to next slide position
        zIndex: baseZIndex + index,
        assetPath: sameImage ? copy.assetPath : undefined,
      }];
    });

    // Shift existing slides after the insertion point
    const updatedSlides = [
      ...latest.slides.slice(0, newSlideIndex),
      newSlide,
      ...latest.slides.slice(newSlideIndex).map((slide) => ({
        ...slide,
        order: slide.order + 1,
      })),
    ];

    // Shift elements on slides after the new slide
    const updatedElements = latest.elements.map((element) => {
      const homeSlideIndex = getHomeSlideIndex(element, slideWidth, latest.slides.length);
      if (homeSlideIndex >= newSlideIndex) {
        return { ...element, x: element.x + slideWidth };
      }
      return element;
    });

    const updatedProject = {
      ...latest,
      slides: updatedSlides,
      elements: [...updatedElements, ...duplicatedElements],
    };

    useProjectStore.getState().setProject(updatedProject, {
      source: 'slide',
      actionType: 'duplicate',
      slideIndex,
    });
    set({ currentSlideIndex: newSlideIndex });
    void persistProjectNow();
  },
}));

