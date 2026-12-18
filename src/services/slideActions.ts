import type { Slide } from '../types';
import { useProjectStore } from '../stores/projectStore';
import { schedulePersistProject } from './projectPersistence';
import { normalizeHex } from '../utils/color';
import { DEFAULT_SLIDE_BACKGROUND } from '../utils/slideBackground';

/**
 * Slide background commands. Like the edit bar's scrubbable fields, a colour
 * edit has two phases: `live` repaints while the user drags in the picker
 * (no undo step, no disk write) and `commit` records the settled colour as
 * one undo step and saves.
 */

export type EditPhase = 'live' | 'commit';

/** A live preview is showing that hasn't been committed yet. */
let hasUncommittedPreview = false;

function withBackground(slide: Slide, color: string): Slide {
  if (color === DEFAULT_SLIDE_BACKGROUND) {
    if (slide.backgroundColor === undefined) return slide;
    // Default is stored as "no override" so old and new files read the same.
    const { backgroundColor: _removed, ...rest } = slide;
    return rest;
  }
  return slide.backgroundColor === color ? slide : { ...slide, backgroundColor: color };
}

function applySlides(build: (slides: Slide[]) => Slide[], phase: EditPhase): void {
  const store = useProjectStore.getState();
  const project = store.project;
  if (!project) return;
  const slides = build(project.slides);
  const changed = slides.some((slide, i) => slide !== project.slides[i]);

  if (phase === 'live') {
    if (!changed) return;
    hasUncommittedPreview = true;
    store.setProjectSilent({ ...project, slides });
    return;
  }

  // Nothing new since the last undo step — don't record an empty one.
  if (!changed && !hasUncommittedPreview) return;
  hasUncommittedPreview = false;
  store.setProject({ ...project, slides }, { source: 'slide', actionType: 'update' });
  schedulePersistProject();
}

export function setSlideBackground(slideIndex: number, color: string, phase: EditPhase = 'commit'): void {
  const norm = normalizeHex(color);
  if (!norm) return;
  applySlides(
    (slides) => slides.map((slide, i) => (i === slideIndex ? withBackground(slide, norm) : slide)),
    phase
  );
}

/** Give every slide the same background. */
export function setAllSlidesBackground(color: string, phase: EditPhase = 'commit'): void {
  const norm = normalizeHex(color);
  if (!norm) return;
  applySlides((slides) => slides.map((slide) => withBackground(slide, norm)), phase);
}
