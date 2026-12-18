import { create } from 'zustand';

/** What the open colour popover is editing. */
export type ColorTarget =
  | { kind: 'slideBackground'; slideIndex: number }
  | { kind: 'border'; elementId: string };

interface ColorPopoverState {
  target: ColorTarget | null;
  /** Viewport point the popover opens at (it shifts to stay on screen). */
  anchor: { x: number; y: number };
  open: (target: ColorTarget, anchor: { x: number; y: number }) => void;
  close: () => void;
}

/**
 * One colour popover for the whole editor. The canvas menu, slide strip menu
 * and edit bar only say WHAT to edit and WHERE to open; ColorPopoverHost
 * renders it, so every entry point gets the same picker.
 */
export const useColorPopoverStore = create<ColorPopoverState>((set) => ({
  target: null,
  anchor: { x: 0, y: 0 },
  open: (target, anchor) => set({ target, anchor }),
  close: () => set({ target: null }),
}));

/** Attribute for buttons that open the popover; clicks on them don't count as "outside". */
export const COLOR_POPOVER_TRIGGER_ATTR = 'data-color-popover-trigger';
