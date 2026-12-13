import type { Project } from '../types';
import { saveProjectThumbnail } from './tauri';
import { acquireProjectHold } from './projectSessions';
import { createSlideRenderer, type SlideRenderer } from '../utils/offscreenSlideRenderer';
import { DESIGN_HEIGHT } from '../utils/designConstants';
import { useProjectsStore } from '../stores/projectsStore';
import { useElementStore } from '../stores/elementStore';

/**
 * Home-screen thumbnails, saved in the background.
 *
 * This used to live inside the canvas component, debounced off its renders
 * and captured from its live stage. Leaving the project unmounted both, so
 * any save still waiting on its 5-second debounce was simply dropped — which
 * is most of them, since people tend to leave right after their last edit.
 *
 * Now: renders come from project DATA (no stage needed), leaving a project
 * flushes its pending save immediately, and the save holds the project in
 * memory until it lands. A failed save writes nothing, so the previous
 * thumbnail is kept rather than lost.
 */

const DEBOUNCE_MS = 5000;
/** Rendered height in pixels; the backend downsizes to its final 400px. */
const RENDER_HEIGHT = 480;
const JPEG_QUALITY = 0.85;

type ProjectContent = Pick<Project, 'elements' | 'slides' | 'mediaPool'>;

interface ThumbnailState {
  /** Latest project content not yet captured in a thumbnail. */
  pending: Project | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** Content the current thumbnail on disk was rendered from. */
  savedFrom: ProjectContent | null;
  hasThumbnail: boolean;
}

const states = new Map<string, ThumbnailState>();

function stateFor(projectId: string): ThumbnailState {
  const existing = states.get(projectId);
  if (existing) return existing;
  const created: ThumbnailState = { pending: null, timer: null, savedFrom: null, hasThumbnail: false };
  states.set(projectId, created);
  return created;
}

function contentOf(project: Project): ProjectContent {
  return { elements: project.elements, slides: project.slides, mediaPool: project.mediaPool };
}

/**
 * Project content is immutable (see historyStore), so reference equality on
 * the three content arrays is an exact "did anything visible change".
 */
function isCaptured(state: ThumbnailState, project: Project): boolean {
  const saved = state.savedFrom;
  return (
    !!saved &&
    saved.elements === project.elements &&
    saved.slides === project.slides &&
    saved.mediaPool === project.mediaPool
  );
}

/**
 * Call when a project opens fresh from disk. An existing thumbnail is taken
 * as current; a project without one gets one scheduled straight away.
 */
export function primeProjectThumbnail(project: Project): void {
  const state = stateFor(project.id);
  state.hasThumbnail = !!project.thumbnail;
  if (state.hasThumbnail && !state.pending) {
    state.savedFrom = contentOf(project);
    return;
  }
  noteProjectChanged(project);
}

/** Schedule a (debounced) thumbnail refresh for the project's latest state. */
export function noteProjectChanged(project: Project): void {
  const state = stateFor(project.id);
  if (isCaptured(state, project)) return;
  state.pending = project;
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    state.timer = null;
    // Rendering competes with a drag for the main thread; wait it out.
    if (useElementStore.getState().isDraggingElement && state.pending) {
      noteProjectChanged(state.pending);
      return;
    }
    void flushProjectThumbnail(project.id);
  }, DEBOUNCE_MS);
}

/** Save any pending thumbnail now (e.g. the user is leaving the project). */
export async function flushProjectThumbnail(projectId: string): Promise<void> {
  const state = states.get(projectId);
  if (!state) return;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  const project = state.pending;
  state.pending = null;
  if (!project || isCaptured(state, project)) return;
  // An empty project keeps the "no thumbnail" icon until it has content, but
  // one that HAD a thumbnail is refreshed so it stops showing deleted photos.
  if (project.elements.length === 0 && !state.hasThumbnail) return;

  const release = acquireProjectHold(projectId);
  let renderer: SlideRenderer | null = null;
  try {
    // Media thumbnails are plenty for a 400px image and decode far faster.
    renderer = await createSlideRenderer(project, 'thumbnail');
    const imageData = renderer.render(0, {
      pixelRatio: RENDER_HEIGHT / DESIGN_HEIGHT,
      format: 'jpeg',
      quality: JPEG_QUALITY,
    });
    const path = await saveProjectThumbnail(projectId, imageData);
    state.savedFrom = contentOf(project);
    state.hasThumbnail = true;
    useProjectsStore.getState().setProjectThumbnail(projectId, path, Date.now());
  } catch (error) {
    // Nothing was written, so the previous thumbnail stays on disk. Re-queue
    // so the next change (or the next leave) tries again.
    console.error('Background thumbnail save failed:', error);
    if (!state.pending) state.pending = project;
  } finally {
    renderer?.destroy();
    release();
  }
}
