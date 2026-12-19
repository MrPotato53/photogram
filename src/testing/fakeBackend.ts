import type { AspectRatio, Element, MediaItem, Project, ProjectSummary, Template } from '../types';

/**
 * An in-memory stand-in for the Rust backend, for the Playwright suite (e2e/).
 * Loaded only in `vite --mode e2e`; never part of a production build.
 *
 * It answers every command the app invokes with the same shapes and the
 * same rules that matter to the UI (a save for a deleted project fails,
 * import appends to the saved media pool, export stages then commits). Tests
 * can also script it: queue dialog answers, slow a command down, make the
 * next N calls fail.
 *
 * Photos are generated in the browser. Each is split into four coloured
 * quadrants (red, green / blue, yellow), so a test can tell from canvas
 * pixels which way round a photo is drawn after a flip, rotate or crop.
 * The app sees ordinary file paths (`/e2e/photos/<name>.png`); the
 * convertFileSrc override maps them, and their embedded copies, to the
 * generated images.
 */

export interface FakePhoto {
  path: string;
  fileName: string;
  width: number;
  height: number;
  url: string;
  /** A separate, smaller image, like the real thumbnail files. */
  thumbnailPath: string;
  thumbnailUrl: string;
}

interface Failure {
  remaining: number;
  message: string;
}

const PHOTO_DIR = '/e2e/photos';
const ASSET_DIR = '/e2e/assets';
const THUMB_DIR = '/e2e/thumbnails';
const THUMB_MAX_SIDE = 200;
export const QUADRANT_COLOURS = {
  topLeft: '#ff0000',
  topRight: '#00ff00',
  bottomLeft: '#0000ff',
  bottomRight: '#ffff00',
} as const;

function makeQuadrantPhoto(width: number, height: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const halfW = width / 2;
  const halfH = height / 2;
  ctx.fillStyle = QUADRANT_COLOURS.topLeft;
  ctx.fillRect(0, 0, halfW, halfH);
  ctx.fillStyle = QUADRANT_COLOURS.topRight;
  ctx.fillRect(halfW, 0, halfW, halfH);
  ctx.fillStyle = QUADRANT_COLOURS.bottomLeft;
  ctx.fillRect(0, halfH, halfW, halfH);
  ctx.fillStyle = QUADRANT_COLOURS.bottomRight;
  ctx.fillRect(halfW, halfH, halfW, halfH);
  return canvas.toDataURL('image/png');
}

/**
 * A camera-sized photo for performance runs: the quadrant pattern plus film
 * grain (so it compresses like a real photo, not a flat fill), as a JPEG
 * blob. Grain is small enough that quadrant colour checks still hold.
 */
function makeGrainyPhotoBlob(width: number, height: number): Blob {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const halfW = width / 2;
  const halfH = height / 2;
  const fills: Array<[string, number, number]> = [
    [QUADRANT_COLOURS.topLeft, 0, 0],
    [QUADRANT_COLOURS.topRight, halfW, 0],
    [QUADRANT_COLOURS.bottomLeft, 0, halfH],
    [QUADRANT_COLOURS.bottomRight, halfW, halfH],
  ];
  for (const [colour, x, y] of fills) {
    ctx.fillStyle = colour;
    ctx.fillRect(x, y, halfW, halfH);
  }
  const data = ctx.getImageData(0, 0, width, height);
  const px = data.data;
  const GRAIN = 24;
  for (let i = 0; i < px.length; i += 4) {
    const n = (Math.random() - 0.5) * GRAIN;
    px[i] = px[i] + n;
    px[i + 1] = px[i + 1] + n;
    px[i + 2] = px[i + 2] + n;
  }
  ctx.putImageData(data, 0, 0);
  const base64 = canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  canvas.width = 0;
  canvas.height = 0;
  return new Blob([bytes], { type: 'image/jpeg' });
}

/** Not a decodable image: loading it fails like a missing file. */
const BROKEN_IMAGE_URL = 'data:image/png;base64,AAAA';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function now(): string {
  return new Date().toISOString();
}

