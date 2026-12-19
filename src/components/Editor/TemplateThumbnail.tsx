import type { ReactNode } from 'react';
import clsx from 'clsx';
import type { Template } from '../../types';
import { TemplateFrames } from '../common/TemplateFrames';
import { StarIcon } from '../common/icons';
import { getTemplateBackground } from '../../utils/slideBackground';
import { DESIGN_HEIGHT } from '../../utils/designConstants';

/**
 * One template preview for every surface that lists templates (the
 * floating Templates panel, the "add slide from template" picker and the
 * management modal), so they can't drift apart again: same background,
 * same frame colours and borders, same default-template star.
 *
 * Plain divs rather than a Konva stage per card: a stage is a canvas plus
 * its own event system, and a grid of them was the heaviest thing in the
 * picker.
 */

/** Shown wherever a template list is empty. */
export const TEMPLATES_EMPTY_HINT = 'Right-click a slide and choose "Save Slide as Template" to create one.';

/** Tooltip for the default-template star. */
export const DEFAULT_TEMPLATE_TITLE = 'Starting slide for new projects';

interface TemplateThumbnailProps {
  template: Template;
  /** Preview height in CSS pixels; width follows the template's ratio. */
  height: number;
  /** Show the star badge (omit where the card draws its own star toggle). */
  isDefault?: boolean;
  className?: string;
  /** Overlays (name strip, drop indicators…), drawn above the frames. */
  children?: ReactNode;
}

export function templatePreviewWidth(template: Template, height: number): number {
  return (height * template.aspectRatio.width) / template.aspectRatio.height;
}

export function TemplateThumbnail({ template, height, isDefault = false, className, children }: TemplateThumbnailProps) {
  return (
    <div
      className={clsx('relative rounded overflow-hidden', className)}
      style={{
        width: templatePreviewWidth(template, height),
        height,
        backgroundColor: getTemplateBackground(template),
      }}
    >
      <TemplateFrames template={template} scale={height / DESIGN_HEIGHT} />
      {isDefault && (
        <div
          className="absolute top-0.5 left-0.5 p-0.5 rounded bg-black/60 text-amber-400"
          title={DEFAULT_TEMPLATE_TITLE}
        >
          <StarIcon filled className="w-2.5 h-2.5" />
        </div>
      )}
      {children}
    </div>
  );
}
