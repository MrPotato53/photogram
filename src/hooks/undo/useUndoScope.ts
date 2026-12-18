import { useEffect, useRef, useState, type RefObject } from 'react';
import { registerUndoScope, type UndoScope } from '../../services/undoScopes';
import type { UndoStack } from '../../utils/undo/undoStack';

/**
 * Give this component's area the keyboard undo/redo while `enabled`.
 * Enabling it (mounting, or flipping `enabled` on) puts it on top of the
 * scope stack; see services/undoScopes. Handlers may change every render.
 */
export function useUndoScope(scope: UndoScope, enabled = true): void {
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  useEffect(() => {
    if (!enabled) return;
    return registerUndoScope({
      undo: () => scopeRef.current.undo(),
      redo: () => scopeRef.current.redo(),
    });
  }, [enabled]);
}

/** useUndoScope for an area whose history is a createUndoStack() stack. */
export function useUndoStackScope(stack: UndoStack, enabled = true): void {
  useUndoScope(
    {
      undo: () => void stack.undo(),
      redo: () => void stack.redo(),
    },
    enabled
  );
}

/**
 * For an area embedded in a larger one (a panel inside the editor): it owns
 * undo only after the user last clicked inside it, the way focus works.
 * Clicking anywhere outside hands undo back to the surrounding area.
 */
export function useClickFocusedUndoStackScope(
  containerRef: RefObject<HTMLElement | null>,
  stack: UndoStack
): void {
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      const container = containerRef.current;
      setIsFocused(!!container && container.contains(e.target as Node));
    };
    // Capture phase: a child that stops propagation still moves focus.
    window.addEventListener('pointerdown', handlePointerDown, true);
    return () => window.removeEventListener('pointerdown', handlePointerDown, true);
  }, [containerRef]);

  useUndoStackScope(stack, isFocused);
}
