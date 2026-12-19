import { useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { useMediaStore } from '../../stores/mediaStore';
import { isPointerOverMediaPool } from '../../utils/dropZones';

/**
 * Media pool import: OS file drag-drop onto the pool (with the hover flag for
 * the drop highlight) and the "Import Media" file dialog.
 */
export function useMediaImport() {
  const importMedia = useMediaStore((s) => s.importMedia);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  // Listen for Tauri drag-drop events from file explorer.
  // Tauri broadcasts these to the whole webview, so this handler must check
  // that the pointer is actually over the pool — otherwise it also claims
  // drops meant for the canvas, and the two importers race.
  useEffect(() => {
    const webview = getCurrentWebviewWindow();

    const unlistenPromise = webview.onDragDropEvent(async (event) => {
      const dragEvent = event.payload;

      if (dragEvent.type === 'leave') {
        setIsDraggingOver(false);
        return;
      }

      const position = dragEvent.position;
      const overPool = !!position && isPointerOverMediaPool(position.x, position.y);

      if (dragEvent.type === 'over' || dragEvent.type === 'enter') {
        setIsDraggingOver(overPool);
        return;
      }

      if (dragEvent.type === 'drop') {
        setIsDraggingOver(false);
        if (!overPool) return;
        const paths = dragEvent.paths;
        if (paths && paths.length > 0) {
          await importMedia(paths);
        }
      }
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [importMedia]);

  const handleImport = async () => {
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        filters: [
          {
            name: 'Images',
            extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'],
          },
        ],
      });

      if (selected) {
        const paths = Array.isArray(selected) ? selected : [selected];
        await importMedia(paths);
      }
    } catch (error) {
      console.error('Failed to open file dialog:', error);
    }
  };

  return { isDraggingOver, handleImport };
}
