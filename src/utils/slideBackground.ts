import type { Slide, Template } from '../types';

/** Colour of a slide that has never been given one. */
export const DEFAULT_SLIDE_BACKGROUND = '#ffffff';

export function getSlideBackground(slide: Slide | undefined): string {
  return slide?.backgroundColor ?? DEFAULT_SLIDE_BACKGROUND;
}

/**
 * Background a NEW slide starts with: the colour of the slide it follows,
 * so a carousel set to one colour stays that colour as it grows.
 */
export function inheritedBackground(previous: Slide | undefined): Pick<Slide, 'backgroundColor'> {
  return previous?.backgroundColor ? { backgroundColor: previous.backgroundColor } : {};
}

/** Background a template's previews draw, and slides made from it start with. */
export function getTemplateBackground(template: Pick<Template, 'backgroundColor'>): string {
  return template.backgroundColor ?? DEFAULT_SLIDE_BACKGROUND;
}

/**
 * Background of a slide created from `template`: the template's own colour,
 * or — for templates saved before backgrounds existed — the previous slide's.
 */
export function templateSlideBackground(
  template: Pick<Template, 'backgroundColor'>,
  previous: Slide | undefined
): Pick<Slide, 'backgroundColor'> {
  if (!template.backgroundColor) return inheritedBackground(previous);
  return template.backgroundColor === DEFAULT_SLIDE_BACKGROUND ? {} : { backgroundColor: template.backgroundColor };
}
