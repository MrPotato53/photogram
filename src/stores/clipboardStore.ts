import { create } from 'zustand';
import type { Element, MediaItem } from '../types';

interface ClipboardState {
  clipboardData: Element[] | null;
  /** Media items the copied elements use, so a paste into another project can add them to its pool. */
  clipboardMedia: MediaItem[];

  copyElements: (elements: Element[], media: MediaItem[]) => void;
  paste: () => Element[] | null;
  hasClipboardData: () => boolean;
  clear: () => void;
}

export const useClipboardStore = create<ClipboardState>((set, get) => ({
  clipboardData: null,
  clipboardMedia: [],

  copyElements: (elements, media) => {
    set({ clipboardData: elements, clipboardMedia: media });
  },

  paste: () => {
    return get().clipboardData;
  },

  hasClipboardData: () => {
    return get().clipboardData !== null && get().clipboardData!.length > 0;
  },

  clear: () => {
    set({ clipboardData: null, clipboardMedia: [] });
  },
}));
