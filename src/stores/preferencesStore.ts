import { create } from 'zustand';
import type { AspectRatio, Preferences, Template } from '../types';
import { getPreferences, savePreferences } from '../services/tauri';
import { useShortcutsStore } from './shortcutsStore';
import { DEFAULT_CANVAS_RESOLUTION } from '../constants/canvasResolutions';
import {
  MAX_RECENT_COLORS,
  MAX_SAVED_COLORS,
  normalizeHex,
  sanitizeColorList,
  withRecentColor,
} from '../utils/color';
import { DEFAULT_SLIDE_BACKGROUND } from '../utils/slideBackground';
import {
  pruneDefaultTemplates as pruneDefaultTemplateIds,
  withDefaultTemplate,
} from '../utils/projectDefaults';

/** Apply and save; a failed save keeps the in-memory value (as elsewhere here). */
async function persist(newPrefs: Preferences): Promise<void> {
  usePreferencesStore.setState({ preferences: newPrefs });
  try {
    await savePreferences(newPrefs);
  } catch (error) {
    console.error('Failed to save preferences:', error);
  }
}

export const DEFAULT_PROJECT_UNLOAD_DELAY_SECONDS = 30;
/** Upper bound for the setting — a day. Beyond that it's "never", in effect. */
export const MAX_PROJECT_UNLOAD_DELAY_SECONDS = 86_400;

interface PreferencesState {
  preferences: Preferences;
  isLoading: boolean;
  loadPreferences: () => Promise<void>;
  setTheme: (theme: Preferences['theme']) => Promise<void>;
  setSortBy: (sortBy: Preferences['sortBy']) => Promise<void>;
  setDefaultExportResolution: (key: string) => Promise<void>;
  /** Set the on-canvas working resolution (CANVAS_RESOLUTIONS key) + persist. */
  setCanvasResolution: (key: string) => Promise<void>;
  /** Remember a snap guide's visibility globally (persisted) + persist. */
  setSnapGuideVisibility: (
    key: keyof Preferences['snapGuideVisibility'],
    value: boolean
  ) => Promise<void>;
  /** Replace the keyboard shortcut overrides + persist. */
  setKeyboardShortcuts: (overrides: Record<string, string>) => Promise<void>;
  /** Replace the user's custom aspect-ratio presets + persist. */
  setCustomAspectRatios: (ratios: Preferences['customAspectRatios']) => Promise<void>;
  /** Seconds to keep a project in memory after leaving it + persist. */
  setProjectUnloadDelaySeconds: (seconds: number) => Promise<void>;
  /** Record a colour the user applied (front of the recent list) + persist. */
  addRecentColor: (color: string) => Promise<void>;
  /** Add `color` to the saved swatches, or remove it if already saved + persist. */
  toggleSavedColor: (color: string) => Promise<void>;
  /** Background of new projects' first slide (white clears it) + persist. */
  setNewProjectBackground: (color: string) => Promise<void>;
  /** Starting template for new projects of `aspectRatio`; null = blank + persist. */
  setDefaultTemplate: (aspectRatio: AspectRatio, templateId: string | null) => Promise<void>;
  /** Drop starting-template defaults whose template is gone (app start only) + persist. */
  pruneDefaultTemplates: (templates: Template[]) => Promise<void>;
}

/** Keep only string → string entries (the file on disk is untrusted). */
function sanitizeTemplateDefaults(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''
    )
  );
}

/** The effective unload delay, with the default applied and range enforced. */
export function getProjectUnloadDelayMs(): number {
  const raw = usePreferencesStore.getState().preferences.projectUnloadDelaySeconds;
  const seconds = typeof raw === 'number' && Number.isFinite(raw) ? raw : DEFAULT_PROJECT_UNLOAD_DELAY_SECONDS;
  return Math.min(Math.max(0, seconds), MAX_PROJECT_UNLOAD_DELAY_SECONDS) * 1000;
}

