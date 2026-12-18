import { v4 as uuidv4 } from 'uuid';
import type { Element, Slide, Template } from '../types';
import { templateSlideBackground } from './slideBackground';

interface TemplateSlideOptions {
  /** Index the new slide takes in the carousel. */
  slideIndex: number;
  /** Design width of one slide (template positions are per slide). */
  designWidth: number;
  /** Slide the new one follows: colourless templates take its colour. */
  previousSlide: Slide | undefined;
  /** zIndex the template's first element gets; the rest stack above it. */
  baseZIndex: number;
}

/**
 * A new slide built from `template`: the slide itself (with its background)
 * and the template's frames, moved onto that slide. The single place this
 * is done, so adding a template slide and starting a project from a
 * template give the same result.
 */
export function slideFromTemplate(
  template: Template,
  { slideIndex, designWidth, previousSlide, baseZIndex }: TemplateSlideOptions
): { slide: Slide; elements: Element[] } {
  const slideOffsetX = slideIndex * designWidth;
  const slide: Slide = {
    id: uuidv4(),
    order: slideIndex,
    ...templateSlideBackground(template, previousSlide),
  };
  const elements: Element[] = template.elements.map((templateEl, index) => ({
    id: uuidv4(),
    type: templateEl.type as 'photo' | 'placeholder',
    x: templateEl.x + slideOffsetX,
    y: templateEl.y,
    width: templateEl.width,
    height: templateEl.height,
    rotation: templateEl.rotation,
    scale: templateEl.scale,
    locked: templateEl.locked,
    ...(templateEl.border ? { border: { ...templateEl.border } } : {}),
    zIndex: baseZIndex + index,
  }));
  return { slide, elements };
}
