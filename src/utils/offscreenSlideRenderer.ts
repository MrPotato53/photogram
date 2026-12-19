import Konva from 'konva';
import { convertFileSrc } from '@tauri-apps/api/core';
import type { Element, MediaItem, Project } from '../types';
import { planPhotoDraw } from './konvaPhotoProps';
import { preloadImage } from './imageCache';
import { DESIGN_HEIGHT, getSlideWidth } from './designConstants';
import { getSlideBackground } from './slideBackground';
import { getBorder, getBorderRect } from './photoBorder';

/**
 * Renders slides straight from project DATA, on a detached Konva stage.
 *
 * Export and the home-screen thumbnail used to capture the editor's live
 * canvas. That tied both to the editor being on screen: leaving the project
 * unmounted the stage mid-export (killing it) and cancelled any pending
 * thumbnail save. Drawing from data makes both independent of what the user
 * is looking at, and leaves the live canvas's caches and selection UI alone.
 *
 * Photos go through `planPhotoDraw`, the same plan the canvas and the slide
 * strip use, so all three agree on crop, flip and straighten. Borders and
 * slide backgrounds likewise come from the shared photoBorder/slideBackground
 * helpers.
 */

/** Which source each photo is drawn from. */
export type ImageSource = 'full' | 'thumbnail';

export interface RenderOptions {
  /** Output pixels per design pixel. */
  pixelRatio: number;
  format: 'png' | 'jpeg';
  /** 0–1, JPEG only. */
  quality: number;
}

export interface SlideRenderer {
  /** Data URL for one slide. Throws if the canvas can't be encoded. */
  render: (slideIndex: number, options: RenderOptions) => string;
  /**
   * The encoded image file for one slide. Same pixels and encoder as
   * `render`, without the base64 round trip. Rejects if encoding fails.
   */
  renderBlob: (slideIndex: number, options: RenderOptions) => Promise<Blob>;
  /** Photos whose image could not be loaded (missing/unreadable file). */
  missingElementIds: string[];
  /** Release the stage. The renderer is unusable afterwards. */
  destroy: () => void;
}

const PLACEHOLDER_FILL = '#e5e7eb';
const PLACEHOLDER_STROKE = '#d1d5db';
const PLACEHOLDER_ICON = '#9ca3af';

function imagePathFor(
  element: Element,
  mediaById: ReadonlyMap<string, MediaItem>,
  source: ImageSource
): string | null {
  const media = element.mediaId ? mediaById.get(element.mediaId) : undefined;
  const full = element.assetPath || media?.filePath || null;
  if (source === 'thumbnail') return media?.thumbnailPath || full;
  return full;
}

/** Decode every photo the project draws. Reuses the shared image cache. */
async function loadImages(
  project: Project,
  source: ImageSource
): Promise<{ images: Map<string, HTMLImageElement>; missing: string[] }> {
  const photos = project.elements.filter((el) => el.type === 'photo' && el.mediaId);
  const images = new Map<string, HTMLImageElement>();
  const missing: string[] = [];
  // id → media, first occurrence wins (same result as mediaPool.find).
  const mediaById = new Map<string, MediaItem>();
  for (const m of project.mediaPool) {
    if (!mediaById.has(m.id)) mediaById.set(m.id, m);
  }

  await Promise.all(
    photos.map(async (element) => {
      const path = imagePathFor(element, mediaById, source);
      const img = path ? await preloadImage(convertFileSrc(path)) : null;
      if (img && img.naturalWidth > 0) {
        images.set(element.id, img);
      } else {
        missing.push(element.id);
      }
    })
  );
  return { images, missing };
}

