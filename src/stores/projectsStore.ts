import { create } from 'zustand';
import { pruneProjectViewsOnce } from '../services/viewStorage';
import type { AspectRatio, Project, ProjectSummary, Template } from '../types';
import {
  getAllProjects,
  createProject as apiCreateProject,
  deleteProject as apiDeleteProject,
  renameProject as apiRenameProject,
  restoreProjectApi,
  importMediaFiles,
  updateProject as apiUpdateProject,
} from '../services/tauri';
import { usePreferencesStore } from './preferencesStore';
import { buildFirstSlide } from '../utils/projectDefaults';
import { getSlideWidth } from '../utils/designConstants';
import { discardParkedSession, updateParkedProjects } from '../services/projectSessions';
import { discardPendingSave } from '../services/projectPersistence';
import { createUndoStack } from '../utils/undo/undoStack';

/**
 * Undo history for the home screen's project list (rename, delete).
 * A deleted project waits in the backend's trash until the next launch,
 * which is exactly as long as this in-memory stack can reach it.
 */
export const projectsUndoStack = createUndoStack();

/**
 * Give a freshly created project its starting slide (template frames) and
 * the default background. Saved before media import, which edits the file.
 */
async function applyNewProjectDefaults(project: Project, template: Template | null): Promise<Project> {
  const base = project.slides[0];
  if (!base) return project;
  const background = usePreferencesStore.getState().preferences.newProjectBackground;
  const first = buildFirstSlide(base, template, background, getSlideWidth(project.aspectRatio));
  if (first.elements.length === 0 && first.slide.backgroundColor === base.backgroundColor) return project;
  try {
    return await apiUpdateProject({
      ...project,
      slides: [first.slide, ...project.slides.slice(1)],
      elements: [...project.elements, ...first.elements],
    });
  } catch (error) {
    // The project exists already; open it blank rather than fail creation.
    console.error('Failed to apply new-project defaults:', error);
    return project;
  }
}

interface ProjectsState {
  projects: ProjectSummary[];
  isLoading: boolean;
  error: string | null;

  loadProjects: () => Promise<void>;
  createProject: (
    name: string,
    aspectRatio: AspectRatio,
    mediaPaths?: string[],
    /** Template the first slide starts from; null = blank. */
    startingTemplate?: Template | null
  ) => Promise<string | null>;
  deleteProject: (id: string) => Promise<void>;
  renameProject: (id: string, newName: string) => Promise<void>;
  /** A background thumbnail save finished — show it without a reload. */
  setProjectThumbnail: (id: string, path: string, version: number) => void;
}

export const useProjectsStore = create<ProjectsState>((set, get) => ({
  projects: [],
  isLoading: true,
  error: null,

  loadProjects: async () => {
    set({ isLoading: true, error: null });
    try {
      const projects = await getAllProjects();
      set({ projects, isLoading: false });
      pruneProjectViewsOnce(projects.map((p) => p.id));
    } catch (error) {
      console.error('Failed to load projects:', error);
      set({ error: String(error), isLoading: false });
    }
  },

  createProject: async (name, aspectRatio, mediaPaths, startingTemplate = null) => {
    try {
      const created = await apiCreateProject(name, aspectRatio);
      const project = await applyNewProjectDefaults(created, startingTemplate);

      // Import media if provided
      if (mediaPaths && mediaPaths.length > 0) {
        await importMediaFiles(project.id, mediaPaths);
      }

      // Reload projects list
      await get().loadProjects();

      return project.id;
    } catch (error) {
      console.error('Failed to create project:', error);
      set({ error: String(error) });
      return null;
    }
  },

  deleteProject: async (id) => {
    try {
      await apiDeleteProject(id);
      // Don't let a copy held in memory outlive the project.
      discardParkedSession(id);
      // A save still pending for it has nowhere to go (it would only fail).
      discardPendingSave(id);
      set((state) => ({
        projects: state.projects.filter((p) => p.id !== id),
      }));
      projectsUndoStack.push({
        label: 'Delete project',
        undo: async () => {
          await restoreProjectApi(id);
          await get().loadProjects();
        },
        redo: () => get().deleteProject(id),
      });
    } catch (error) {
      console.error('Failed to delete project:', error);
      set({ error: String(error) });
    }
  },

  setProjectThumbnail: (id, path, version) => {
    set((state) => ({
      projects: state.projects.map((p) =>
        p.id === id ? { ...p, thumbnail: path, thumbnailVersion: version } : p
      ),
    }));
  },

  renameProject: async (id, newName) => {
    const previousName = get().projects.find((p) => p.id === id)?.name;
    try {
      await apiRenameProject(id, newName);
      // A parked copy still has the old name; reopening it would restore —
      // and the next save would write back — the name just replaced.
      updateParkedProjects((p) => (p.id === id ? { ...p, name: newName } : p));
      set((state) => ({
        projects: state.projects.map((p) =>
          p.id === id ? { ...p, name: newName } : p
        ),
      }));
      if (previousName !== undefined && previousName !== newName) {
        projectsUndoStack.push({
          label: 'Rename project',
          undo: () => get().renameProject(id, previousName),
          redo: () => get().renameProject(id, newName),
        });
      }
    } catch (error) {
      console.error('Failed to rename project:', error);
      set({ error: String(error) });
    }
  },
}));
