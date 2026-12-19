import { useState } from 'react';
import { useGestureStore } from '../stores/gestureStore';

/**
 * The standard way to make a continuous action (drag, resize, scroll burst)
 * undo-safe. See stores/gestureStore for why: ⌘Z mid-action must abandon the
 * action, never reach past it into history.
 *
 *   const gesture = useGestureSession();
 *   onStart: gesture.begin('my-drag', () => { stop the input; restore start state });
 *   onEnd:   if (!gesture.end()) return;   // cancelled: skip the commit
 *            commit();
 *
 * `cancel` usually stops the input source (node.stopDrag(),
 * transformer.stopTransform(), removing window listeners). Those often fire
 * the normal end handler synchronously — `end()` then returns false, so the
 * handler skips its commit without needing its own flag.
 */
export interface GestureSession {
  /** Register the action. `cancel` must restore the state it started from. */
  begin: (id: string, cancel: () => void) => void;
  /**
   * The action finished. True: commit it. False: it was cancelled (or never
   * began) — commit nothing.
   */
  end: () => boolean;
  /** An action is in progress and not cancelled. */
  isActive: () => boolean;
}

export function createGestureSession(): GestureSession {
  let activeId: string | null = null;
  let wasCancelled = false;

  return {
    begin(id, cancel) {
      activeId = id;
      wasCancelled = false;
      useGestureStore.getState().beginGesture({
        id,
        cancel: () => {
          activeId = null;
          wasCancelled = true;
          cancel();
        },
      });
    },
    end() {
      if (wasCancelled) {
        wasCancelled = false;
        return false;
      }
      if (activeId === null) return false;
      useGestureStore.getState().endGesture(activeId);
      activeId = null;
      return true;
    },
    isActive: () => activeId !== null,
  };
}

/** One session per component instance. */
export function useGestureSession(): GestureSession {
  const [session] = useState(createGestureSession);
  return session;
}
