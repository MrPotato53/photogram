/**
 * Image types the app imports. The one list for every picker and drop
 * filter; the backend's `is_image_file` (Rust) must match it, or a file
 * accepted here imports nothing there, with no error shown.
 *
 * TIFF is deliberately absent: TIFFs are often 100 MB+ (16-bit,
 * uncompressed) and slow to load, and every placed copy fills the disk.
 * Export them to JPEG or PNG first.
 */
export const IMAGE_EXTENSIONS: readonly string[] = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'];

/** For Tauri file dialogs. */
export const IMAGE_FILE_FILTER = { name: 'Images', extensions: [...IMAGE_EXTENSIONS] };

/** True when the path's extension is one the app imports. */
export function isImagePath(path: string): boolean {
  const dot = path.lastIndexOf('.');
  return dot !== -1 && IMAGE_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
}
