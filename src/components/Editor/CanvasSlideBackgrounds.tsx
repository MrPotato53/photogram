import { memo } from 'react';
import { Rect } from 'react-konva';
import type { Slide } from '../../types';
import { getSlideBackground } from '../../utils/slideBackground';

interface CanvasSlideBackgroundsProps {
  slides: Slide[];
  slideWidth: number;
  slideHeight: number;
}

/** One filled rect per slide, in design space, beneath every element. */
export const CanvasSlideBackgrounds = memo(function CanvasSlideBackgrounds({
  slides,
  slideWidth,
  slideHeight,
}: CanvasSlideBackgroundsProps) {
  return (
    <>
      {slides.map((slide, i) => (
        <Rect
          key={slide.id}
          x={i * slideWidth}
          y={0}
          // Half a pixel of overlap hides the anti-aliased seam between two
          // differently coloured neighbours.
          width={slideWidth + (i < slides.length - 1 ? 0.5 : 0)}
          height={slideHeight}
          fill={getSlideBackground(slide)}
          listening={false}
          perfectDrawEnabled={false}
        />
      ))}
    </>
  );
});

/**
 * CSS for the DOM backdrop behind the stage: hard colour stops per slide, so
 * the area outside the (viewport-sized) stage window matches the slides.
 */
export function slideBackdropStyle(slides: Slide[]): React.CSSProperties {
  if (slides.length === 0) return {};
  const colors = slides.map(getSlideBackground);
  if (colors.every((c) => c === colors[0])) return { backgroundColor: colors[0] };
  const step = 100 / colors.length;
  const stops = colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(', ');
  return { backgroundImage: `linear-gradient(to right, ${stops})` };
}
