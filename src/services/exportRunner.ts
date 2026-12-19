import { v4 as uuidv4 } from 'uuid';
import type { Project } from '../types';
import {
  abortExport,
  beginExport,
  commitExport,
  showInFolder,
  writeExportSlide,
  type ExportOptions,
} from './tauri';
import { acquireProjectHold } from './projectSessions';
import { createSlideRenderer, type SlideRenderer } from '../utils/offscreenSlideRenderer';
import { useTaskStore, type UserTask } from '../stores/taskStore';

/**
 * Exports run here, outside the editor, so they survive the user switching
 * to another project or going home.
 *
 * Slides are rendered from a snapshot of the project taken when Export was
 * pressed (see offscreenSlideRenderer), so edits made while it runs can't
 * leak into the output. The export holds its project in memory until it
 * finishes, and shows in the task tray with a Cancel button so a stuck one is
 * never invisible or unstoppable.
 *
 * Slides stream to the backend one at a time as raw image bytes: slide N+1
 * renders while slide N is written, and only one or two slides are ever in
 * memory. They land in a staging folder and move into the output folder in
 * one final step, so a cancel or failure leaves no partial set behind.
 */

const DONE_DISMISS_MS = 2500;
const CANCELLED_DISMISS_MS = 1500;

const controllers = new Map<string, AbortController>();

class ExportCancelled extends Error {
  constructor() {
    super('Export cancelled');
  }
}

/**
 * Wait for the next paint, then resume on a macrotask. Rendering a slide is
 * synchronous and can take a few hundred ms at high resolution; yielding
 * between slides keeps the app responsive and lets progress repaint.
 */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

function update(id: string, patch: Partial<Omit<UserTask, 'id'>>): void {
  useTaskStore.getState().updateTask(id, patch);
}

function dismissLater(id: string, ms: number): void {
  setTimeout(() => useTaskStore.getState().removeTask(id), ms);
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new ExportCancelled();
}

/**
 * Render each slide and stage it. At most one write is in flight: the next
 * slide renders meanwhile, but never runs ahead by more than one.
 */
async function renderAndStage(
  taskId: string,
  exportId: string,
  renderer: SlideRenderer,
  options: ExportOptions,
  signal: AbortSignal
): Promise<void> {
  const renderOptions = {
    pixelRatio: options.pixelRatio,
    format: options.format,
    quality: options.quality,
  };
  let pendingWrite: Promise<void> | null = null;
  for (let position = 0; position < options.slideIndices.length; position++) {
    await yieldToBrowser();
    throwIfCancelled(signal);
    const blob = await renderer.renderBlob(options.slideIndices[position], renderOptions);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (pendingWrite) await pendingWrite;
    throwIfCancelled(signal);
    pendingWrite = writeExportSlide(exportId, position, options.format, bytes);
    // Surfaced by the await above or below; don't report it as unhandled
    // while the next slide renders.
    pendingWrite.catch(() => undefined);
    update(taskId, { current: position + 1, lastProgressAt: Date.now() });
  }
  if (pendingWrite) await pendingWrite;
}

async function run(
  taskId: string,
  project: Project,
  slideIndices: number[],
  options: ExportOptions
): Promise<void> {
  const controller = new AbortController();
  controllers.set(taskId, controller);
  const release = acquireProjectHold(project.id);
  let renderer: SlideRenderer | null = null;
  let exportId: string | null = null;

  try {
    renderer = await createSlideRenderer(project, 'full');
    throwIfCancelled(controller.signal);
    const missing = renderer.missingElementIds.length;
    if (missing > 0) {
      throw new Error(
        `${missing} photo${missing === 1 ? '' : 's'} couldn't be loaded. ` +
          'Relink missing media in the media pool, then export again.'
      );
    }

    update(taskId, { phase: 'rendering', lastProgressAt: Date.now() });
    exportId = await beginExport(options.outputFolder);
    await renderAndStage(taskId, exportId, renderer, { ...options, slideIndices }, controller.signal);
    renderer.destroy();
    renderer = null;

    // Last point a cancel takes effect: the commit only moves staged files
    // into place, and finishing it beats leaving a partial set behind.
    throwIfCancelled(controller.signal);
    update(taskId, { phase: 'saving', lastProgressAt: Date.now() });
    const filePaths = await commitExport(exportId, { ...options, slideIndices });
    exportId = null;

    update(taskId, { phase: 'done', lastProgressAt: Date.now() });
    dismissLater(taskId, DONE_DISMISS_MS);
    if (filePaths.length > 0) {
      await showInFolder(filePaths[0]).catch((error: unknown) => {
        console.error('Failed to reveal export in Finder:', error);
      });
    }
  } catch (error) {
    if (error instanceof ExportCancelled) {
      update(taskId, { phase: 'cancelled' });
      dismissLater(taskId, CANCELLED_DISMISS_MS);
      return;
    }
    console.error('Export failed:', error);
    update(taskId, {
      phase: 'error',
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  } finally {
    renderer?.destroy();
    // Cancelled or failed before the commit: drop what was staged.
    if (exportId) {
      await abortExport(exportId).catch((error: unknown) => {
        console.error('Failed to clean up a cancelled export:', error);
      });
    }
    controllers.delete(taskId);
    release();
  }
}

/** Start exporting `slideIndices` of `project`. Returns the task id. */
export function startExport(project: Project, slideIndices: number[], options: ExportOptions): string {
  const id = uuidv4();
  const now = Date.now();
  useTaskStore.getState().addTask({
    id,
    projectId: project.id,
    projectName: project.name,
    current: 0,
    total: slideIndices.length,
    phase: 'preparing',
    startedAt: now,
    lastProgressAt: now,
  });
  void run(id, project, slideIndices, options);
  return id;
}

/**
 * Stop an export. Until the final commit this aborts it and nothing is
 * written. The commit (moving staged files into place) can't be
 * interrupted, so then the task is just hidden — its project hold is still
 * released when the commit returns.
 */
export function cancelExport(taskId: string): void {
  const task = useTaskStore.getState().tasks.find((t) => t.id === taskId);
  const controller = controllers.get(taskId);
  if (task?.phase !== 'saving' && controller && !controller.signal.aborted) {
    controller.abort();
    return;
  }
  useTaskStore.getState().removeTask(taskId);
}

/** Dismiss a finished or failed task from the tray. */
export function dismissTask(taskId: string): void {
  useTaskStore.getState().removeTask(taskId);
}
