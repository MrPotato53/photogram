import clsx from 'clsx';
import { MEDIA_POOL_ZOOM_LIMITS } from '../../../../constants/zoomLimits';

// Zoom settings
const MIN_ZOOM = MEDIA_POOL_ZOOM_LIMITS.min;
const MAX_ZOOM = MEDIA_POOL_ZOOM_LIMITS.max;
const ZOOM_STEP = 0.25;

interface MediaPoolToolbarProps {
  zoomLevel: number;
  setZoomLevel: (zoom: number) => void;
  showNativeAspectRatio: boolean;
  toggleNativeAspectRatio: () => void;
}

// Zoom and display controls above the media grid.
export function MediaPoolToolbar({
  zoomLevel,
  setZoomLevel,
  showNativeAspectRatio,
  toggleNativeAspectRatio,
}: MediaPoolToolbarProps) {
  return (
    <div className="flex items-center justify-between mb-2 pb-2 border-b border-theme-border">
      {/* Zoom controls */}
      <div className="flex items-center gap-1">
        <button
          onClick={() => setZoomLevel(Math.max(MIN_ZOOM, zoomLevel - ZOOM_STEP))}
          disabled={zoomLevel <= MIN_ZOOM}
          className="p-1 rounded hover:bg-theme-bg-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          title="Zoom out"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M20 12H4" />
          </svg>
        </button>
        <span className="text-xs text-theme-text-muted w-10 text-center">
          {Math.round(zoomLevel * 100)}%
        </span>
        <button
          onClick={() => setZoomLevel(Math.min(MAX_ZOOM, zoomLevel + ZOOM_STEP))}
          disabled={zoomLevel >= MAX_ZOOM}
          className="p-1 rounded hover:bg-theme-bg-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          title="Zoom in"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 4v16m8-8H4" />
          </svg>
        </button>
        {zoomLevel !== 1 && (
          <button
            onClick={() => setZoomLevel(1)}
            className="ml-1 px-1.5 py-0.5 text-[11px] rounded bg-theme-bg-tertiary hover:bg-theme-border transition-colors"
            title="Reset zoom to 100%"
          >
            Reset
          </button>
        )}
      </div>

      {/* Aspect ratio toggle */}
      <button
        onClick={toggleNativeAspectRatio}
        className={clsx(
          'p-1 rounded transition-colors',
          showNativeAspectRatio
            ? 'bg-theme-accent/20 text-theme-accent-text'
            : 'hover:bg-theme-bg-tertiary text-theme-text-muted'
        )}
        title={showNativeAspectRatio ? 'Show cropped thumbnails' : 'Show native aspect ratios'}
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M4 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM14 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-4zM14 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z"
          />
        </svg>
      </button>
    </div>
  );
}