function newProject(name: string, aspectRatio: AspectRatio): Project {
  const t = now();
  return {
    id: crypto.randomUUID(),
    name,
    aspectRatio,
    slides: [{ id: crypto.randomUUID(), order: 0 }],
    elements: [],
    mediaPool: [],
    templates: [],
    createdAt: t,
    updatedAt: t,
    accessedAt: t,
    thumbnail: null,
    snapSettings: null,
  };
}

function summarize(p: Project): ProjectSummary {
  return {
    id: p.id,
    name: p.name,
    aspectRatio: p.aspectRatio,
    slideCount: p.slides.length,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    accessedAt: p.accessedAt,
    thumbnail: p.thumbnail,
    thumbnailVersion: null,
  };
}

type Args = Record<string, unknown>;

export class FakeBackend {
  readonly projects = new Map<string, Project>();
  readonly trash = new Map<string, Project>();
  readonly photos = new Map<string, FakePhoto>();
  readonly thumbnails = new Map<string, FakePhoto>();
  /** assetPath → source photo path. */
  readonly assets = new Map<string, string>();
  readonly missingFiles = new Set<string>();
  preferences: Record<string, unknown> = {};
  templates: Template[] = [];
  /** Every command invoked, in order (for assertions). */
  readonly calls: { cmd: string; args: unknown }[] = [];
  /** Files written by export commits. */
  readonly exportedFiles: string[] = [];
  /** Exported file path → encoded image bytes, so tests can check pixels. */
  readonly exportedBytes = new Map<string, Uint8Array>();
  readonly stagedExports = new Map<string, Map<number, Uint8Array>>();
  quitFinished = false;
  /** What bulk_relink_media reports for every requested item. */
  bulkRelinkStatus: 'exact' | 'notFound' = 'notFound';

  private dialogAnswers: unknown[] = [];
  private failures = new Map<string, Failure>();
  private delays = new Map<string, number>();

  constructor() {
    this.addPhoto('landscape', 1200, 800);
    this.addPhoto('portrait', 800, 1200);
    this.addPhoto('square', 1000, 1000);
  }

  // ── Scripting API for tests ──────────────────────────────────────────

  addPhoto(name: string, width: number, height: number): FakePhoto {
    // Thumbnail and original must be distinct images, as on disk: the app
    // shows the thumbnail while it decodes the original, and sharing one
    // image object between the two isn't a state the real app reaches.
    const thumbScale = THUMB_MAX_SIDE / Math.max(width, height);
    const photo: FakePhoto = {
      path: `${PHOTO_DIR}/${name}.png`,
      fileName: `${name}.png`,
      width,
      height,
      url: makeQuadrantPhoto(width, height),
      thumbnailPath: `${THUMB_DIR}/${name}.png`,
      thumbnailUrl: makeQuadrantPhoto(Math.round(width * thumbScale), Math.round(height * thumbScale)),
    };
    this.photos.set(photo.path, photo);
    this.thumbnails.set(photo.thumbnailPath, photo);
    return photo;
  }

  /**
   * `count` distinct camera-sized photos named `<prefix>0`, `<prefix>1`, …
   * Each has its own URL, so each is decoded (and held in memory)
   * separately, like distinct files on disk. For performance runs.
   */
  addGrainyPhotos(prefix: string, count: number, width: number, height: number): void {
    const blob = makeGrainyPhotoBlob(width, height);
    const thumbScale = THUMB_MAX_SIDE / Math.max(width, height);
    for (let i = 0; i < count; i++) {
      const name = `${prefix}${i}`;
      const photo: FakePhoto = {
        path: this.photoPath(name),
        fileName: `${name}.jpg`,
        width,
        height,
        url: URL.createObjectURL(blob),
        thumbnailPath: `${THUMB_DIR}/${name}.png`,
        thumbnailUrl: makeQuadrantPhoto(Math.round(width * thumbScale), Math.round(height * thumbScale)),
      };
      this.photos.set(photo.path, photo);
      this.thumbnails.set(photo.thumbnailPath, photo);
    }
  }

