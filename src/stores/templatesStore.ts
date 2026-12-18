import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import type { AspectRatio, Element, Template } from '../types';
import {
  getTemplates,
  saveTemplate as saveTemplateApi,
  deleteTemplateApi,
  reorderTemplates as reorderTemplatesApi,
  replaceTemplatesApi,
} from '../services/tauri';
import { getElementsOnSlide, toSlideRelativeX } from '../utils/slideUtils';
import { createUndoStack } from '../utils/undo/undoStack';

/**
 * Undo history for the template library. Templates are app-wide, not part
 * of any project, so their changes can't live in the project history.
 * Active while the template manager is open or the templates panel has focus.
 */
export const templatesUndoStack = createUndoStack();

async function applyTemplateLibrary(templates: Template[]): Promise<void> {
  const saved = await replaceTemplatesApi(templates);
  useTemplatesStore.setState({ templates: saved });
}

function recordLibraryChange(label: string, before: Template[], after: Template[]): void {
  templatesUndoStack.pushSnapshot({ label, before, after, apply: applyTemplateLibrary });
}

interface TemplatesState {
  templates: Template[];
  isLoading: boolean;
  error: string | null;

  // Load templates from disk
  loadTemplates: () => Promise<void>;

  // Save a slide layout as a template
  saveSlideAsTemplate: (
    slideIndex: number,
    name: string,
    aspectRatio: AspectRatio,
    elements: Element[],
    designWidth: number,
    /** The slide's background, kept with the template. */
    backgroundColor?: string
  ) => Promise<void>;

  // Delete a template
  deleteTemplate: (templateId: string) => Promise<void>;

  // Reorder templates
  reorderTemplates: (templateIds: string[]) => Promise<void>;

  // Rename a template
  renameTemplate: (templateId: string, newName: string) => Promise<void>;

  // Get templates matching a specific aspect ratio
  getTemplatesForAspectRatio: (aspectRatio: AspectRatio) => Template[];
}

export const useTemplatesStore = create<TemplatesState>((set, get) => ({
  templates: [],
  isLoading: false,
  error: null,

  loadTemplates: async () => {
    set({ isLoading: true, error: null });
    try {
      const templates = await getTemplates();
      set({ templates, isLoading: false });
    } catch (error) {
      console.error('Failed to load templates:', error);
      set({ error: String(error), isLoading: false });
    }
  },

  saveSlideAsTemplate: async (
    slideIndex: number,
    name: string,
    aspectRatio: AspectRatio,
    elements: Element[],
    designWidth: number,
    backgroundColor?: string
  ) => {
    // Get elements on this slide
    const slideElements = getElementsOnSlide(elements, slideIndex, designWidth);

    // Convert elements to template elements (positions relative to slide, all become placeholders)
    const templateElements = slideElements.map((el) => ({
      id: uuidv4(),
      type: 'placeholder' as const,
      x: toSlideRelativeX(el.x, slideIndex, designWidth), // Convert to slide-relative coordinates
      y: el.y,
      width: el.width,
      height: el.height,
      rotation: el.rotation,
      scale: el.scale,
      locked: false,
      zIndex: el.zIndex,
      ...(el.border ? { border: { ...el.border } } : {}),
    }));

    const newTemplate: Template = {
      id: uuidv4(),
      name,
      aspectRatio: { ...aspectRatio },
      elements: templateElements,
      ...(backgroundColor ? { backgroundColor } : {}),
      createdAt: new Date().toISOString(),
    };

    const before = get().templates;
    try {
      const updatedTemplates = await saveTemplateApi(newTemplate);
      set({ templates: updatedTemplates });
      recordLibraryChange('Save template', before, updatedTemplates);
    } catch (error) {
      console.error('Failed to save template:', error);
    }
  },

  deleteTemplate: async (templateId: string) => {
    const before = get().templates;
    try {
      const updatedTemplates = await deleteTemplateApi(templateId);
      set({ templates: updatedTemplates });
      recordLibraryChange('Delete template', before, updatedTemplates);
    } catch (error) {
      console.error('Failed to delete template:', error);
    }
  },

  reorderTemplates: async (templateIds: string[]) => {
    const before = get().templates;
    try {
      const updatedTemplates = await reorderTemplatesApi(templateIds);
      set({ templates: updatedTemplates });
      recordLibraryChange('Reorder templates', before, updatedTemplates);
    } catch (error) {
      console.error('Failed to reorder templates:', error);
    }
  },

  renameTemplate: async (templateId: string, newName: string) => {
    const { templates } = get();
    const template = templates.find((t) => t.id === templateId);
    if (!template) return;

    const updatedTemplate = { ...template, name: newName };
    try {
      const updatedTemplates = await saveTemplateApi(updatedTemplate);
      set({ templates: updatedTemplates });
      recordLibraryChange('Rename template', templates, updatedTemplates);
    } catch (error) {
      console.error('Failed to rename template:', error);
    }
  },

  getTemplatesForAspectRatio: (aspectRatio: AspectRatio) => {
    const { templates } = get();
    return templates.filter(
      (t) =>
        t.aspectRatio.width === aspectRatio.width &&
        t.aspectRatio.height === aspectRatio.height
    );
  },
}));
