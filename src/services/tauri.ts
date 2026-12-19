import { invoke } from '@tauri-apps/api/core';
import type { AspectRatio, MediaItem, Preferences, Project, ProjectSummary, Template } from '../types';
import { projectQueueKey, runSerially } from '../utils/serialQueue';
import { ensureAssetSweep } from './assetSweep';

/*
 * Ordering. The backend runs these commands off the main thread, so calls
 * can finish out of order. Every command that writes a given file is queued
 * per file (utils/serialQueue): it starts only after the previous call for
 * that file settles, so the last call issued is the last write to land —
 * the guarantee the old main-thread (strictly sequential) commands gave.
 */
const TEMPLATES_QUEUE = 'templates';
const PREFERENCES_QUEUE = 'preferences';

function forProject<T>(projectId: string, task: () => Promise<T>): Promise<T> {
  return runSerially(projectQueueKey(projectId), task);
}

export async function getAllProjects(): Promise<ProjectSummary[]> {
  return invoke('get_all_projects');
}

export async function getProject(id: string): Promise<Project> {
  // Queued: opening a project writes its file too (accessed_at, repairs).
  // Waits for the startup asset sweep, which must see no open project.
  // Queued at call time (not after the sweep) to keep issue order.
  return forProject(id, async () => {
    await ensureAssetSweep();
    return invoke('get_project', { id });
  });
}

export async function createProject(
  name: string,
  aspectRatio: AspectRatio
): Promise<Project> {
  return invoke('create_project', { name, aspectRatio });
}

export async function updateProject(project: Project): Promise<Project> {
  return forProject(project.id, () => invoke('update_project', { project }));
}

export async function deleteProject(id: string): Promise<void> {
  return forProject(id, () => invoke('delete_project', { id }));
}

/** Undo a delete: bring a trashed project back. Only works until the app restarts. */
export async function restoreProjectApi(id: string): Promise<void> {
  return forProject(id, () => invoke('restore_project', { id }));
}

export async function renameProject(id: string, newName: string): Promise<Project> {
  return forProject(id, () => invoke('rename_project', { id, newName }));
}

export async function saveProjectThumbnail(
  projectId: string,
  imageData: string
): Promise<string> {
  // Its own queue: the thumbnail is a separate file, and a slow encode
  // shouldn't hold up project saves. Queued so an older render can't land last.
  return runSerially(`project-thumbnail:${projectId}`, () =>
    invoke('save_project_thumbnail', { projectId, imageData })
  );
}

export async function importMediaFiles(
  projectId: string,
  filePaths: string[]
): Promise<MediaItem[]> {
  return forProject(projectId, () => invoke('import_media_files', { projectId, filePaths }));
}

export async function getPreferences(): Promise<Preferences> {
  return runSerially(PREFERENCES_QUEUE, () => invoke('get_preferences'));
}

export async function savePreferences(preferences: Preferences): Promise<void> {
  return runSerially(PREFERENCES_QUEUE, () => invoke('save_preferences', { preferences }));
}

export async function showInFolder(path: string): Promise<void> {
  return invoke('show_in_folder', { path });
}

export async function checkMediaExists(filePath: string): Promise<boolean> {
  return invoke('check_media_exists', { filePath });
}

export async function relinkMedia(
  projectId: string,
  mediaId: string,
  newFilePath: string
): Promise<Project> {
  return forProject(projectId, () => invoke('relink_media', { projectId, mediaId, newFilePath }));
}

export type RelinkResult =
  | { status: 'exact'; mediaId: string; newPath: string }
  | { status: 'renamed'; mediaId: string; newPath: string; oldName: string; newName: string }
  | { status: 'resaved'; mediaId: string; newPath: string; sizeDelta: number }
  | { status: 'ambiguous'; mediaId: string; candidatePaths: string[] }
  | { status: 'notFound'; mediaId: string };

export interface BulkRelinkResponse {
  project: Project;
  results: RelinkResult[];
  scannedCount: number;
}

export async function bulkRelinkMedia(
  projectId: string,
  mediaIds: string[],
  scanPaths: string[],
  maxDepth = 3
): Promise<BulkRelinkResponse> {
  return forProject(projectId, () =>
    invoke('bulk_relink_media', { projectId, mediaIds, scanPaths, maxDepth })
  );
}

export async function embedElementAsset(
  projectId: string,
  elementId: string,
  sourceFilePath: string
): Promise<string> {
  await ensureAssetSweep();
  return invoke('embed_element_asset', { projectId, elementId, sourceFilePath });
}

export async function deleteElementAsset(
  projectId: string,
  assetPath: string
): Promise<void> {
  // Queued behind the project's saves, so the backend's "is it still
  // referenced on disk?" check sees the last save the frontend issued.
  return forProject(projectId, () => invoke('delete_element_asset', { projectId, assetPath }));
}

// ============ Template Functions (App-level, shared across projects) ============

export async function getTemplates(): Promise<Template[]> {
  return runSerially(TEMPLATES_QUEUE, () => invoke('get_templates'));
}

export async function saveTemplate(template: Template): Promise<Template[]> {
  return runSerially(TEMPLATES_QUEUE, () => invoke('save_template', { template }));
}

export async function deleteTemplateApi(templateId: string): Promise<Template[]> {
  return runSerially(TEMPLATES_QUEUE, () => invoke('delete_template', { templateId }));
}

/** Overwrite the whole template library (undo/redo restores exact lists). */
export async function replaceTemplatesApi(templates: Template[]): Promise<Template[]> {
  return runSerially(TEMPLATES_QUEUE, () => invoke('replace_templates', { templates }));
}

export async function reorderTemplates(templateIds: string[]): Promise<Template[]> {
  return runSerially(TEMPLATES_QUEUE, () => invoke('reorder_templates', { templateIds }));
}

// ============ Export Functions ============

export interface ExportOptions {
  projectName: string;
  slideIndices: number[];
  outputFolder: string;
  format: 'png' | 'jpeg';
  quality: number; // 0-1
  pixelRatio: number; // 1, 2, 3, or 4
}

/** Start a streamed export (see commands/export.rs). Returns its id. */
export async function beginExport(outputFolder: string): Promise<string> {
  return invoke('begin_export', { outputFolder });
}

/** Stage one encoded slide, sent as raw bytes. */
export async function writeExportSlide(
  exportId: string,
  position: number,
  format: ExportOptions['format'],
  bytes: Uint8Array
): Promise<void> {
  return invoke('write_export_slide', bytes, {
    headers: {
      'x-export-id': exportId,
      'x-slide-position': String(position),
      'x-format': format,
    },
  });
}

/** Move every staged slide into the output folder. Returns the file paths. */
export async function commitExport(exportId: string, options: ExportOptions): Promise<string[]> {
  return invoke('commit_export', {
    exportId,
    projectName: options.projectName,
    slideIndices: options.slideIndices,
    outputFolder: options.outputFolder,
    format: options.format,
  });
}

/** Cancel or failure: delete whatever was staged. */
export async function abortExport(exportId: string): Promise<void> {
  return invoke('abort_export', { exportId });
}

/**
 * Opens the system colour sampler (macOS) so the user can pick a colour
 * anywhere on screen. Resolves to `#rrggbb`, or null if they cancel.
 */
export async function sampleScreenColor(): Promise<string | null> {
  return invoke('sample_screen_color');
}

/** Pending saves are written (or abandoned by the user): let the app exit. */
export async function finishQuit(): Promise<void> {
  return invoke('finish_quit');
}

/** The user chose to stay after a save failed during quit. */
export async function cancelQuit(): Promise<void> {
  return invoke('cancel_quit');
}