  photoPath(name: string): string {
    return `${PHOTO_DIR}/${name}.png`;
  }

  /** Answer the next file/folder dialog (or ask/confirm) with `answer`. */
  queueDialog(answer: unknown): void {
    this.dialogAnswers.push(answer);
  }

  /** Make the next `count` calls of `cmd` reject with `message`. */
  failNext(cmd: string, count: number, message = 'No space left on device (os error 28)'): void {
    this.failures.set(cmd, { remaining: count, message });
  }

  /** Delay every call of `cmd` by `ms` (0 removes the delay). */
  delay(cmd: string, ms: number): void {
    if (ms > 0) this.delays.set(cmd, ms);
    else this.delays.delete(cmd);
  }

  delayFor(cmd: string): number {
    return this.delays.get(cmd) ?? 0;
  }

  /** Create a saved project directly, bypassing the UI. */
  seedProject(name = 'Test project', aspectRatio: AspectRatio = { width: 4, height: 5, name: '4:5' }): Project {
    const project = newProject(name, aspectRatio);
    this.projects.set(project.id, project);
    return clone(project);
  }

  /**
   * Create a saved project with photos already on the canvas. Element ids
   * are the given ids (default `photo-0`, `photo-1`, …) so specs can find
   * their Konva nodes (`#id`). Each photo gets its own embedded asset, as
   * the real backend would give it.
   */
  seedPhotoProject(options: {
    name?: string;
    slides?: number;
    photos: Array<{ photo: string; x: number; y: number; width: number; height: number; id?: string } & Partial<Element>>;
  }): Project {
    const project = newProject(options.name ?? 'Photo project', { width: 4, height: 5, name: '4:5' });
    const slideCount = options.slides ?? 1;
    project.slides = Array.from({ length: slideCount }, (_, order) => ({ id: crypto.randomUUID(), order }));
    const mediaByPhoto = new Map<string, MediaItem>();
    project.elements = options.photos.map(({ photo, id, ...rest }, index) => {
      const path = this.photoPath(photo);
      let media = mediaByPhoto.get(path);
      if (!media) {
        media = this.mediaItem(path);
        mediaByPhoto.set(path, media);
      }
      const elementId = id ?? `photo-${index}`;
      const assetPath = `${ASSET_DIR}/${project.id}/${elementId}.png`;
      this.assets.set(assetPath, path);
      return {
        type: 'photo' as const,
        rotation: 0,
        scale: 1,
        locked: false,
        zIndex: index,
        ...rest,
        id: elementId,
        mediaId: media.id,
        assetPath,
      };
    });
    project.mediaPool = [...mediaByPhoto.values()];
    this.projects.set(project.id, project);
    return clone(project);
  }

  savedProject(id: string): Project | undefined {
    const p = this.projects.get(id);
    return p ? clone(p) : undefined;
  }

  callsOf(cmd: string): unknown[] {
    return this.calls.filter((c) => c.cmd === cmd).map((c) => c.args);
  }

  /** Image URL for a file path the app asks to display. */
  resolveFileSrc(filePath: string): string {
    const path = filePath.split('?')[0];
    // A file deleted from disk: the URL fails to load, as a missing file would.
    if (this.missingFiles.has(path) || this.missingFiles.has(this.assets.get(path) ?? '')) {
      return BROKEN_IMAGE_URL;
    }
    const thumbnail = this.thumbnails.get(path);
    if (thumbnail) return thumbnail.thumbnailUrl;
    const source = this.assets.get(path) ?? path;
    return this.photos.get(source)?.url ?? filePath;
  }

  // ── Command dispatch ─────────────────────────────────────────────────

  async invoke(cmd: string, args: unknown): Promise<unknown> {
    this.calls.push({ cmd, args });
    await this.applyScripting(cmd);
    return this.handle(cmd, (args ?? {}) as Args);
  }

