import { updateProject } from './tauri';
import { useProjectStore } from '../stores/projectStore';
import { useSaveStatusStore } from '../stores/saveStatusStore';
import type { Project } from '../types';

/**
 * The one way project edits reach disk.
 *
 * Memory is the source of truth and the file catches up. Every edit lands in
 * the store first (instantly, with its undo entry); this module then writes
 * the LATEST state of the project. Because each write carries the whole
 * document, a retry is always safe and always converges: there is no
 * partial state to reconcile and no edit that can be written out of order.
 *
 *   • schedulePersistProject — debounced, for high-frequency edits
 *     (drag ends, nudges, colour scrubs).
 *   • persistProjectNow — immediate, for discrete actions (add, delete,
 *     paste, slide changes, undo/redo).
 *
 * A write that fails stays pending and is retried with backoff, on the next
 * edit, and when the window regains focus. Failures surface through
 * saveStatusStore; quitting waits for pending writes (see quitGuard).
 */

const PERSIST_DEBOUNCE_MS = 500;
const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

/** The backend refuses to recreate a deleted project's file. */
const PROJECT_GONE_ERROR = 'Project no longer exists';

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;

/** Latest not-yet-saved version of each project, by id. */
const unsaved = new Map<string, Project>();
/** The write currently running for a project, if any. */
const inFlight = new Map<string, Promise<boolean>>();
/** Projects whose most recent write failed, with the reason. */
const failures = new Map<string, string>();

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'Unknown error';
}

function publishStatus(): void {
  const first = failures.entries().next();
  useSaveStatusStore
    .getState()
    .setFailure(first.done ? null : { projectId: first.value[0], message: first.value[1] });
}

function scheduleRetry(): void {
  if (retryTimer || failures.size === 0) return;
  const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)];
  retryAttempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void drainAll();
  }, delay);
}

function onWriteSucceeded(projectId: string): void {
  failures.delete(projectId);
  if (failures.size === 0) {
    retryAttempt = 0;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }
  publishStatus();
}

/** Returns true when the write is settled anyway (project deleted). */
function onWriteFailed(projectId: string, error: unknown): boolean {
  const message = errorMessage(error);
  if (message.includes(PROJECT_GONE_ERROR)) {
    // Deleted while a write was pending: nothing left to save it to.
    unsaved.delete(projectId);
    onWriteSucceeded(projectId);
    return true;
  }
  console.error(`Failed to save project ${projectId}:`, error);
  failures.set(projectId, message);
  publishStatus();
  scheduleRetry();
  return false;
}

async function writeLatest(projectId: string): Promise<boolean> {
  const project = unsaved.get(projectId);
  if (!project) return true;
  try {
    await updateProject(project);
    // A newer version may have arrived while this one was being written;
    // it stays pending and the caller's loop writes it next.
    if (unsaved.get(projectId) === project) unsaved.delete(projectId);
    onWriteSucceeded(projectId);
    return true;
  } catch (error) {
    return onWriteFailed(projectId, error);
  }
}

/**
 * Write a project's pending version, then any version that arrived during
 * the write. Concurrent callers share the running write. Resolves true once
 * nothing is pending for the project; false if a write failed (it stays
 * pending and will be retried).
 */
function drain(projectId: string): Promise<boolean> {
  const running = inFlight.get(projectId);
  // Joining a write that fails doesn't retry at once: the backoff timer
  // owns retries, so a run of edits during a failure isn't a write storm.
  if (running) return running.then((ok) => (ok ? drain(projectId) : false));
  if (!unsaved.has(projectId)) return Promise.resolve(true);

  const run = (async () => {
    while (unsaved.has(projectId)) {
      if (!(await writeLatest(projectId))) return false;
    }
    return true;
  })();
  inFlight.set(projectId, run);
  void run.finally(() => {
    if (inFlight.get(projectId) === run) inFlight.delete(projectId);
  });
  return run;
}

async function drainAll(): Promise<boolean> {
  const results = await Promise.all([...unsaved.keys()].map(drain));
  return results.every(Boolean);
}

/** Record the live project as needing a save. */
function markLiveProjectUnsaved(): string | null {
  const project = useProjectStore.getState().project;
  if (!project) return null;
  unsaved.set(project.id, project);
  return project.id;
}

export function schedulePersistProject(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    void flushPersistProject();
  }, PERSIST_DEBOUNCE_MS);
}

/**
 * Save the live project now, cancelling any pending debounced save. Also
 * retries every other project with a failed save. Resolves (never rejects)
 * once this write has landed or failed.
 */
export function flushPersistProject(): Promise<void> {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  const projectId = markLiveProjectUnsaved();
  for (const id of unsaved.keys()) {
    if (id !== projectId) void drain(id);
  }
  return projectId ? drain(projectId).then(() => undefined) : Promise.resolve();
}

/**
 * Write the live project only if a change is still waiting (a debounced
 * save, or a failed write being retried). For checkpoints like entering
 * crop mode, where an already-saved project needs no write.
 */
export function flushPendingPersistProject(): Promise<void> {
  const liveId = useProjectStore.getState().project?.id;
  const isPending = debounceTimer !== null || (liveId !== undefined && unsaved.has(liveId));
  return isPending ? flushPersistProject() : Promise.resolve();
}

/** Save the live project immediately: for discrete, user-visible actions. */
export function persistProjectNow(): Promise<void> {
  return flushPersistProject();
}

/**
 * Save a project that is not the live one (e.g. a parked copy updated in
 * the background). Same retry guarantees as the live project.
 */
export function persistProjectSnapshot(project: Project): Promise<boolean> {
  unsaved.set(project.id, project);
  return drain(project.id);
}

/** The newest copy of a project still waiting to be written, if any. */
export function pendingProjectSave(projectId: string): Project | undefined {
  return unsaved.get(projectId);
}

/** Write everything pending (quit). Resolves true when all of it is on disk. */
export async function flushAllPendingSaves(): Promise<boolean> {
  await flushPersistProject();
  return drainAll();
}

export function hasPendingSaves(): boolean {
  return debounceTimer !== null || unsaved.size > 0;
}

/** The project was deleted: drop anything still waiting to be written. */
export function discardPendingSave(projectId: string): void {
  unsaved.delete(projectId);
  if (failures.delete(projectId)) publishStatus();
}

/** Test hook: forget all state. */
export function resetPersistenceForTests(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  if (retryTimer) clearTimeout(retryTimer);
  debounceTimer = null;
  retryTimer = null;
  retryAttempt = 0;
  unsaved.clear();
  inFlight.clear();
  failures.clear();
  publishStatus();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // Coming back to the app is a good moment to retry a failed save.
  window.addEventListener('focus', () => {
    if (failures.size > 0) void drainAll();
  });
  // Quitting from the Dock or logging out ends the process without asking
  // (macOS gives the app no chance to wait), so don't let a debounced save
  // sit idle once the user's attention leaves the window.
  const flushIfPending = () => {
    if (debounceTimer) void flushPersistProject();
  };
  window.addEventListener('blur', flushIfPending);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushIfPending();
    });
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // A webview reload (dev) can't wait for the write, but can start it.
  window.addEventListener('beforeunload', () => {
    if (hasPendingSaves()) void flushAllPendingSaves();
  });
}
