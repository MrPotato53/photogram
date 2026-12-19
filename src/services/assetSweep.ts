import { invoke } from '@tauri-apps/api/core';

/**
 * One startup pass that deletes embedded photo copies nothing refers to
 * any more (see src-tauri/src/commands/asset_sweep.rs).
 *
 * It must finish before any project is opened: an open project's undo
 * history can need a file its saved JSON no longer mentions (an element
 * deleted a moment ago). Opening a project and embedding an asset both
 * await `ensureAssetSweep()`, so nothing can race it; the sweep itself only
 * reads a few small JSON files, so the wait is short.
 */

interface SweepReport {
  files: number;
  bytes: number;
  orphanDirs: number;
  keptFiles: number;
  failed: number;
}

let sweep: Promise<void> | null = null;

export function ensureAssetSweep(): Promise<void> {
  if (!sweep) {
    sweep = invoke<SweepReport>('sweep_orphaned_assets')
      .then((report) => {
        if (report.files > 0 || report.failed > 0) {
          const mb = (report.bytes / (1024 * 1024)).toFixed(1);
          console.info(
            `Removed ${report.files} unused photo copies (${mb} MB); ${report.failed} could not be removed.`
          );
        }
      })
      .catch((error: unknown) => {
        // Nothing was deleted (the sweep aborts as a whole); try next launch.
        console.warn('Skipped unused-asset cleanup:', error);
      });
  }
  return sweep;
}