const defaultPreferences: Preferences = {
  theme: 'dark',
  sortBy: 'accessedAt',
  defaultExportResolution: 'instagram2x',
  keyboardShortcuts: {},
  customAspectRatios: [],
  canvasResolution: DEFAULT_CANVAS_RESOLUTION,
  snapGuideVisibility: { canvas: false, margin: false, grid: false },
  projectUnloadDelaySeconds: DEFAULT_PROJECT_UNLOAD_DELAY_SECONDS,
  recentColors: [],
  savedColors: [],
  defaultTemplateByRatio: {},
};

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  preferences: defaultPreferences,
  isLoading: true,

  loadPreferences: async () => {
    try {
      const prefs = await getPreferences();
      // Fill defaults for any field missing from older on-disk configs.
      const merged: Preferences = {
        ...defaultPreferences,
        ...prefs,
        theme: sanitizeTheme(prefs.theme),
        defaultExportResolution: prefs.defaultExportResolution || defaultPreferences.defaultExportResolution,
        keyboardShortcuts: prefs.keyboardShortcuts || {},
        customAspectRatios: prefs.customAspectRatios || [],
        canvasResolution: prefs.canvasResolution || defaultPreferences.canvasResolution,
        snapGuideVisibility: {
          ...defaultPreferences.snapGuideVisibility,
          ...(prefs.snapGuideVisibility || {}),
        },
        projectUnloadDelaySeconds:
          prefs.projectUnloadDelaySeconds ?? defaultPreferences.projectUnloadDelaySeconds,
        recentColors: sanitizeColorList(prefs.recentColors, MAX_RECENT_COLORS),
        savedColors: sanitizeColorList(prefs.savedColors, MAX_SAVED_COLORS),
        newProjectBackground: normalizeHex(prefs.newProjectBackground ?? '') ?? undefined,
        defaultTemplateByRatio: sanitizeTemplateDefaults(prefs.defaultTemplateByRatio),
      };
      set({ preferences: merged, isLoading: false });
      applyTheme(merged.theme);
      // Push the persisted overrides into the live shortcut matcher.
      useShortcutsStore.getState().setOverrides(merged.keyboardShortcuts);
    } catch (error) {
      console.error('Failed to load preferences:', error);
      set({ isLoading: false });
      applyTheme(defaultPreferences.theme);
    }
  },

  setTheme: async (theme) => {
    const newPrefs = { ...get().preferences, theme };
    // persist() sets state synchronously, so the theme class still flips
    // after the store update, as before.
    const saved = persist(newPrefs);
    applyTheme(theme);
    await saved;
  },

  setSortBy: async (sortBy) => {
    const newPrefs = { ...get().preferences, sortBy };
    await persist(newPrefs);
  },

  setDefaultExportResolution: async (key) => {
    const newPrefs = { ...get().preferences, defaultExportResolution: key };
    await persist(newPrefs);
  },

  setCanvasResolution: async (key) => {
    const newPrefs = { ...get().preferences, canvasResolution: key };
    await persist(newPrefs);
  },

  setSnapGuideVisibility: async (key, value) => {
    const prefs = get().preferences;
    const newPrefs = {
      ...prefs,
      snapGuideVisibility: { ...prefs.snapGuideVisibility, [key]: value },
    };
    await persist(newPrefs);
  },

  setKeyboardShortcuts: async (overrides) => {
    const newPrefs = { ...get().preferences, keyboardShortcuts: overrides };
    const saved = persist(newPrefs);
    useShortcutsStore.getState().setOverrides(overrides);
    await saved;
  },

  setProjectUnloadDelaySeconds: async (seconds) => {
    if (!Number.isFinite(seconds)) return;
    const clamped = Math.min(Math.max(0, Math.round(seconds)), MAX_PROJECT_UNLOAD_DELAY_SECONDS);
    const newPrefs = { ...get().preferences, projectUnloadDelaySeconds: clamped };
    await persist(newPrefs);
  },

  addRecentColor: async (color) => {
    const prefs = get().preferences;
    const recentColors = withRecentColor(prefs.recentColors, color);
    if (recentColors.join() === prefs.recentColors.join()) return;
    const newPrefs = { ...prefs, recentColors };
    await persist(newPrefs);
  },

  toggleSavedColor: async (color) => {
    const norm = normalizeHex(color);
    if (!norm) return;
    const prefs = get().preferences;
    const savedColors = prefs.savedColors.includes(norm)
      ? prefs.savedColors.filter((c) => c !== norm)
      : [...prefs.savedColors, norm].slice(-MAX_SAVED_COLORS);
    const newPrefs = { ...prefs, savedColors };
    await persist(newPrefs);
  },

  setCustomAspectRatios: async (ratios) => {
    const newPrefs = { ...get().preferences, customAspectRatios: ratios };
    await persist(newPrefs);
  },

  setNewProjectBackground: async (color) => {
    const norm = normalizeHex(color);
    if (!norm) return;
    const { newProjectBackground: _old, ...rest } = get().preferences;
    const newPrefs: Preferences =
      norm === DEFAULT_SLIDE_BACKGROUND ? rest : { ...rest, newProjectBackground: norm };
    if (newPrefs.newProjectBackground === get().preferences.newProjectBackground) return;
    await persist(newPrefs);
  },

  setDefaultTemplate: async (aspectRatio, templateId) => {
    const prefs = get().preferences;
    const next = withDefaultTemplate(prefs.defaultTemplateByRatio, aspectRatio, templateId);
    if (next === prefs.defaultTemplateByRatio) return;
    await persist({ ...prefs, defaultTemplateByRatio: next });
  },

  pruneDefaultTemplates: async (templates) => {
    const prefs = get().preferences;
    const next = pruneDefaultTemplateIds(prefs.defaultTemplateByRatio, templates);
    if (next === prefs.defaultTemplateByRatio) return;
    await persist({ ...prefs, defaultTemplateByRatio: next });
  },
}));

const THEME_PREFERENCES: readonly Preferences['theme'][] = ['light', 'dark', 'system'];

/** Saved values from older or hand-edited configs fall back to the default. */
function sanitizeTheme(value: unknown): Preferences['theme'] {
  return THEME_PREFERENCES.includes(value as Preferences['theme'])
    ? (value as Preferences['theme'])
    : defaultPreferences.theme;
}

const systemDarkQuery: MediaQueryList | null =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

function resolveTheme(theme: Preferences['theme']): 'light' | 'dark' {
  if (theme !== 'system') return theme;
  return systemDarkQuery?.matches === false ? 'light' : 'dark';
}

/** Re-resolve when the OS appearance changes while "System" is selected. */
function handleSystemThemeChange() {
  const { theme } = usePreferencesStore.getState().preferences;
  if (theme === 'system') applyTheme(theme);
}

let isListeningToSystemTheme = false;

/**
 * Set the resolved theme on <html> as data-theme; themes.css keys every
 * colour token off it. "system" follows prefers-color-scheme live.
 */
function applyTheme(theme: Preferences['theme']) {
  document.documentElement.dataset.theme = resolveTheme(theme);
  if (systemDarkQuery && !isListeningToSystemTheme) {
    systemDarkQuery.addEventListener('change', handleSystemThemeChange);
    isListeningToSystemTheme = true;
  }
}
