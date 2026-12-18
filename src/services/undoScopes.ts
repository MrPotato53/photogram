/**
 * Which undo history ⌘Z reaches.
 *
 * Each contained area of the app (the editor, the template library, the
 * project list, the shortcuts editor, …) registers an undo scope while it is
 * active. Scopes form a stack: the most recently activated one is on top
 * and receives undo/redo, so a modal opened over the editor owns ⌘Z until
 * it closes, then the editor gets it back. Nothing beneath the top scope is
 * reached, even when the top one has nothing left to undo: undoing an
 * invisible canvas edit from inside a modal would be worse than doing nothing.
 *
 * Register through the hooks in hooks/undo rather than calling this directly.
 */
export interface UndoScope {
  undo: () => void;
  redo: () => void;
}

interface ScopeEntry {
  token: symbol;
  scope: UndoScope;
}

let scopes: ScopeEntry[] = [];

/** Put `scope` on top. Returns the function that removes it again. */
export function registerUndoScope(scope: UndoScope): () => void {
  const token = Symbol('undo-scope');
  scopes = [...scopes, { token, scope }];
  return () => {
    scopes = scopes.filter((entry) => entry.token !== token);
  };
}

export function getActiveUndoScope(): UndoScope | null {
  return scopes[scopes.length - 1]?.scope ?? null;
}
