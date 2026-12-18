import { useEffect } from 'react';
import { useShortcutsStore } from '../../stores/shortcutsStore';
import { getActiveUndoScope } from '../../services/undoScopes';

function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/**
 * The one keyboard handler for undo/redo, mounted once at the app root.
 * It sends ⌘Z / ⇧⌘Z / ⌘Y to whichever undo scope is on top.
 *
 * Text fields keep their own native undo: ⌘Z while typing a name edits the
 * text, it doesn't revert the last canvas change behind it.
 */
export function useUndoShortcuts(): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isTextEntry(e.target)) return;

      const actionId = useShortcutsStore.getState().matchEvent(e);
      if (actionId !== 'canvas.undo' && actionId !== 'canvas.redo') return;

      const scope = getActiveUndoScope();
      if (!scope) return;

      e.preventDefault();
      if (actionId === 'canvas.undo') {
        scope.undo();
      } else {
        scope.redo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
