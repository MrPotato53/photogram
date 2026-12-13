import { useLayoutEffect } from 'react';
import type Konva from 'konva';

/** Transform attributes a follower mirrors from its source. */
const FOLLOWED_EVENTS = [
  'xChange',
  'yChange',
  'rotationChange',
  'scaleXChange',
  'scaleYChange',
]
  .map((e) => `${e}.follow`)
  .join(' ');

/**
 * Keep decorative Konva nodes glued to an interactive one.
 *
 * The selection border (and, for content-rotated photos, the clipped image
 * group) are SIBLINGS of the node the user actually drags, not children —
 * deliberately, because nesting them would invalidate the image's cache
 * every time the selection changed, forcing a full re-rasterize of the
 * source photo.
 *
 * Siblings have to be positioned by hand, and doing that at specific moments
 * is what kept stranding the border: every code path that moves an element
 * WITHOUT a React re-render needed its own sync, and each new one was found
 * the same way — by the border being left behind. Delete, swap, snap-back and
 * undo-cancel each cost a separate fix, because React skips the render
 * whenever the committed x/y is unchanged, and because Konva's `stopDrag()`
 * restores position after `dragend` has already fired.
 *
 * This binds to the attribute-change events Konva emits whenever those values
 * are set, from ANY cause — user drag, snapping, an imperative restore, an
 * aborted gesture, a code path nobody has written yet. There is no moment to
 * remember, so there is nothing left to forget.
 */
export function useNodeFollowers(
  sourceRef: React.RefObject<Konva.Node | null>,
  followerRefs: React.RefObject<Konva.Node | null>[],
  deps: React.DependencyList
): void {
  useLayoutEffect(() => {
    const source = sourceRef.current;
    if (!source) return;

    const sync = () => {
      for (const ref of followerRefs) {
        const follower = ref.current;
        if (!follower) continue;
        follower.x(source.x());
        follower.y(source.y());
        follower.rotation(source.rotation());
        follower.scaleX(source.scaleX());
        follower.scaleY(source.scaleY());
      }
    };

    // Seed immediately: on mount, and after any re-render that remounted the
    // source (crop enter/exit, content rotation toggling the tree shape).
    sync();
    source.on(FOLLOWED_EVENTS, sync);

    // Namespaced so this only detaches its own handlers.
    return () => {
      source.off('.follow');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
