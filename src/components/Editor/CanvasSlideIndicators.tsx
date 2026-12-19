import type { Slide } from '../../types';

interface CanvasSlideIndicatorsProps {
  slides: Slide[];
  currentSlideIndex: number;
  canvasSize: { width: number };
  zoomLevel: number;
  onSlideClick: (index: number) => void;
  onSlideDelete: (index: number) => void;
}

export function CanvasSlideIndicators({
  slides,
  currentSlideIndex,
  canvasSize,
  zoomLevel,
  onSlideClick,
  onSlideDelete,
}: CanvasSlideIndicatorsProps) {
  return (
    <>
      {slides.map((_, index) => (
        <div
          key={index}
          // z-30 lifts the tag above the Konva Stage, which covers the
          // gutter above the slides too and is a later DOM sibling, so it
          // would otherwise intercept hover/click over these -top-5 tags.
          className="absolute -top-5 z-30 group"
          style={{
            left: 24 + (index * canvasSize.width + canvasSize.width / 2) * zoomLevel,
            transform: 'translateX(-50%)',
          }}
        >
          <div
            className={`flex items-center gap-0.5 text-xs px-2 py-0.5 rounded transition-colors cursor-pointer ${
              index === currentSlideIndex
                ? 'bg-theme-accent text-theme-on-accent'
                : 'bg-hud-hover text-hud-text hover:bg-hud-active'
            }`}
            onClick={() => onSlideClick(index)}
          >
            <span>{index + 1}</span>
            {/* Delete button - appears on hover when there's more than 1 slide */}
            {slides.length > 1 && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onSlideDelete(index);
                }}
                className="hidden group-hover:flex items-center justify-center w-3.5 h-3.5 -mr-1 ml-0.5 rounded-full hover:bg-black/20 transition-colors"
                title="Delete slide"
              >
                <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        </div>
      ))}
    </>
  );
}

