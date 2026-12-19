/**
 * Run async tasks one at a time per key, in the order they were issued.
 *
 * The backend's project commands run off the main thread, so two calls for
 * the same project can finish in either order. A debounced save issued
 * after an undo's save must still be the one that ends up on disk — so
 * every call that writes a project file waits for the previous call for
 * that project to settle (success or failure) before it starts.
 *
 * Never call a queued function from inside another task on the same key:
 * the inner call would wait for the outer one, which waits for it.
 */

const tails = new Map<string, Promise<unknown>>();

export function runSerially<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve();
  // Start after the previous task settles, whatever its outcome.
  const result = previous.then(task, task);
  // The tail never rejects, so one failure doesn't poison the queue.
  const tail = result.then(
    () => undefined,
    () => undefined
  );
  tails.set(key, tail);
  // Drop the entry once idle so finished projects don't accumulate.
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return result;
}

/** Queue key for everything that reads-modifies-writes one project file. */
export function projectQueueKey(projectId: string): string {
  return `project:${projectId}`;
}