  /**
   * write_export_slide: raw bytes plus headers, which the IPC mock can't
   * carry, so the harness routes it here. Same delays and failures as
   * `invoke`.
   */
  async invokeExportSlide(bytes: ArrayBuffer | Uint8Array, headers: Record<string, string>): Promise<null> {
    this.calls.push({ cmd: 'write_export_slide', args: headers });
    await this.applyScripting('write_export_slide');
    this.writeExportSlide(bytes, headers);
    return null;
  }

  /** Apply a scripted delay, then a scripted failure, for `cmd`. */
  private async applyScripting(cmd: string): Promise<void> {
    const wait = this.delays.get(cmd);
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const failure = this.failures.get(cmd);
    if (failure && failure.remaining > 0) {
      failure.remaining -= 1;
      throw failure.message;
    }
  }

  private requireProject(id: unknown): Project {
    const project = this.projects.get(String(id));
    if (!project) throw 'Project not found';
    return project;
  }

  private mediaItem(path: string): MediaItem {
    const photo = this.photos.get(path);
    if (!photo) throw `Failed to read image: ${path}`;
    return {
      id: crypto.randomUUID(),
      fileName: photo.fileName,
      filePath: photo.path,
      thumbnailPath: photo.thumbnailPath,
      width: photo.width,
      height: photo.height,
      fileSize: photo.width * photo.height,
    };
  }

