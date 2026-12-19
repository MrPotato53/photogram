import { useEffect, type RefObject } from 'react';
import type Konva from 'konva';
import { useMediaStore } from '../../stores/mediaStore';

interface MediaDragAffordanceOptions {
  backdropRef: RefObject<HTMLDivElement>;
  stageRef: RefObject<Konva.Stage>;
  isFileDragOver: boolean;
}

export function useMediaDragAffordance({ backdropRef, stageRef, isFileDragOver }: MediaDragAffordanceOptions): void {
  // Imperative subscription to mediaStore.draggingMediaId — avoids
  // re-rendering this component (a full pass is ~1.5s on large projects)
  // on drag start. Toggles the drop-zone ring and Stage pointerEvents.
  useEffect(() => {
    const apply = (draggingId: string | null) => {
      const show = draggingId !== null;
      const el = backdropRef.current;
      if (el) {
        if (show) {
          el.classList.add('ring-2', 'ring-theme-accent/50');
        } else if (!isFileDragOver) {
          el.classList.remove('ring-2', 'ring-theme-accent/50');
        }
      }
      const stage = stageRef.current;
      if (stage) {
        const container = stage.container();
        if (container) container.style.pointerEvents = show ? 'none' : '';
      }
    };
    apply(useMediaStore.getState().draggingMediaId);
    return useMediaStore.subscribe((s) => apply(s.draggingMediaId));
  }, [isFileDragOver]);
}
