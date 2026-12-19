/**
 * Arrow-key nudge coalescing.
 *
 * Holding an arrow key auto-repeats keydown ~30 times a second, and a quick
 * run of taps is the same intent ("move it a bit"). Each of those used to be
 * a full history write, so one held nudge could flood the undo stack. A
 * session applies every step locally (no history, no disk write) and commits
 * ONE update with the final position once the keys are released and the
 * user has been idle for a moment — or immediately when anything else
 * happens (see `flush`).
 *
 * Pure and framework-free so the timing rules can be tested in isolation;
 * the canvas keyboard hook owns the event wiring.
 */

export interface NudgePosition {
  x: number;
  y: number;
}

export interface NudgeSessionDeps {
  /**
   * Show a step without recording it (no history, no persist). Returns the
   * position actually applied when it differs from the request (e.g. the
   * canvas clamped it), so the burst records where the element really is.
   */
  applyLocal: (elementId: string, position: NudgePosition) => NudgePosition | void;
  /** Record the whole burst as one change. Not called for a net-zero burst. */
  commit: (elementId: string, position: NudgePosition) => void;
  /** Start a timer; returns its cancel function. */
  schedule: (fn: () => void, ms: number) => () => void;
}

/** Quiet time after the last arrow key is released before the burst commits. */
export const NUDGE_IDLE_MS = 500;
/**
 * Safety net while a key still counts as held: if its keyup never arrives
 * (focus moved to another app without a blur), commit anyway. Auto-repeat
 * keeps pushing this back, so a genuinely held key never hits it.
 */
export const NUDGE_HELD_TIMEOUT_MS = 3000;

export interface NudgeSession {
  /** Apply one step. A step on a different element commits the previous burst first. */
  nudge: (elementId: string, key: string, origin: NudgePosition, next: NudgePosition) => void;
  /** An arrow key was released. */
  release: (key: string) => void;
  /** Commit the pending burst now (no-op when idle). */
  flush: () => void;
  /** Element of the burst in progress, or null. */
  activeElementId: () => string | null;
}

interface Burst {
  elementId: string;
  origin: NudgePosition;
  position: NudgePosition;
}

export function createNudgeSession(deps: NudgeSessionDeps): NudgeSession {
  let burst: Burst | null = null;
  const heldKeys = new Set<string>();
  let cancelTimer: (() => void) | null = null;

  const stopTimer = () => {
    cancelTimer?.();
    cancelTimer = null;
  };

  const flush = () => {
    stopTimer();
    heldKeys.clear();
    if (!burst) return;
    const { elementId, origin, position } = burst;
    burst = null;
    if (position.x === origin.x && position.y === origin.y) return;
    deps.commit(elementId, position);
  };

  const restartTimer = () => {
    stopTimer();
    const ms = heldKeys.size > 0 ? NUDGE_HELD_TIMEOUT_MS : NUDGE_IDLE_MS;
    cancelTimer = deps.schedule(flush, ms);
  };

  return {
    nudge: (elementId, key, origin, next) => {
      if (burst && burst.elementId !== elementId) flush();
      const applied = deps.applyLocal(elementId, next) ?? next;
      burst = burst
        ? { ...burst, position: applied }
        : { elementId, origin, position: applied };
      heldKeys.add(key);
      restartTimer();
    },
    release: (key) => {
      if (!heldKeys.delete(key)) return;
      if (burst && heldKeys.size === 0) restartTimer();
    },
    flush,
    activeElementId: () => burst?.elementId ?? null,
  };
}
