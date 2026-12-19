import { Rect } from 'react-konva';
import type { Bounds } from '../../utils/coordinates';

interface CanvasDropPreviewsProps {
  fillPreview: Bounds | null;
  replacePreview: Bounds | null;
  swapPreview: Bounds | null;
  /** Strokes are divided by scale * zoomLevel to stay a constant screen width. */
  scale: number;
  zoomLevel: number;
}

/** Highlights for the F (fill), R (replace) and S (swap) drop targets. */
export function CanvasDropPreviews({ fillPreview, replacePreview, swapPreview, scale, zoomLevel }: CanvasDropPreviewsProps) {
  return (
    <>
      {/* Fill preview overlay (F-key fill mode during media drag) */}
      {fillPreview && (
        <Rect
          x={fillPreview.x}
          y={fillPreview.y}
          width={fillPreview.width}
          height={fillPreview.height}
          fill="rgba(59, 130, 246, 0.15)"
          stroke="#3b82f6"
          strokeWidth={2 / (scale * zoomLevel)}
          dash={[6 / (scale * zoomLevel), 4 / (scale * zoomLevel)]}
          listening={false}
        />
      )}

      {/* Replace preview overlay (R-key replace mode during drag) */}
      {replacePreview && (
        <Rect
          x={replacePreview.x}
          y={replacePreview.y}
          width={replacePreview.width}
          height={replacePreview.height}
          fill="rgba(168, 85, 247, 0.2)"
          stroke="#a855f7"
          strokeWidth={2 / (scale * zoomLevel)}
          dash={[6 / (scale * zoomLevel), 4 / (scale * zoomLevel)]}
          listening={false}
        />
      )}

      {/* Swap preview overlay (S-key swap during element drag) */}
      {swapPreview && (
        <Rect
          x={swapPreview.x}
          y={swapPreview.y}
          width={swapPreview.width}
          height={swapPreview.height}
          fill="rgba(16, 185, 129, 0.2)"
          stroke="#10b981"
          strokeWidth={2 / (scale * zoomLevel)}
          dash={[6 / (scale * zoomLevel), 4 / (scale * zoomLevel)]}
          listening={false}
        />
      )}
    </>
  );
}
