import { useCallback } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useMediaStore } from '../../stores/mediaStore';
import { updateDragPreviewPosition } from '../../components/Editor/DragPreview';
import { preloadImage } from '../../utils/imageCache';
import type { MediaItem } from '../../types';

/**
 * Tile mousedown handler: a click selects, a drag past the threshold starts
 * dragging the media out toward the canvas.
 */
export function useMediaDragOut(selectedMediaIds: string[], mediaPool: MediaItem[]) {
  const selectMedia = useMediaStore((s) => s.selectMedia);
  const setDraggingMedia = useMediaStore((s) => s.setDraggingMedia);
  const setDragPosition = useMediaStore((s) => s.setDragPosition);

  // Use mouse events for dragging (more reliable than HTML5 drag-drop across z-index boundaries)
  return useCallback(
    (e: React.MouseEvent, mediaId: string) => {
      // Only handle left click
      if (e.button !== 0) return;

      // Don't start drag immediately - wait for mouse move to distinguish from click
      const startX = e.clientX;
      const startY = e.clientY;
      let isDragging = false;

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;

        // Start dragging after 5px of movement
        if (!isDragging && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
          isDragging = true;
          // If the dragged item isn't selected, select only it
          if (!selectedMediaIds.includes(mediaId)) {
            selectMedia(mediaId);
          }
          setDraggingMedia(mediaId);
          // Kick off async preload of full-size image so it's ready on drop
          const media = mediaPool.find((m) => m.id === mediaId);
          if (media) {
            preloadImage(convertFileSrc(media.filePath));
            if (media.thumbnailPath) {
              preloadImage(convertFileSrc(media.thumbnailPath));
            }
          }
        }

        // Update drag preview position directly on the DOM (bypasses React re-renders)
        if (isDragging) {
          updateDragPreviewPosition(moveEvent.clientX, moveEvent.clientY);
        }
      };

      const handleMouseUp = (upEvent: MouseEvent) => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);

        if (isDragging) {
          // Set final position for drop handling
          setDragPosition({ x: upEvent.clientX, y: upEvent.clientY });
          // The drop will be handled by EditorLayout listening to dragPosition changes
        } else {
          // It was a click, not a drag
          selectMedia(mediaId, {
            shift: e.shiftKey,
            ctrl: e.metaKey || e.ctrlKey,
          });
        }
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    },
    [selectedMediaIds, selectMedia, setDraggingMedia, setDragPosition, mediaPool]
  );
}
