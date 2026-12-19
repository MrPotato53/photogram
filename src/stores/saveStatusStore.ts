import { create } from 'zustand';

/**
 * Whether project saves are reaching disk. Written only by
 * services/projectPersistence; read by the toolbar indicator and the quit
 * guard. Healthy saves are silent — only a failure has state.
 */
export interface SaveFailure {
  projectId: string;
  message: string;
  /** When the current run of failures began (ms since epoch). */
  since: number;
}

interface SaveStatusState {
  failure: SaveFailure | null;
  setFailure: (failure: Omit<SaveFailure, 'since'> | null) => void;
}

export const useSaveStatusStore = create<SaveStatusState>((set, get) => ({
  failure: null,
  setFailure: (failure) => {
    if (!failure) {
      if (get().failure) set({ failure: null });
      return;
    }
    const current = get().failure;
    if (current && current.projectId === failure.projectId && current.message === failure.message) return;
    set({ failure: { ...failure, since: current?.since ?? Date.now() } });
  },
}));

/** A save error in words a user can act on; falls back to the raw text. */
export function describeSaveError(message: string): string {
  if (/no space left|disk full|os error 28/i.test(message)) return 'Your disk is full.';
  if (/permission denied|operation not permitted|os error (1|13)\b/i.test(message)) {
    return "Photogram doesn't have permission to write its files.";
  }
  if (/read-only file system|os error 30/i.test(message)) return 'The disk is read-only.';
  return message;
}
