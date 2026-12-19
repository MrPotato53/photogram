import { useProjectStore } from '../stores/projectStore';
import { useHistoryStore } from '../stores/historyStore';
import { useSlideStore } from '../stores/slideStore';
import { useElementStore } from '../stores/elementStore';
import { useCropStore } from '../stores/cropStore';
import { seedImageCache } from '../utils/imageCache';
import { flushPersistProject } from './projectPersistence';
import {
  captureProjectImages,
  parkSession,
  releaseParkedSession,
  takeParkedSession,
} from './projectSessions';
import { useTabsStore } from '../stores/tabsStore';
import { loadProjectView } from './viewStorage';
import { flushProjectThumbnail, noteProjectChanged, primeProjectThumbnail } from './projectThumbnail';

/**
 * Opening and leaving a project in the editor.
 *
 * The editor's stores hold one project at a time. Leaving parks the project
 * (see projectSessions) instead of discarding it; opening one that is still
 * parked restores it from memory — no disk read, no re-decode, undo history
 * intact — and otherwise loads it from disk as before.
 */

/** Make `projectId` the project the editor shows. */
export async function openProject(projectId: string): Promise<void> {
  const parked = takeParkedSession(projectId);
  if (parked) {
    // Seed photos BEFORE the project lands so the canvas's first pass finds
    // every image already decoded.
    for (const [url, img] of parked.images) seedImageCache(url, img);
    useProjectStore.getState().restoreProject(parked.project);
    useHistoryStore.getState().importSession(parked.history);
    const lastSlide = Math.max(0, parked.project.slides.length - 1);
    useSlideStore.setState({ currentSlideIndex: Math.min(parked.slideIndex, lastSlide) });
    return;
  }

  // Open on the slide the user was last on (set before the project lands so
  // the canvas's first pass already has it); clamped once the slide count is
  // known.
  const remembered = loadProjectView(projectId);
  useSlideStore.setState({ currentSlideIndex: remembered?.slideIndex ?? 0 });
  await useProjectStore.getState().loadProject(projectId);
  const loaded = useProjectStore.getState().project;
  if (loaded?.id !== projectId) return;
  const lastSlide = Math.max(0, loaded.slides.length - 1);
  if (useSlideStore.getState().currentSlideIndex > lastSlide) {
    useSlideStore.setState({ currentSlideIndex: lastSlide });
  }
  primeProjectThumbnail(loaded);
}

/**
 * The user is switching away from `projectId` (another tab, or home).
 * Persists anything pending, kicks off the thumbnail save, and parks the
 * project. Work already running for it (an export) is unaffected — it never
 * depended on the editor being open.
 */
export function leaveProject(projectId: string): void {
  // A crop session in progress is abandoned, not applied: restore the
  // element BEFORE reading the project, or the un-applied framing would be
  // persisted and parked as if the user had pressed Apply.
  useCropStore.getState().cancelCropMode();
  const project = useProjectStore.getState().project;
  if (!project || project.id !== projectId) {
    // Left before it finished loading; make sure the late result is dropped.
    useProjectStore.getState().clearProject();
    return;
  }

  flushPersistProject();

  // Capture the final state in the thumbnail NOW rather than after the
  // debounce — waiting is exactly what used to lose it.
  noteProjectChanged(project);
  void flushProjectThumbnail(projectId);

  parkSession({
    project,
    history: useHistoryStore.getState().exportSession(),
    slideIndex: useSlideStore.getState().currentSlideIndex,
    images: captureProjectImages(project),
  });

  // Closing the tab (rather than switching away) means the user is done
  // with it: don't keep it for the delay.
  const isTabStillOpen = useTabsStore
    .getState()
    .tabs.some((t) => t.type === 'project' && t.projectId === projectId);
  if (!isTabStillOpen) releaseParkedSession(projectId);

  useHistoryStore.getState().clear();
  useElementStore.getState().selectElement(null);
  useProjectStore.getState().clearProject();
}
