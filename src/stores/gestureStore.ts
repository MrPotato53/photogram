import { create } from 'zustand';

/**
 * Tracks the one gesture currently in flight — an element drag, a rotation
 * drag, and so on — so undo can abort it instead of reaching past it.
 *
 * Without this, pressing undo mid-drag popped the PREVIOUS entry off the
 * history stack while the current, uncommitted gesture carried on on top of
 * the restored state. The user saw an unrelated edit disappear, and then the
 * in-flight gesture committed over it. Undo now means "abandon what I'm
 * doing" while something is in progress, which is both what it looks like it
 * should do and the only reading that can't corrupt the stack.
 *
 * Gestures are exclusive by construction: the input that starts one captures
 * the pointer, so a second cannot begin until the first ends.
 */
export interface ActiveGesture {
  /** Stable label for the gesture kind — for debugging, not behaviour. */
  id: string;
  /**
   * Abort the gesture and restore the state it started from. Must be safe to
   * call at any point after `beginGesture`, and must leave the gesture ended
   * (listeners removed) so the user has to release and click again to resume.
   */
  cancel: () => void;
}

interface GestureState {
  activeGesture: ActiveGesture | null;
  beginGesture: (gesture: ActiveGesture) => void;
  /**
   * Clear the active gesture. Takes the id so a late `endGesture` from an
   * already-cancelled gesture can't clear a newer one.
   */
  endGesture: (id: string) => void;
  /** Abort whatever is in flight. Returns true if there was something. */
  cancelActiveGesture: () => boolean;
}

export const useGestureStore = create<GestureState>((set, get) => ({
  activeGesture: null,

  beginGesture: (gesture: ActiveGesture) => {
    set({ activeGesture: gesture });
  },

  endGesture: (id: string) => {
    if (get().activeGesture?.id !== id) return;
    set({ activeGesture: null });
  },

  cancelActiveGesture: () => {
    const gesture = get().activeGesture;
    if (!gesture) return false;
    // Clear FIRST: cancel() restores state, which can synchronously re-enter
    // through drag/change handlers, and a still-registered gesture would be
    // cancelled twice.
    set({ activeGesture: null });
    gesture.cancel();
    return true;
  },
}));
