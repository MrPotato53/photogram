/**
 * The zIndex a newly added element should take so it sits above every existing
 * element: one past the current maximum, or 0 when there are none.
 */
export function nextZIndex(elements: ReadonlyArray<{ zIndex: number }>): number {
  let max = -1;
  for (const el of elements) {
    if (el.zIndex > max) max = el.zIndex;
  }
  return max + 1;
}
