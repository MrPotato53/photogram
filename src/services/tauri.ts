import { invoke } from '@tauri-apps/api/core';
import type { AspectRatio, MediaItem, Preferences, Project, ProjectSummary, Template } from '../types';

export async function getAllProjects(): Promise<ProjectSummary[]> {
  return invoke('get_all_projects');
}

export async function getProject(id: string): Promise<Project> {
  return invoke('get_project', { id });
}

export async function createProject(
  name: string,
  aspectRatio: AspectRatio
): Promise<Project> {
  return invoke('create_project', { name, aspectRatio });
}

export async function updateProject(project: Project): Promise<Project> {
  return invoke('update_project', { project });
}

export async function deleteProject(id: string): Promise<void> {
  return invoke('delete_project', { id });
}

/** Undo a delete: bring a trashed project back. Only works until the app restarts. */
export async function restoreProjectApi(id: string): Promise<void> {
  return invoke('restore_project', { id });
}

export async function renameProject(id: string, newName: string): Promise<Project> {
  return invoke('rename_project', { id, newName });
}

export async function saveProjectThumbnail(
  projectId: string,
  imageData: string
): Promise<string> {
  return invoke('save_project_thumbnail', { projectId, imageData });
}

export async function importMediaFiles(
  projectId: string,
  filePaths: string[]
): Promise<MediaItem[]> {
  return invoke('import_media_files', { projectId, filePaths });
}

export async function deleteMedia(
  projectId: string,
  mediaId: string
): Promise<Project> {
  return invoke('delete_media', { projectId, mediaId });
}

export async function getPreferences(): Promise<Preferences> {
  return invoke('get_preferences');
}

export async function savePreferences(preferences: Preferences): Promise<void> {
  return invoke('save_preferences', { preferences });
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
  return invoke('relink_media', { projectId, mediaId, newFilePath });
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
  return invoke('bulk_relink_media', { projectId, mediaIds, scanPaths, maxDepth });
}

export async function embedElementAsset(
  projectId: string,
  elementId: string,
  sourceFilePath: string
): Promise<string> {
  return invoke('embed_element_asset', { projectId, elementId, sourceFilePath });
}

export async function deleteElementAsset(
  projectId: string,
  assetPath: string
): Promise<void> {
  return invoke('delete_element_asset', { projectId, assetPath });
}

// ============ Template Functions (App-level, shared across projects) ============

export async function getTemplates(): Promise<Template[]> {
  return invoke('get_templates');
}

export async function saveTemplate(template: Template): Promise<Template[]> {
  return invoke('save_template', { template });
}

export async function deleteTemplateApi(templateId: string): Promise<Template[]> {
  return invoke('delete_template', { templateId });
}

/** Overwrite the whole template library (undo/redo restores exact lists). */
export async function replaceTemplatesApi(templates: Template[]): Promise<Template[]> {
  return invoke('replace_templates', { templates });
}

export async function reorderTemplates(templateIds: string[]): Promise<Template[]> {
  return invoke('reorder_templates', { templateIds });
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

export async function exportSlides(
  options: ExportOptions,
  slideImageData: string[]
): Promise<string[]> {
  return invoke('export_slides', {
    projectName: options.projectName,
    slideIndices: options.slideIndices,
    outputFolder: options.outputFolder,
    format: options.format,
    slideImageData,
  });
}

/**
 * Opens the system colour sampler (macOS) so the user can pick a colour
 * anywhere on screen. Resolves to `#rrggbb`, or null if they cancel.
 */
export async function sampleScreenColor(): Promise<string | null> {
  return invoke('sample_screen_color');
}
