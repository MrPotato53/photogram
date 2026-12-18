import { create } from 'zustand';
import { MEDIA_POOL_ZOOM_LIMITS } from '../constants/zoomLimits';
import { PANEL_LAYOUT_KEY, readStoredJson, writeStoredJson } from '../services/viewStorage';
import { sanitizePanelLayout, type PanelPosition, type SavedPanelLayout } from '../utils/viewMemory';

export type PanelId = 'mediaPool' | 'layers' | 'templates' | 'slides' | 'editBar';

interface PanelState {
  isOpen: boolean;
  // Floating (popped-out) size. Docked size is tracked separately in
  // `dockedWidth` so resizing one form never disturbs the other — popping in
  // returns to the pre-pop-out docked width regardless of floating resizes.
  width: number;
  height: number;
  // Docked width (docked panels are always full sidebar height).
  dockedWidth: number;
  // Where the floating form was last left; null = its default spot.
  position: PanelPosition | null;
}

interface PanelStoreState {
  panels: Record<PanelId, PanelState>;
  mediaPoolDocked: boolean;
  layersDocked: boolean;
  // Media pool thumbnail zoom. Lives here (not as MediaPoolPanel local state)
  // so it survives the unmount/remount when the panel pops out or docks.
  mediaPoolZoom: number;
  // Media pool tiles show each photo's own aspect ratio instead of a square
  // crop. Lives here for the same reason as the zoom.
  mediaPoolNativeAspect: boolean;
  // Template picker modal. Lives here (not in a component) so the Cmd+Shift+T
  // shortcut wired in EditorLayout can open it without lifting state up.
  templatePickerOpen: boolean;

  togglePanel: (panelId: PanelId) => void;
  setPanelSize: (panelId: PanelId, size: { width?: number; height?: number }) => void;
  setPanelPosition: (panelId: PanelId, position: PanelPosition) => void;
  setDockedWidth: (panelId: PanelId, width: number) => void;
  resetDockedSize: (panelId: PanelId) => void;
  closePanel: (panelId: PanelId) => void;
  setMediaPoolDocked: (docked: boolean) => void;
  setLayersDocked: (docked: boolean) => void;
  setMediaPoolZoom: (zoom: number) => void;
  toggleMediaPoolNativeAspect: () => void;
  setTemplatePickerOpen: (open: boolean) => void;
}

const defaultPanelState: Record<PanelId, PanelState> = {
  mediaPool: { isOpen: true, width: 280, height: 200, dockedWidth: 280, position: null },
  layers: { isOpen: false, width: 250, height: 300, dockedWidth: 250, position: null },
  templates: { isOpen: false, width: 280, height: 400, dockedWidth: 280, position: null },
  slides: { isOpen: false, width: 0, height: 120, dockedWidth: 0, position: null },
  editBar: { isOpen: true, width: 0, height: 44, dockedWidth: 0, position: null },
};

const DEFAULT_LAYOUT: SavedPanelLayout = {
  panels: defaultPanelState,
  mediaPoolDocked: true,
  layersDocked: true,
  mediaPoolZoom: 1,
  mediaPoolNativeAspect: false,
};

// The panel layout is app-wide and remembered across runs: it describes how
// the user likes to work, so every project (new ones too) opens with it.
// Per-project "where I was" (zoom, scroll, slide) lives in viewStorage.
const savedLayout = sanitizePanelLayout(readStoredJson(PANEL_LAYOUT_KEY), DEFAULT_LAYOUT, {
  mediaPoolZoom: MEDIA_POOL_ZOOM_LIMITS,
});

function layoutOf(state: PanelStoreState): SavedPanelLayout {
  return {
    panels: state.panels,
    mediaPoolDocked: state.mediaPoolDocked,
    layersDocked: state.layersDocked,
    mediaPoolZoom: state.mediaPoolZoom,
    mediaPoolNativeAspect: state.mediaPoolNativeAspect,
  };
}

export const usePanelStore = create<PanelStoreState>((set) => ({
  ...savedLayout,
  templatePickerOpen: false,

  togglePanel: (panelId: PanelId) => {
    set((state) => ({
      panels: {
        ...state.panels,
        [panelId]: {
          ...state.panels[panelId],
          isOpen: !state.panels[panelId].isOpen,
        },
      },
    }));
  },

  setPanelSize: (panelId: PanelId, size: { width?: number; height?: number }) => {
    set((state) => ({
      panels: {
        ...state.panels,
        [panelId]: {
          ...state.panels[panelId],
          ...(size.width !== undefined && { width: size.width }),
          ...(size.height !== undefined && { height: size.height }),
        },
      },
    }));
  },

  setPanelPosition: (panelId: PanelId, position: PanelPosition) => {
    set((state) => {
      const current = state.panels[panelId].position;
      if (current && current.x === position.x && current.y === position.y) return state;
      return {
        panels: { ...state.panels, [panelId]: { ...state.panels[panelId], position } },
      };
    });
  },

  setDockedWidth: (panelId: PanelId, width: number) => {
    set((state) => ({
      panels: {
        ...state.panels,
        [panelId]: { ...state.panels[panelId], dockedWidth: width },
      },
    }));
  },

  resetDockedSize: (panelId: PanelId) => {
    set((state) => ({
      panels: {
        ...state.panels,
        [panelId]: {
          ...state.panels[panelId],
          dockedWidth: defaultPanelState[panelId].dockedWidth,
        },
      },
    }));
  },

  closePanel: (panelId: PanelId) => {
    set((state) => ({
      panels: {
        ...state.panels,
        [panelId]: {
          ...state.panels[panelId],
          isOpen: false,
        },
      },
    }));
  },

  setMediaPoolDocked: (docked: boolean) => {
    set({ mediaPoolDocked: docked });
  },

  setLayersDocked: (docked: boolean) => {
    set({ layersDocked: docked });
  },

  setMediaPoolZoom: (zoom: number) => {
    set({ mediaPoolZoom: zoom });
  },

  toggleMediaPoolNativeAspect: () => {
    set((state) => ({ mediaPoolNativeAspect: !state.mediaPoolNativeAspect }));
  },

  setTemplatePickerOpen: (open: boolean) => {
    set({ templatePickerOpen: open });
  },
}));

// Save the layout a moment after it settles (a resize or zoom burst is one
// write). Only the remembered fields count: opening the template picker
// doesn't trigger a save.
const LAYOUT_SAVE_DELAY_MS = 300;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function saveLayoutNow(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = null;
  writeStoredJson(PANEL_LAYOUT_KEY, layoutOf(usePanelStore.getState()));
}

usePanelStore.subscribe((state, prev) => {
  const next = layoutOf(state);
  const before = layoutOf(prev);
  const changed = (Object.keys(next) as (keyof SavedPanelLayout)[]).some((k) => next[k] !== before[k]);
  if (!changed) return;
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveLayoutNow, LAYOUT_SAVE_DELAY_MS);
});

// Quitting inside the delay must not lose the last change.
window.addEventListener('pagehide', () => {
  if (saveTimer !== null) saveLayoutNow();
});