function drawPlaceholder(element: Element): Konva.Group {
  const group = new Konva.Group({
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height,
    rotation: element.rotation,
  });
  const plusSize = Math.min(element.width, element.height) * 0.3;
  const cx = element.width / 2;
  const cy = element.height / 2;
  const border = getBorder(element);
  if (border) {
    group.add(
      new Konva.Rect({
        x: -border.width,
        y: -border.width,
        width: element.width + 2 * border.width,
        height: element.height + 2 * border.width,
        fill: border.color,
      })
    );
  }
  group.add(
    new Konva.Rect({
      width: element.width,
      height: element.height,
      fill: PLACEHOLDER_FILL,
      stroke: PLACEHOLDER_STROKE,
      strokeWidth: 1,
      dash: [8, 4],
    }),
    new Konva.Rect({ x: cx - plusSize / 2, y: cy - plusSize / 12, width: plusSize, height: plusSize / 6, fill: PLACEHOLDER_ICON }),
    new Konva.Rect({ x: cx - plusSize / 12, y: cy - plusSize / 2, width: plusSize / 6, height: plusSize, fill: PLACEHOLDER_ICON })
  );
  return group;
}

function drawPhoto(element: Element, image: HTMLImageElement): Konva.Shape | Konva.Group {
  const plan = planPhotoDraw(element, image.naturalWidth, image.naturalHeight);
  if (plan.kind === 'flat') {
    return new Konva.Image({ image, ...plan.image, perfectDrawEnabled: false });
  }
  const clip = new Konva.Group({
    ...plan.clip,
    clipFunc: (ctx) => {
      ctx.rect(0, 0, element.width, element.height);
    },
  });
  clip.add(new Konva.Image({ image, ...plan.image, perfectDrawEnabled: false }));
  return clip;
}

/**
 * Prepare a renderer for `project`. Images are loaded once up front and
 * shared by every slide rendered from it.
 *
 * The project is read at call time only — later edits don't affect a render
 * already in progress, which is what "export what I had when I pressed
 * Export" should mean.
 */
export async function createSlideRenderer(
  project: Project,
  source: ImageSource = 'full'
): Promise<SlideRenderer> {
  const { images, missing } = await loadImages(project, source);
  const slideWidth = getSlideWidth(project.aspectRatio);
  const totalWidth = slideWidth * Math.max(1, project.slides.length);

  const stage = new Konva.Stage({
    container: document.createElement('div'),
    width: slideWidth,
    height: DESIGN_HEIGHT,
    listening: false,
  });
  const layer = new Konva.Layer({ listening: false });
  stage.add(layer);

  project.slides.forEach((slide, i) => {
    layer.add(
      new Konva.Rect({ x: i * slideWidth, y: 0, width: slideWidth, height: DESIGN_HEIGHT, fill: getSlideBackground(slide) })
    );
  });
  const content = new Konva.Group({
    clipFunc: (ctx) => {
      ctx.rect(0, 0, totalWidth, DESIGN_HEIGHT);
    },
  });
  layer.add(content);

  const sorted = [...project.elements].sort((a, b) => a.zIndex - b.zIndex);
  for (const element of sorted) {
    if (element.type === 'placeholder') {
      content.add(drawPlaceholder(element));
      continue;
    }
    const image = images.get(element.id);
    if (!image) continue;
    const border = getBorder(element);
    if (border) content.add(new Konva.Rect({ ...getBorderRect(element, border), perfectDrawEnabled: false }));
    content.add(drawPhoto(element, image));
  }

  // Shift the layer so the requested slide sits in the stage window, and
  // describe that window for Konva's encoders.
  const frameSlide = (slideIndex: number, { pixelRatio, format, quality }: RenderOptions) => {
    layer.x(-slideIndex * slideWidth);
    return {
      x: 0,
      y: 0,
      width: slideWidth,
      height: DESIGN_HEIGHT,
      pixelRatio,
      mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
      quality: format === 'jpeg' ? quality : undefined,
    };
  };

  return {
    missingElementIds: missing,
    render: (slideIndex, options) => stage.toDataURL(frameSlide(slideIndex, options)),
    // Konva draws to its canvas synchronously inside toBlob, so the layer
    // shift can't be disturbed by a later call while the encode runs.
    renderBlob: async (slideIndex, options) => {
      const blob = await stage.toBlob(frameSlide(slideIndex, options));
      if (!(blob instanceof Blob)) throw new Error(`Slide ${slideIndex + 1} couldn't be encoded`);
      return blob;
    },
    destroy: () => stage.destroy(),
  };
}
