import Konva from 'konva';
import { convertFileSrc } from '@tauri-apps/api/core';
import type { Element, MediaItem, Project } from '../types';
import { planPhotoDraw } from './konvaPhotoProps';
import { loadPrivateImage, RendererPhoto } from './rendererPhoto';
import { DESIGN_HEIGHT, getSlideWidth } from './designConstants';
import { getSlideBackground } from './slideBackground';
import { getBorder, getBorderRect } from './photoBorder';
import { encodeCanvas } from './slideEncoder';
import { BlankRenderError, BLANK_RENDER_MESSAGE, isBlankCanvas } from './blankCanvas';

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

interface LoadedImage {
  url: string;
  image: HTMLImageElement;
}

/**
 * Load every photo the project draws, into the renderer's own image
 * elements (see RendererPhoto for why they aren't shared with the editor).
 * Loading is not decoding: photos are decoded one slide at a time, so a long
 * export never holds every full-size photo decoded at once.
 */
async function loadImages(
  project: Project,
  source: ImageSource
): Promise<{ images: Map<string, LoadedImage>; missing: string[] }> {
  const photos = project.elements.filter((el) => el.type === 'photo' && el.mediaId);
  const images = new Map<string, LoadedImage>();
  const missing: string[] = [];
  // id → media, first occurrence wins (same result as mediaPool.find).
  const mediaById = new Map<string, MediaItem>();
  for (const m of project.mediaPool) {
    if (!mediaById.has(m.id)) mediaById.set(m.id, m);
  }

  await Promise.all(
    photos.map(async (element) => {
      const path = imagePathFor(element, mediaById, source);
      const url = path ? convertFileSrc(path) : null;
      const image = url ? await loadPrivateImage(url) : null;
      if (url && image) {
        images.set(element.id, { url, image });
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

/** The photo's top-level node, and the Konva.Image inside it. */
function drawPhoto(element: Element, image: HTMLImageElement): { node: Konva.Shape | Konva.Group; imageNode: Konva.Image } {
  const plan = planPhotoDraw(element, image.naturalWidth, image.naturalHeight);
  const imageNode = new Konva.Image({ image, ...plan.image, perfectDrawEnabled: false });
  if (plan.kind === 'flat') return { node: imageNode, imageNode };
  const clip = new Konva.Group({
    ...plan.clip,
    clipFunc: (ctx) => {
      ctx.rect(0, 0, element.width, element.height);
    },
  });
  clip.add(imageNode);
  return { node: clip, imageNode };
}

/** One element's Konva nodes and the slides they overlap (inclusive). */
interface SlideEntry {
  nodes: Konva.Node[];
  photo: RendererPhoto | null;
  firstSlide: number;
  lastSlide: number;
}

/**
 * Slides that `nodes` overlap, from their combined bounds (rotation
 * included). Erring wide is harmless — it only means drawing a node that
 * ends up off the canvas.
 */
function slideSpan(nodes: Konva.Node[], content: Konva.Group, slideWidth: number): { first: number; last: number } {
  let left = Infinity;
  let right = -Infinity;
  for (const node of nodes) {
    const rect = node.getClientRect({ relativeTo: content });
    left = Math.min(left, rect.x);
    right = Math.max(right, rect.x + rect.width);
  }
  return { first: Math.floor(left / slideWidth), last: Math.ceil(right / slideWidth) - 1 };
}

/**
 * Prepare a renderer for `project`. Photos are loaded up front (so missing
 * files are reported before any slide is drawn), decoded just before the
 * slide that needs them, and released after the last slide that does.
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
  // Konva schedules a redraw of the whole layer whenever a node is added or
  // changed — even while constructing the layer, before any override could
  // be installed. This renderer draws explicitly, one slide at a time, with
  // `drawScene`. An automatic redraw would draw every photo in the project
  // in one frame (decoding them all synchronously: a multi-second freeze at
  // the start of an export) and again after each slide's visibility
  // toggles, so both entry points are disabled for this layer.
  layer.batchDraw = () => layer;
  layer.draw = () => layer;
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

  // Konva draws every shape in a layer, even ones outside the canvas. Without
  // culling, each slide would draw (and make WebKit decode and upload) every
  // photo in the project. Each element's nodes are tagged with the slides
  // they overlap, and only those are shown when a slide is drawn.
  const sorted = [...project.elements].sort((a, b) => a.zIndex - b.zIndex);
  const entries: SlideEntry[] = [];
  for (const element of sorted) {
    if (element.type === 'placeholder') {
      entries.push({ nodes: [drawPlaceholder(element)], photo: null, firstSlide: 0, lastSlide: 0 });
      continue;
    }
    const loaded = images.get(element.id);
    if (!loaded) continue;
    const nodes: Konva.Node[] = [];
    const border = getBorder(element);
    if (border) nodes.push(new Konva.Rect({ ...getBorderRect(element, border), perfectDrawEnabled: false }));
    const { node, imageNode } = drawPhoto(element, loaded.image);
    nodes.push(node);
    entries.push({ nodes, photo: new RendererPhoto(loaded.url, loaded.image, imageNode), firstSlide: 0, lastSlide: 0 });
  }
  for (const entry of entries) {
    content.add(...(entry.nodes as Array<Konva.Shape | Konva.Group>));
    const span = slideSpan(entry.nodes, content, slideWidth);
    entry.firstSlide = span.first;
    entry.lastSlide = span.last;
  }
  const onSlide = (entry: SlideEntry, slideIndex: number) =>
    slideIndex >= entry.firstSlide && slideIndex <= entry.lastSlide;

  const photosOn = (slideIndex: number): RendererPhoto[] =>
    entries.filter((entry) => entry.photo && onSlide(entry, slideIndex)).map((entry) => entry.photo!);

  /** Load and decode a slide's photos off the main thread, before it's drawn. */
  const prepare = async (slideIndex: number): Promise<void> => {
    await Promise.all(photosOn(slideIndex).map((photo) => photo.prepare()));
  };

  /**
   * Free photos no slide after `slideIndex` needs. Exports draw slides in
   * order; a later out-of-order render just reloads what it needs.
   */
  const releaseThrough = (slideIndex: number): void => {
    for (const entry of entries) {
      if (entry.photo && entry.lastSlide <= slideIndex) entry.photo.release();
    }
  };

  // Every slide is drawn into the layer's own canvas, resized once to the
  // output size and reused. Konva's toBlob/toDataURL would allocate three
  // fresh full-size canvases per slide (stage, layer, layer buffer) that are
  // only freed when garbage collection gets round to them. At export sizes
  // that is ~150 MB a slide, and WebKit caps total canvas memory: past the
  // cap a new canvas silently draws nothing, so later slides came out blank.
  const output = layer.getCanvas();
  const drawSlide = (slideIndex: number, pixelRatio: number): HTMLCanvasElement => {
    if (output.getPixelRatio() !== pixelRatio) output.setPixelRatio(pixelRatio);
    for (const entry of entries) {
      const isVisible = onSlide(entry, slideIndex);
      for (const node of entry.nodes) node.visible(isVisible);
    }
    layer.x(-slideIndex * slideWidth);
    layer.drawScene();
    return output._canvas;
  };
  const mimeTypeFor = (format: RenderOptions['format']) => (format === 'png' ? 'image/png' : 'image/jpeg');

  return {
    missingElementIds: missing,
    render: (slideIndex, { pixelRatio, format, quality }) => {
      if (photosOn(slideIndex).some((photo) => !photo.isLoaded)) {
        throw new Error('render() after renderBlob released its photos; use renderBlob');
      }
      const canvas = drawSlide(slideIndex, pixelRatio);
      if (isBlankCanvas(canvas)) throw new Error(`Slide ${slideIndex + 1} ${BLANK_RENDER_MESSAGE}`);
      return canvas.toDataURL(mimeTypeFor(format), format === 'jpeg' ? quality : undefined);
    },
    // The next slide is only drawn after this promise settles (callers await
    // it), so the encode always reads this slide's pixels.
    renderBlob: async (slideIndex, { pixelRatio, format, quality }) => {
      await prepare(slideIndex);
      const canvas = drawSlide(slideIndex, pixelRatio);
      const encoding = encodeCanvas(canvas, mimeTypeFor(format), format === 'jpeg' ? quality : undefined);
      // Decode the next slide's photos while this one encodes. A failure
      // surfaces when that slide awaits its own prepare().
      prepare(slideIndex + 1).catch(() => undefined);
      try {
        const blob = await encoding;
        releaseThrough(slideIndex);
        return blob;
      } catch (error) {
        if (error instanceof BlankRenderError) throw new Error(`Slide ${slideIndex + 1} ${error.message}`);
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Slide ${slideIndex + 1} couldn't be encoded: ${reason}`);
      }
    },
    // Konva releases the layer canvas's memory on destroy.
    destroy: () => stage.destroy(),
  };
}
