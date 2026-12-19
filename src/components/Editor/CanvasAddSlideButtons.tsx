import { CANVAS_SIDE_MARGIN, MAX_SLIDES } from '../../constants/canvasLayout';

// Add-slide buttons (w-8) sit this far right of the last slide. Extra room
// reserved right of the slides' side margin so the buttons get that same
// margin to the window edge: (gap + button + margin) - margin.
const ADD_SLIDE_BUTTONS_GAP = 8;
const ADD_SLIDE_BUTTON_SIZE = 32;
export const ADD_SLIDE_BUTTONS_RESERVE = ADD_SLIDE_BUTTONS_GAP + ADD_SLIDE_BUTTON_SIZE;

interface CanvasAddSlideButtonsProps {
  slideCount: number;
  totalCanvasWidth: number;
  canvasHeight: number;
  zoomLevel: number;
  onAddSlide: () => void;
  onAddSlideFromTemplate: () => void;
}

/** "+" and "from template" buttons to the right of the last slide. */
export function CanvasAddSlideButtons({
  slideCount,
  totalCanvasWidth,
  canvasHeight,
  zoomLevel,
  onAddSlide,
  onAddSlideFromTemplate,
}: CanvasAddSlideButtonsProps) {
  if (slideCount >= MAX_SLIDES) return null;

  return (
    <div
      className="absolute flex flex-col gap-2"
      style={{
        left: CANVAS_SIDE_MARGIN + totalCanvasWidth * zoomLevel + ADD_SLIDE_BUTTONS_GAP,
        top: (canvasHeight * zoomLevel) / 2 - 36,
      }}
    >
      {/* Add empty slide button */}
      <button
        onClick={onAddSlide}
        className="flex items-center justify-center w-8 h-8 bg-theme-bg-tertiary hover:bg-theme-hover text-theme-text rounded-full shadow-md transition-colors"
        title="Add empty slide"
      >
        <svg
          className="w-5 h-5"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M12 4v16m8-8H4"
          />
        </svg>
      </button>
      {/* Add slide with template button */}
      <button
        onClick={onAddSlideFromTemplate}
        className="flex items-center justify-center w-8 h-8 bg-theme-bg-tertiary hover:bg-theme-hover text-theme-text rounded-full shadow-md transition-colors"
        title="Add slide with template"
      >
        <svg
          className="w-5 h-5"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z"
          />
        </svg>
      </button>
    </div>
  );
}
