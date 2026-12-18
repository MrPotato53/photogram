/**
 * Where the editor's remembered view lives: the web view's localStorage.
 * It is UI state, not project content, so it stays out of project files
 * (saving it there would touch modified times and the home-screen order).
 * Every read is checked (utils/viewMemory); a failed read or write only
 * means starting from defaults, never an error the user has to handle.
 */
import { CANVAS_ZOOM_LIMITS } from '../constants/zoomLimits';
import {
  pruneProjectViews,
  sanitizeProjectView,
  type ProjectView,
  type ProjectViews,
} from '../utils/viewMemory';

export const PANEL_LAYOUT_KEY = 'photogram.panelLayout.v1';
const PROJECT_VIEWS_KEY = 'photogram.projectViews.v1';

export function readStoredJson(key: string): unknown {
  try {
    const text = window.localStorage.getItem(key);
    return text === null ? null : JSON.parse(text);
  } catch (error) {
    console.warn(`Ignoring unreadable saved view state (${key}):`, error);
    return null;
  }
}

export function writeStoredJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn(`Could not save view state (${key}):`, error);
  }
}

function readProjectViews(): ProjectViews {
  const raw = readStoredJson(PROJECT_VIEWS_KEY);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const views: ProjectViews = {};
  for (const [id, value] of Object.entries(raw)) {
    const view = sanitizeProjectView(value, CANVAS_ZOOM_LIMITS);
    if (view) views[id] = view;
  }
  return views;
}

/** Where the user left `projectId`, or null for a project never opened. */
export function loadProjectView(projectId: string): ProjectView | null {
  return readProjectViews()[projectId] ?? null;
}

export function saveProjectView(projectId: string, view: ProjectView): void {
  writeStoredJson(PROJECT_VIEWS_KEY, { ...readProjectViews(), [projectId]: view });
}

let hasPruned = false;

/**
 * Drop views of deleted projects, once per app run: a project deleted and
 * then restored by undo in the same run keeps its view.
 */
export function pruneProjectViewsOnce(existingIds: Iterable<string>): void {
  if (hasPruned) return;
  hasPruned = true;
  const views = readProjectViews();
  const pruned = pruneProjectViews(views, existingIds);
  if (pruned !== views) writeStoredJson(PROJECT_VIEWS_KEY, pruned);
}
