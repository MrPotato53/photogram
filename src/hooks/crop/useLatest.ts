import { useRef, type MutableRefObject } from 'react';

/**
 * A ref that always holds the value from the most recent render.
 *
 * The assignment happens DURING render (not in an effect), exactly like the
 * hand-written `const xRef = useRef(x); xRef.current = x;` mirrors it
 * replaces — so effects and layout effects of the same commit, and any event
 * handler fired after it, read the fresh value.
 */
export function useLatest<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