  private handle(cmd: string, a: Args): unknown {
    switch (cmd) {
      // Projects
      case 'get_all_projects':
        return [...this.projects.values()].map(summarize);
      case 'get_project': {
        const project = this.requireProject(a.id);
        project.accessedAt = now();
        return clone(project);
      }
      case 'create_project': {
        const project = newProject(String(a.name), a.aspectRatio as AspectRatio);
        this.projects.set(project.id, project);
        return clone(project);
      }
      case 'update_project': {
        const incoming = a.project as Project;
        // Same rule as projects.rs: never recreate a deleted project.
        const existing = this.projects.get(incoming.id);
        if (!existing) throw 'Project no longer exists';
        const saved = { ...clone(incoming), updatedAt: now(), thumbnail: existing.thumbnail };
        this.projects.set(saved.id, saved);
        return clone(saved);
      }
      case 'rename_project': {
        const project = this.requireProject(a.id);
        project.name = String(a.newName);
        return clone(project);
      }
      case 'delete_project': {
        const project = this.requireProject(a.id);
        this.projects.delete(project.id);
        this.trash.set(project.id, project);
        return null;
      }
      case 'restore_project': {
        const project = this.trash.get(String(a.id));
        if (!project) throw 'This project can no longer be restored';
        this.trash.delete(project.id);
        this.projects.set(project.id, project);
        return null;
      }
      case 'save_project_thumbnail': {
        const project = this.projects.get(String(a.projectId));
        const path = `/e2e/project_thumbnails/${String(a.projectId)}.jpg`;
        if (project) project.thumbnail = path;
        return path;
      }

      // Media
      case 'import_media_files': {
        const project = this.requireProject(a.projectId);
        // Like the real command: returns the new items; the frontend adds
        // them to the project and saves it.
        const items = (a.filePaths as string[])
          .filter((p) => !project.mediaPool.some((m) => m.filePath === p))
          .map((p) => this.mediaItem(p));
        return clone(items);
      }
      case 'check_media_exists':
        return !this.missingFiles.has(String(a.filePath));
      case 'relink_media': {
        const project = this.requireProject(a.projectId);
        const newPath = String(a.newFilePath);
        project.mediaPool = project.mediaPool.map((m) =>
          m.id === a.mediaId ? { ...m, filePath: newPath, thumbnailPath: this.photos.get(newPath)?.thumbnailPath ?? null } : m
        );
        return clone(project);
      }
      case 'bulk_relink_media': {
        const project = this.requireProject(a.projectId);
        const results = (a.mediaIds as string[]).map((mediaId) => ({ status: this.bulkRelinkStatus, mediaId }));
        return { project: clone(project), results, scannedCount: 0 };
      }
      case 'embed_element_asset': {
        const sourcePath = String(a.sourceFilePath);
        // Like the real command: copying from a file that isn't there fails.
        if (this.missingFiles.has(sourcePath)) throw `Failed to copy ${sourcePath}: No such file or directory (os error 2)`;
        const source = this.assets.get(sourcePath) ?? sourcePath;
        const assetPath = `${ASSET_DIR}/${String(a.projectId)}/${String(a.elementId)}.png`;
        this.assets.set(assetPath, source);
        return assetPath;
      }
      case 'delete_element_asset':
        this.assets.delete(String(a.assetPath));
        return null;
      case 'sweep_orphaned_assets':
        return { files: 0, bytes: 0, failed: 0 };

      // Preferences and templates
      case 'get_preferences':
        return clone(this.preferences);
      case 'save_preferences':
        this.preferences = clone(a.preferences as Record<string, unknown>);
        return null;
      case 'get_templates':
        return clone(this.templates);
      case 'save_template': {
        const template = a.template as Template;
        const exists = this.templates.some((t) => t.id === template.id);
        this.templates = exists
          ? this.templates.map((t) => (t.id === template.id ? template : t))
          : [...this.templates, template];
        return clone(this.templates);
      }
      case 'delete_template':
        this.templates = this.templates.filter((t) => t.id !== a.templateId);
        return clone(this.templates);
      case 'replace_templates':
        this.templates = clone(a.templates as Template[]);
        return clone(this.templates);
      case 'reorder_templates': {
        const order = a.templateIds as string[];
        this.templates = order
          .map((id) => this.templates.find((t) => t.id === id))
          .filter((t): t is Template => Boolean(t));
        return clone(this.templates);
      }

      // Export
      case 'begin_export': {
        const id = crypto.randomUUID();
        this.stagedExports.set(id, new Map());
        return id;
      }
      case 'commit_export': {
        const staged = this.stagedExports.get(String(a.exportId));
        if (!staged) throw 'This export was cancelled';
        const indices = a.slideIndices as number[];
        if (staged.size !== indices.length) throw `Slide ${indices[staged.size] + 1} was not rendered`;
        const ext = a.format === 'jpeg' ? 'jpg' : 'png';
        const files = indices.map((i) => `${String(a.outputFolder)}/${String(a.projectName)}_${i + 1}.${ext}`);
        this.exportedFiles.push(...files);
        files.forEach((file, position) => this.exportedBytes.set(file, staged.get(position)!));
        this.stagedExports.delete(String(a.exportId));
        return files;
      }
      case 'abort_export':
        this.stagedExports.delete(String(a.exportId));
        return null;
      case 'show_in_folder':
        return null;

      // Misc
      case 'sample_screen_color':
        return '#ff8800';
      case 'finish_quit':
        this.quitFinished = true;
        return null;
      case 'cancel_quit':
        return null;

      // Plugins
      case 'plugin:dialog|open':
      case 'plugin:dialog|save':
        return this.dialogAnswers.length > 0 ? this.dialogAnswers.shift() : null;
      case 'plugin:dialog|ask':
      case 'plugin:dialog|confirm':
      case 'plugin:dialog|message':
        return this.dialogAnswers.length > 0 ? this.dialogAnswers.shift() : true;
      default:
        if (cmd.startsWith('plugin:window|') || cmd.startsWith('plugin:app|')) return null;
        throw `FakeBackend: unhandled command ${cmd}`;
    }
  }

  private writeExportSlide(bytes: ArrayBuffer | Uint8Array, headers: Record<string, string>): void {
    const staged = this.stagedExports.get(headers['x-export-id']);
    if (!staged) throw 'This export was cancelled';
    const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
    staged.set(Number(headers['x-slide-position']), copy);
  }
}
