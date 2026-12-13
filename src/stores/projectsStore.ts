import { create } from 'zustand';
import type { AspectRatio, ProjectSummary } from '../types';
import {
  getAllProjects,
  createProject as apiCreateProject,
  deleteProject as apiDeleteProject,
  renameProject as apiRenameProject,
  importMediaFiles,
} from '../services/tauri';
import { discardParkedSession, updateParkedProjects } from '../services/projectSessions';

interface ProjectsState {
  projects: ProjectSummary[];
  isLoading: boolean;
  error: string | null;

  loadProjects: () => Promise<void>;
  createProject: (
    name: string,
    aspectRatio: AspectRatio,
    mediaPaths?: string[]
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
    } catch (error) {
      console.error('Failed to load projects:', error);
      set({ error: String(error), isLoading: false });
    }
  },

  createProject: async (name, aspectRatio, mediaPaths) => {
    try {
      const project = await apiCreateProject(name, aspectRatio);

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
      set((state) => ({
        projects: state.projects.filter((p) => p.id !== id),
      }));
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
    } catch (error) {
      console.error('Failed to rename project:', error);
      set({ error: String(error) });
    }
  },
}));
