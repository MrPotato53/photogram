import type { Template } from '../../types';

interface TemplateFramesProps {
  template: Template;
  /** Preview pixels per design pixel. */
  scale: number;
}

/**
 * A template's frames as plain divs, for small previews that don't need a
 * Konva stage. Frames rotate about their top-left corner, as on the canvas.
 * The caller draws the background (it depends on context: the template's own
 * colour, or what a new project's first slide would get).
 */
export function TemplateFrames({ template, scale }: TemplateFramesProps) {
  return (
    <>
      {template.elements.map((el) => (
        <div
          key={el.id}
          className="absolute bg-gray-300 border border-gray-400"
          style={{
            left: el.x * scale,
            top: el.y * scale,
            width: el.width * scale,
            height: el.height * scale,
            transform: `rotate(${el.rotation}deg)`,
            transformOrigin: '0 0',
            // Square border outside the frame, scaled with the preview.
            boxShadow: el.border ? `0 0 0 ${el.border.width * scale}px ${el.border.color}` : undefined,
          }}
        />
      ))}
    </>
  );
}
