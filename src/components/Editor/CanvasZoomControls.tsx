import { REGISTRY_BY_ID } from '../../utils/keyboardShortcuts/registry';
import { formatKeystroke } from '../../utils/keyboardShortcuts/keystroke';

const hint = (id: string): string => formatKeystroke(REGISTRY_BY_ID[id]?.defaultBinding ?? '');
const ZOOM_OUT_TITLE = `Zoom out (${hint('canvas.zoomOut')})`;
const ZOOM_IN_TITLE = `Zoom in (${hint('canvas.zoomIn')})`;
const RESET_ZOOM_TITLE = `Reset zoom (${hint('canvas.resetZoom')})`;

interface CanvasZoomControlsProps {
  zoomLevel: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
}

export function CanvasZoomControls({
  zoomLevel,
  onZoomIn,
  onZoomOut,
  onResetZoom,
}: CanvasZoomControlsProps) {
  return (
    // z-50 for the same reason as the crop toolbar: during crop the Konva
    // Stage is lifted to zIndex 40 (so the rotation dial clears the slide
    // tabs) and its overflow padding overhangs this corner, which left these
    // buttons unclickable while cropping.
    <div className="absolute top-2 right-2 flex items-center gap-1 px-2 py-1 bg-hud-bg/90 backdrop-blur-sm rounded-lg shadow-lg z-50">
      <button
        onClick={onZoomOut}
        className="px-2 py-1 text-xs text-hud-text hover:bg-hud-hover rounded transition-colors"
        title={ZOOM_OUT_TITLE}
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
        </svg>
      </button>
      <span className="text-xs text-hud-text min-w-[3rem] text-center">
        {Math.round(zoomLevel * 100)}%
      </span>
      <button
        onClick={onZoomIn}
        className="px-2 py-1 text-xs text-hud-text hover:bg-hud-hover rounded transition-colors"
        title={ZOOM_IN_TITLE}
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
        </svg>
      </button>
      <div className="w-px h-4 bg-hud-border mx-1" />
      <button
        onClick={onResetZoom}
        className="px-2 py-1 text-xs text-hud-text hover:bg-hud-hover rounded transition-colors"
        title={RESET_ZOOM_TITLE}
      >
        Reset
      </button>
    </div>
  );
}

