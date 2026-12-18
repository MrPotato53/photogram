import { create, type StoreApi, type UseBoundStore } from 'zustand';

/**
 * Command-pattern undo stack, shared by every area of the app that has its
 * own undo history (template library, project list, shortcut bindings, …).
 *
 * The editor's project history is the one exception: it is snapshot-based
 * (historyStore) because canvas edits come from dozens of code paths. Areas
 * whose changes go through a handful of store actions record commands here
 * instead: each command knows how to undo and redo itself, which is what
 * async, disk-backed changes (a Tauri call per step) need.
 *
 * Steps run one at a time, in order, so mashing ⌘Z over slow disk writes
 * can't interleave two restores.
 */
export interface UndoCommand {
  label: string;
  undo: () => void | Promise<void>;
  redo: () => void | Promise<void>;
}

export interface UndoStackState {
  past: UndoCommand[];
  future: UndoCommand[];
}

export interface SnapshotChange<T> {
  label: string;
  before: T;
  after: T;
  /** Make `value` the live state (store + disk). Used for both directions. */
  apply: (value: T) => void | Promise<void>;
}

export interface UndoStack {
  /** Reactive state, for enabling buttons: `stack.useState((s) => s.past.length > 0)`. */
  useState: UseBoundStore<StoreApi<UndoStackState>>;
  /** Record a change that has ALREADY been applied. */
  push: (command: UndoCommand) => void;
  /** Record a before→after change whose inverse is just applying `before`. */
  pushSnapshot: <T>(change: SnapshotChange<T>) => void;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  clear: () => void;
}

const DEFAULT_MAX_ENTRIES = 50;

export function createUndoStack(options: { maxEntries?: number } = {}): UndoStack {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const useState = create<UndoStackState>(() => ({ past: [], future: [] }));

  // Serialises steps; `isApplying` drops pushes made by a command's own
  // undo/redo (store actions it calls must not record themselves again).
  let queue: Promise<unknown> = Promise.resolve();
  let isApplying = false;

  const push = (command: UndoCommand) => {
    if (isApplying) return;
    useState.setState((s) => ({
      past: [...s.past, command].slice(-maxEntries),
      future: [],
    }));
  };

  const pushSnapshot = <T,>({ label, before, after, apply }: SnapshotChange<T>) => {
    push({ label, undo: () => apply(before), redo: () => apply(after) });
  };

  const step = (direction: 'undo' | 'redo'): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const { past, future } = useState.getState();
      const source = direction === 'undo' ? past : future;
      const command = source[source.length - 1];
      if (!command) return false;

      isApplying = true;
      try {
        await command[direction]();
      } catch (error) {
        // The change didn't happen, so the command stays where it was.
        console.error(`Failed to ${direction} "${command.label}":`, error);
        return false;
      } finally {
        isApplying = false;
      }

      useState.setState((s) =>
        direction === 'undo'
          ? { past: s.past.slice(0, -1), future: [...s.future, command] }
          : { past: [...s.past, command], future: s.future.slice(0, -1) }
      );
      return true;
    };
    const result = queue.then(run, run);
    queue = result;
    return result;
  };

  return {
    useState,
    push,
    pushSnapshot,
    undo: () => step('undo'),
    redo: () => step('redo'),
    clear: () => useState.setState({ past: [], future: [] }),
  };
}
