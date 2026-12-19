import { listen } from '@tauri-apps/api/event';
import { ask } from '@tauri-apps/plugin-dialog';
import { useCropStore } from '../stores/cropStore';
import { describeSaveError, useSaveStatusStore } from '../stores/saveStatusStore';
import { flushAllPendingSaves } from './projectPersistence';
import { cancelQuit, finishQuit } from './tauri';

/**
 * Quitting writes pending saves first (backend: commands/quit.rs).
 *
 * Normally invisible: the save takes milliseconds and the app exits. Only
 * when saves fail or hang does the user get a choice, and staying open
 * keeps their edits in memory, where the saver keeps retrying.
 */

const QUIT_SAVE_TIMEOUT_MS = 8_000;

function timeout(ms: number): Promise<false> {
  return new Promise((resolve) => setTimeout(() => resolve(false), ms));
}

let isHandling = false;

async function handleQuitRequest(): Promise<void> {
  if (isHandling) return;
  isHandling = true;
  try {
    // An unapplied crop is abandoned, as when leaving a project.
    useCropStore.getState().cancelCropMode();
    const saved = await Promise.race([flushAllPendingSaves(), timeout(QUIT_SAVE_TIMEOUT_MS)]);
    if (saved) {
      await finishQuit();
      return;
    }
    // Stop the backend's fallback timer while the user decides.
    await cancelQuit();
    const failure = useSaveStatusStore.getState().failure;
    const reason = failure ? describeSaveError(failure.message) : 'Saving is taking too long.';
    const quitAnyway = await ask(`Your latest changes couldn't be saved.\n\n${reason}`, {
      title: 'Quit without saving?',
      kind: 'warning',
      okLabel: 'Quit Anyway',
      cancelLabel: 'Keep Open',
    });
    if (quitAnyway) await finishQuit();
  } catch (error) {
    // Never trap the user: if the guard itself breaks, let the app go.
    console.error('Quit guard failed:', error);
    await finishQuit();
  } finally {
    isHandling = false;
  }
}

/** Start listening for quit requests. Returns the unlisten function. */
export function installQuitGuard(): () => void {
  const unlisten = listen('app:quit-requested', () => {
    void handleQuitRequest();
  });
  return () => {
    void unlisten.then((fn) => fn());
  };
}
