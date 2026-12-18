import type { AspectRatio, Element, Slide, Template } from '../types';
import { DEFAULT_SLIDE_BACKGROUND, inheritedBackground } from './slideBackground';
import { slideFromTemplate } from './templateSlide';

type RatioSize = Pick<AspectRatio, 'width' | 'height'>;

/**
 * Key of an aspect ratio in Preferences.defaultTemplateByRatio. Templates
 * match a project by exact width × height, so the key is the same pair.
 */
export function ratioKey(aspectRatio: RatioSize): string {
  return `${aspectRatio.width}x${aspectRatio.height}`;
}

export function templateMatchesRatio(template: Template, aspectRatio: RatioSize): boolean {
  return (
    template.aspectRatio.width === aspectRatio.width &&
    template.aspectRatio.height === aspectRatio.height
  );
}

/**
 * The default starting template for `aspectRatio`, or null for a blank
 * start. Resolved on use, never stored resolved: a deleted default reads as
 * blank, and undoing the delete (same id back in the library) restores it.
 */
export function resolveDefaultTemplate(
  defaults: Record<string, string>,
  templates: Template[],
  aspectRatio: RatioSize
): Template | null {
  const id = defaults[ratioKey(aspectRatio)];
  if (!id) return null;
  return templates.find((t) => t.id === id && templateMatchesRatio(t, aspectRatio)) ?? null;
}

/** Whether `template` is the starting slide for new projects of its ratio. */
export function isDefaultTemplate(defaults: Record<string, string>, template: Template): boolean {
  return defaults[ratioKey(template.aspectRatio)] === template.id;
}

/**
 * `defaults` without entries whose template no longer exists. Only safe
 * when nothing can bring a deleted template back (app start: template undo
 * history doesn't survive a restart). Returns the same object if unchanged.
 */
export function pruneDefaultTemplates(
  defaults: Record<string, string>,
  templates: Template[]
): Record<string, string> {
  const ids = new Set(templates.map((t) => t.id));
  const entries = Object.entries(defaults);
  const kept = entries.filter(([, id]) => ids.has(id));
  return kept.length === entries.length ? defaults : Object.fromEntries(kept);
}

/** `defaults` with `aspectRatio`'s starting template set, or cleared (null). */
export function withDefaultTemplate(
  defaults: Record<string, string>,
  aspectRatio: RatioSize,
  templateId: string | null
): Record<string, string> {
  const key = ratioKey(aspectRatio);
  if (templateId) return { ...defaults, [key]: templateId };
  if (!(key in defaults)) return defaults;
  const { [key]: _removed, ...rest } = defaults;
  return rest;
}

/**
 * The project default background as the slide "before" the first one, so
 * the usual inheritance rules apply: a blank start or a template without
 * its own colour takes it; a coloured template keeps its colour.
 */
function defaultBackgroundSlide(defaultBackground: string | undefined): Slide | undefined {
  if (!defaultBackground || defaultBackground === DEFAULT_SLIDE_BACKGROUND) return undefined;
  return { id: '', order: -1, backgroundColor: defaultBackground };
}

/** Background the first slide of a new project gets (what the preview draws). */
export function firstSlideBackground(
  template: Template | null,
  defaultBackground: string | undefined
): string {
  const before = defaultBackgroundSlide(defaultBackground);
  if (!template) return before?.backgroundColor ?? DEFAULT_SLIDE_BACKGROUND;
  const own = template.backgroundColor;
  if (own) return own;
  return before?.backgroundColor ?? DEFAULT_SLIDE_BACKGROUND;
}

/**
 * The first slide of a new project and its frames. Keeps `base` (the slide
 * the backend created, so its id) and sets only its background.
 */
export function buildFirstSlide(
  base: Slide,
  template: Template | null,
  defaultBackground: string | undefined,
  designWidth: number
): { slide: Slide; elements: Element[] } {
  const before = defaultBackgroundSlide(defaultBackground);
  const { backgroundColor: _ignored, ...plain } = base;
  if (!template) return { slide: { ...plain, ...inheritedBackground(before) }, elements: [] };
  const built = slideFromTemplate(template, {
    slideIndex: 0,
    designWidth,
    previousSlide: before,
    baseZIndex: 0,
  });
  const background = built.slide.backgroundColor;
  return {
    slide: { ...plain, ...(background ? { backgroundColor: background } : {}) },
    elements: built.elements,
  };
}
