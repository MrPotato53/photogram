# Photogram — Optimization Audit

Scope: memory, image encoding/decoding, rendering, coordinate math, Rust backend usage, bundle size.
Method: read-only code review, plus measurements in a scratch copy of `src-tauri`
(`scratchpad/opt/tauri-copy`, its own target dir) and a scratch Vite build. No repo file was modified.

**What's already in good shape (checked, nothing to do):** undo snapshots share structure by
reference (`historyStore.createSnapshot`); a 64-entry LRU image cache; full-res swap queue with
off-thread `img.decode()`; an adaptive raster policy with a frame-budgeted re-cache queue; snap
lines computed once per drag, plus `guidesEqual`; debounced persistence; `rectHitFunc` with
`perfectDrawEnabled={false}`; thumbnails built in Rust with rayon; photos shown through the asset
protocol (`convertFileSrc`), not base64. The coordinate math (`coordinates.ts`,
`contentRotation.ts`, `findSnap`) is a few trig calls and an O(lines) scan per pointer move. That
is noise next to the React re-render costs listed in B7, so this pass proposes no coordinate-math
changes.

---

## A. SAFE OPTIMIZATIONS (behaviour-preserving, local)

### A1. Quality thumbnail: resize first, then apply EXIF rotation  ★ measured
`src-tauri/src/commands/utils/image_processing.rs:49-53` (`generate_thumbnail`)

Current: it rotates or flips the full-resolution raster, then runs Lanczos3. The fast path
(`generate_thumbnail_fast`) already does it the other way round.
```rust
let orientation = get_exif_orientation(source_path).unwrap_or(1);
let img = apply_exif_orientation(img, orientation);
let thumb = img.resize(THUMBNAIL_MAX_SIDE, THUMBNAIL_MAX_SIDE, FilterType::Lanczos3);
```
Patch:
```rust
// Resize first: the bounding box is square, so the resized size is the same
// either way, and rotating ~0.7MP is far cheaper than rotating the original.
let thumb = img.resize(THUMBNAIL_MAX_SIDE, THUMBNAIL_MAX_SIDE, FilterType::Lanczos3);
let orientation = get_exif_orientation(source_path).unwrap_or(1);
let thumb = apply_exif_orientation(thumb, orientation);
```
- **Gain (measured, 26MP Fuji JPEG, release build):** rotate90 then Lanczos3 took 476 ms; Lanczos3
  then rotate90 took 322 ms, about **150 ms (32%) saved for each portrait or EXIF-rotated photo**
  in the import quality pass, the `get_project` backfill and relink. It also skips a full-size
  (~75 MB) rotated buffer allocation per photo.
- **Equivalence:** `resize` fits the image inside a square 1024×1024 box, so the output size is
  symmetric under a 90° swap (measured: 683×1024 both ways). The pixels match within rounding:
  mean absolute difference 0.0000, max 1 LSB. Flips (orientations 2 and 4) are exact.

### A2. `get_project`: skip reading the source file when the thumbnail is already full size  ★ exact
`src-tauri/src/commands/projects.rs:113-120`

On every project open, and on the main thread, this reads the image header and EXIF of every
media **source** file. That is two file opens per item, and sources may sit on external drives.
The result can only matter when the thumbnail is small.
Patch:
```rust
let Some((tw, th)) = get_image_dimensions(&thumb_pb) else { continue };
// required <= THUMBNAIL_MAX_SIDE, so a thumbnail this big can never qualify.
if tw.max(th) + 64 >= THUMBNAIL_MAX_SIDE { continue; }
let source_pb = PathBuf::from(&media.file_path);
... (unchanged)
```
- **Equivalence (exact):** `required = min(THUMBNAIL_MAX_SIDE, source_largest) <= THUMBNAIL_MAX_SIDE`.
  If `tw.max(th) + 64 >= THUMBNAIL_MAX_SIDE`, then `tw.max(th) + 64 < required` is false whatever
  the source says, so the branch is dead. The early `continue` gives the same `regen_jobs`.
- **Gain:** on the user's data, 309 of 444 thumbnails are already at least 960 px, so **70% of
  the source reads on project open go away**. That is about 5 ms for each header read (measured,
  cold) plus an EXIF parse, all on the main thread (see B1). The 64-media project saves roughly
  45 opens of the original files.

### A3. Cut the `image` crate's default features  ★ measured
`src-tauri/Cargo.toml`: `image = "0.25"` pulls in `default-formats`, which includes the AVIF
*encoder* (`ravif` and `rav1e`), EXR, DDS, HDR, ICO, QOI, TGA, PNM and FF. The app never encodes
AVIF, and `is_image_file` accepts only png/jpg/jpeg/gif/webp/bmp/tiff/tif.
Patch:
```toml
image = { version = "0.25", default-features = false, features = ["rayon", "png", "jpeg", "gif", "webp", "bmp", "tiff"] }
```
- **Measured (scratch copy):** the dependency graph drops from 391 to 348 crates (`rav1e`,
  `ravif` and `exr` are gone). The release binary goes from **17.25 MB to 13.03 MB**. The baseline
  is the repo's existing Dec-13 release build, which is nearly the same code. Clean release builds
  are also faster, since rav1e is one of the heaviest crates in the tree. The scratch copy compiled
  cleanly, and the `thumbbench` example ran on it.
- **Equivalence:** every extension the app accepts keeps its decoder. Thumbnails are saved as
  `.jpg` (jpeg encoder kept) and project thumbnails as `.jpg`. AVIF *decoding* was never available,
  because it needs `avif-native`. The only theoretical difference is a file with an accepted
  extension that really contains EXR, QOI, TGA or similar, which would no longer decode.

### A4. Release profile (build config only)
Append to `src-tauri/Cargo.toml`:
```toml
[profile.release]
strip = true
lto = "thin"
codegen-units = 1
```
- **Measured:** `strip` alone takes the A3 binary from 13.03 MB to **10.43 MB**. LTO and
  codegen-units were not measured; they usually cut size a little more and speed up hot loops
  (resize, base64). Release builds get slower.
- **Equivalence:** compiler and linker settings only. Do **not** add `panic = "abort"`: the
  thumbnail worker threads rely on unwinding, because a panic in a spawned thread must not kill
  the app. Trade-off: stripped binaries give unsymbolicated crash backtraces.

### A5. Stable render callbacks passed to ExportModal / PreviewModal  ★ also fixes a UX glitch
`src/components/Editor/EditorLayout.tsx:256` and `:270`

Both get inline arrows, so every `EditorLayout` render passes a new function. EditorLayout
subscribes to the whole `project`, so it re-renders on any project change, including
`thumbnails-ready` merges from a background import. Both modals list the callback as an effect
dependency:
- `ExportModal` (lines 52-59) re-renders **every** slide thumbnail synchronously, each one a
  `stage.toDataURL` of the whole stage.
- `PreviewModal` (lines 55-86) restarts its progressive render **and resets the carousel to
  slide 0** (`setCurrentSlide(0)`). A background thumbnail event therefore throws the user back to
  slide 1 mid-preview.

Patch (near the existing refs):
```tsx
const renderSlideThumbnail = useCallback(
  (slideIndex: number) => renderSlideThumbnailRef.current?.(slideIndex) ?? null, []);
const renderSlideForPreview = useCallback(
  (slideIndex: number, targetWidth: number) =>
    renderSlideForPreviewRef.current?.(slideIndex, targetWidth) ?? null, []);
...
renderSlideForPreview={renderSlideForPreview}
renderSlideThumbnail={renderSlideThumbnail}
```
- **Equivalence:** both arrows already went through refs, so each call reaches the same function.
  Only the spurious effect re-runs disappear. Edits can't happen while these modals are open
  (they own the undo scope), so no thumbnail can go stale. Note this as a behaviour *fix* for the
  carousel reset.
- These hooks must sit above the early `return`s in EditorLayout (lines 132-148) to satisfy the
  rules of hooks. Put them next to `closePreview`.

### A6. Offscreen export renderer: skip drawing nodes outside the slide being rendered
`src/utils/offscreenSlideRenderer.ts:160-197`

Konva does no culling. `Container._drawChildren` (konva/lib/Container.js:231) draws every child.
So `render(slideIndex)` draws **every photo of every slide** for each slide, and with the
`'full'` source those are uncached multi-megapixel originals. A 10-slide, 40-photo export makes
400 full-resolution `drawImage` calls instead of about 40. First draws also force a decode of
every original at once, which pushes the WebKit memory peak up.

Patch sketch:
```ts
const drawn: { node: Konva.Node; rect: { x: number; y: number; width: number; height: number } }[] = [];
// after each content.add(node) (border rects, photo nodes/clip groups, placeholder groups):
//   drawn.push({ node, rect: node.getClientRect({ relativeTo: content }) });  // layer.x() === 0 here
...
render: (slideIndex, opts) => {
  layer.x(-slideIndex * slideWidth);
  const left = slideIndex * slideWidth, right = left + slideWidth;
  for (const { node, rect } of drawn) {
    // Non-strict comparisons keep edge-touching nodes (conservative).
    node.visible(rect.x <= right && rect.x + rect.width >= left && rect.y <= DESIGN_HEIGHT && rect.y + rect.height >= 0);
  }
  return stage.toDataURL({...unchanged});
}
```
- **Equivalence:** a node whose client rect doesn't meet the output rectangle adds no pixels to
  it. `getClientRect` is a conservative superset: it includes rotation, stroke, and for clip
  Groups the whole oversized rotated content. So nothing that touches the slide is ever hidden.
  Slide backgrounds are separate `Rect`s in `layer`, not in `drawn`, and stay as they are.
- **Gain:** draw work per slide drops from O(all photos) to O(photos on that slide). Originals
  are decoded slide by slide rather than all on the first slide. The size of the gain depends on
  how WebKit handles clipped `drawImage` (it may skip some of the work already), so measure it
  before claiming a number.

### A7. Live-stage capture (`useSlideExport.renderClean`): only re-raster nodes in the capture region
`src/hooks/canvas/useSlideExport.ts:80-87` and the `finally` block at 107-117

When the output density is above a node's cache density, it clears and later rebuilds the cache
of **every** cached node on the stage, for **every** slide captured. The Preview modal calls it
once per slide, so that is slides × photos synchronous `cache()` rebuilds. The ExportModal
thumbnails use ratio 0.25 and rarely trigger it.
Patch: also require overlap with the region.
```ts
const region = { x: regionX, y: regionY, width: regionWidth, height: regionHeight };
for (const node of cachedNodes) {
  const r = node.getClientRect(); // stage coords, same space as region
  const overlaps = r.x <= region.x + region.width && r.x + r.width >= region.x &&
                   r.y <= region.y + region.height && r.y + r.height >= region.y;
  if (!overlaps) continue;
  ... existing ratio test / clearCache ...
}
```
- **Equivalence:** a node outside the region contributes no pixels, so whether it draws from its
  cache or its source doesn't change the output. Its cache simply stays as it was.
- **Gain:** only applies when the preview or export density is above the canvas cache density
  (low canvas-resolution setting, or zoomed far out). When it applies, the work drops from
  O(slides × photos) to O(photos).

### A8. Small O(n·m) → O(n) lookups (pure data-structure swaps)
| Location | Current | Patch |
|---|---|---|
| `MediaPoolPanel.tsx:1022` | `isMediaInUse(media.id)` → `elements.some` per tile, per render. The panel re-renders on every project change, including per-frame crop and scrub updates | `const usedMediaIds = useMemo(() => new Set(project?.elements.map(e => e.mediaId).filter(Boolean)), [project?.elements])`, then `inUse={usedMediaIds.has(media.id)}` |
| `offscreenSlideRenderer.ts:50` `imagePathFor` | `mediaPool.find` per element | build a `Map` once in `loadImages` |
| `useSlideThumbnailPreload.ts:47` | `mediaPool?.find` per element | `Map` built inside the idle callback |
| `SlidesPanel.tsx:92` | `project?.mediaPool.find` per element per slide | `Map` via `useMemo` |
| `media.rs:48,71` | `existing_filenames: Vec<String>` + `.contains` | `HashSet<String>` |

Equivalence: identical results; only the lookup structure changes. Gains are small, in the
microsecond-to-millisecond range. They are worth doing because they sit on per-frame paths
(MediaPoolPanel) and export paths.

### A9. Dead code and unused dependencies
- `useSlideExport.renderSlideForExport` and the `onRenderSlideForExport` prop and effect
  (`CanvasArea.tsx:73,389-395`): EditorLayout never passes `onRenderSlideForExport`, because
  export goes through `exportRunner` and the offscreen renderer. Remove both.
- `package.json`: `react-router-dom` is never imported. `@tauri-apps/plugin-fs` (the JS package)
  is never imported either. The Rust plugin and its broad `fs:*` capabilities in
  `capabilities/default.json` are a separate attack-surface decision; see B12.
  Bundle impact is zero, because both are already tree-shaken out. This is install hygiene only.
- Doc mismatch: `image_processing.rs:39` and `:55` say "JPEG quality 85". `DynamicImage::save`
  uses `JpegEncoder::new`, which means **quality 75** (image-0.25.9 `encoder.rs:391-392`). Fix the
  comment, or switch to `JpegEncoder::new_with_quality(.., 85)` deliberately; that would change
  output, so it belongs in B.

---

## B. RISKIER / LARGER OPTIMIZATIONS (owner decision)

### B1. Every Tauri command except `sample_screen_color` runs on the macOS main thread  — HIGH value
Tauri 2 docs: *"Commands without the async keyword are executed on the main thread unless defined
with `#[tauri::command(async)]`."* All 24 other commands are plain `fn`. On macOS, WKWebView input
is delivered through the UI-process main thread, so a blocked main thread freezes scrolling and
clicks in the whole window. The heavy ones:
- `export_slides`: base64-decodes and writes every slide (can be hundreds of MB at 3×).
- `get_project`: header and EXIF reads of every thumbnail and source, then a JSON write.
- `get_all_projects`: fully parses every project JSON.
- `import_media_files`: header and EXIF per file, plus a project rewrite.
- `bulk_relink_media`: recursive directory walk and `stat` of every candidate. Can take seconds.
- `save_project_thumbnail`: base64 → JPEG decode → Lanczos3 → encode.
- `embed_element_asset`: `fs::copy` of a full original.
- **Fix:** `#[tauri::command(async)]` (or `spawn_blocking`) on the heavy commands.
- **Risk:** the main thread currently **serializes** every command for free. Going async allows
  concurrency:
  - `write_atomic` uses a fixed `<id>.json.tmp`, so two concurrent writes of the same project
    can interleave on the temp file.
  - Read-modify-write commands (`delete_media`, `relink_media`, `import_media_files`,
    `update_project`) could lose updates.
  - Two exports with the same project name can race in `find_available_filename` and overwrite
    each other.
  - Mitigation: one global (or per-project) `Mutex` around project-file mutations, and a unique
    temp-file name in `write_atomic`. Read-only `get_all_projects` and `check_media_exists` are
    the safest first candidates.
- **Effort:** small to medium.

### B2. Export encoding and IPC path
Today: `stage.toDataURL` encodes PNG or JPEG **synchronously on the JS main thread**, adds 33%
base64, keeps **all slides in memory** at once (`renderAll`), then sends them as one JSON
`Vec<String>` IPC payload. Rust base64-decodes them on the main thread (B1).
Proposal: `layer.toCanvas()` → `canvas.toBlob()` (async encode) → `Uint8Array` → raw-body invoke
(`tauri::ipc::Request`, `InvokeBody::Raw`), one slide per call into a staging folder, with a final
"commit" call that renames into the output.
- **Gain:** no base64 in either direction. Peak memory drops from O(all slides) to O(1 slide).
  The encode moves off the main thread, and the UI no longer freezes on "saving".
- **Equivalence:** WebKit uses the same encoder for `toBlob` and `toDataURL` with the same quality
  argument, so the bytes should be identical; verify by diffing one export. Keep the current
  rule that cancel takes effect only before the files are written, by staging and committing at
  the end.
- **Risk / effort:** medium (new command shape, staging cleanup).
- Smaller sibling: `save_project_thumbnail` JPEG-encodes in JS at 480 px, then decodes, Lanczos3
  resizes to 400 px and re-encodes at q75 in Rust. That is two lossy generations plus a needless
  decode. Rendering at the final size and sending raw bytes removes the Rust-side work. The output
  pixels change slightly.

### B3. Thumbnail pipeline: one decode per photo, cheaper resampling  ★ measured
Measured on a 26MP JPEG: full decode **279 ms**, Lanczos3 to 1024 px **319 ms**, fast-pass
`thumbnail(256)` 41 ms.
- **Double decode:** the import fast pass and quality pass each call `image::open`, so about
  280 ms per photo is wasted. Option: build both outputs from one decode, fast one first, holding
  one decoded image per rayon worker. The catch: fast thumbnails for the *whole batch* would no
  longer all land before any quality pass starts. Today's two-phase ordering is a deliberate UX
  choice in CODE_REVIEW.md.
- **Pre-shrink:** `img.thumbnail(2048, 2048)` before Lanczos3 measured **238 ms vs 319 ms
  (−25%)**. Output differs by a mean of 0.42/255 (max 21 on edges). Visually equivalent, but not
  bit-identical.
- **DCT-domain downscale** (decode JPEGs at 1/2, 1/4 or 1/8 scale with a decoder that supports
  it, e.g. `jpeg-decoder`'s `scale`, or macOS ImageIO `CGImageSourceCreateThumbnailAtIndex`):
  likely cuts decode by several times for thumbnails. Needs a new dependency, and the output
  changes slightly.

### B4. Canvas display proxies (memory)
The canvas swaps in the **full-resolution original** for every photo (`useCanvasImages`, through
`assetPath`). A 24-26MP photo is about 100 MB decoded RGBA, and WebKit keeps it while drawn or
cached. The raster cache bounds *draw* cost but not source memory.
- **Proposal:** Rust generates a display proxy per media (for example longest side 4096, or tied
  to the raster policy's ceiling). The canvas uses proxies; export keeps using originals.
- **Gain:** about 2-6× less decoded memory per photo. Faster first draw and faster project
  switch-back.
- **Risk:** at very high zoom with the "Full" canvas-resolution setting, the canvas would show
  proxy detail instead of native detail. `photoRasterInfo.nativeRatio` would have to use the
  original's dimensions (from the media record) for the ceiling to stay meaningful.
- **Effort:** medium to high.

### B5. Same media in several elements is decoded several times
Each placed photo gets its own `assets/<project>/<uuid>.<ext>` copy (`embed_element_asset`), and
`imageCache` is keyed by URL, so three elements from one media mean three decodes and three
resident bitmaps. Duplicating a slide doubles them.
- **Options:** key the canvas image by media (load `media.filePath` when it still exists and its
  size matches `file_size`, and fall back to `assetPath`), or make asset copies content-addressed
  (`assets/<project>/<media-id or hash>.<ext>`) so elements share one file and one URL.
- **Risk:** the export, canvas and thumbnail source-selection rules must change together
  (`imagePathFor`, `useCanvasImages`, `projectImageUrls`). Asset-retention bookkeeping assumes one
  file per element.
- **Effort:** medium.

### B6. Asset files leak: 5.36 GB of unreferenced copies on this machine  ★ measured, likely a bug
From `scratchpad/opt/assets_audit.py` (read-only scan of
`~/Library/Application Support/com.photogram.app`):
- `assets/` holds **484 files, 7.82 GB**, of which **332 files (5.36 GB) are referenced by no
  project's elements**. There are no asset folders for deleted projects.
- 3 referenced copies are byte-identical duplicates (0.05 GB).
- A `media/` folder (293 MB) exists that no current Rust path refers to; it looks like a legacy
  layout.
- **Root cause:** `historyStore.clear()` calls `clearPendingDeletions(false)`, whose comment says
  "files stay on disk until project closes". Nothing deletes them when a project closes or the
  app quits. Every asset soft-deleted within the last 50 undo steps (replace, delete, fill-over,
  undone drops) is orphaned for good.
- **Fix options:**
  - On a *fresh* load from disk (no parked session, so no undo stack can reach old assets), delete
    files in `assets/<id>/` that no element references.
  - Or flush `pendingDeletions` when a project is unloaded (`projectSessions.unload`) and at
    startup.
- **Must also respect:** in-flight exports and thumbnail renders (they hold project snapshots and
  go through `acquireProjectHold`), clipboard contents that reference another project's
  `assetPath`, and parked sessions.
- **Caveat:** on macOS, Rust's `fs::copy` clones files on APFS (`fclonefileat`), so `du` may
  overstate the physical space used when the originals sit on the same volume. The space is
  reclaimed once the originals are deleted, or right away if they're on another volume.
- **Risk:** it deletes files, so owner sign-off is needed. **Effort:** small to medium.

### B7. Editor re-renders on every per-frame project update (rendering)
These paths call `setProjectSilent` **every frame**:
- crop-mode pan (`CropOverlay.tsx:1401-1411` `onDragMove` → `handleCropElementDrag` →
  `updateElementLocal`)
- option+wheel crop zoom (`:843`)
- EditBar live scrubs (`EditBar.tsx:371`)
- live border edits (`elementActions.ts:123`)

Each of those frames re-renders EditorLayout, the 2,369-line `CanvasArea`, SlidesPanel and every
`SlidePreview`, MediaPoolPanel and LayersPanel.

Two places where memoization currently has no effect:
- **`CanvasElementRenderer` memo:** `handleDragMove`, `handleDragStart`, `handleDragEnd` and
  `handleTransformEnd` in `CanvasArea` list `elementMap` or `elements` (and `project`) as
  dependencies (`CanvasArea.tsx:997, 1061, 1314, 1376`). Every project change makes new handlers,
  so **every element re-renders on every edit**. Fix: read `elementMap`, `elements` and `project`
  from refs updated at render time (the same `elementsRef` pattern already used in
  `handleDragMove`) so the handlers are stable.
- **`SlidePreview`:** not memoized, takes the whole `elements` array plus inline callbacks, and
  subscribes to `project` itself (`SlidesPanel.tsx:55`, though it only uses `mediaPool`). Up to 20
  Konva Stages redraw every frame, and the inline `clipFunc` defeats prop diffing. The 3-second
  `renderVersion` "debounce" (`:343-358`) throttles nothing: it only re-runs image loading.
- **Fix:**
  - Select `s.project?.mediaPool` instead of the whole project.
  - Wrap `SlidePreview` in `memo` with a comparator that checks the slide's own element objects
    by identity. This is safe because project state is immutable.
  - Pass index-taking stable handlers.
- **Gain:** large on projects with many elements or slides during crop, scrub and border drags.
- **Risk:** medium. It touches the biggest, most stateful handlers and could cause stale-closure
  bugs if a dependency is missed. A larger alternative: keep crop-session geometry in local state
  or refs and commit to the store only on end, as the element drag already does.

### B8. No viewport culling on the live canvas
The Stage is viewport-sized, but Konva draws every node on every `batchDraw`, including photos on
off-screen slides. Cached nodes make each draw a blit, but it is still O(all photos) per frame
during pans, drags and transforms. Option: toggle `visible` (or `listening` plus `visible`) for
nodes outside `stageWindow`, with a margin, on scroll or zoom settle. This must not interfere with
drag, the Transformer or auto-scroll. Risk: medium.

### B9. `get_all_projects` parses each full project
Deserializing into a summary struct (`slides: Vec<serde::de::IgnoredAny>`, no elements or media)
avoids building every element. Behaviour change: today a project with a malformed element is
skipped from the list; with the summary parse it would be listed but fail to open. Low risk,
small effort. Pair it with B1 (async).

### B10. `rename_project` = `get_project` + `update_project`
That is two full writes, the whole thumbnail-and-source header scan, and possibly spawned regen
threads, all for a rename. A direct read-modify-write is cheaper but would stop bumping
`accessedAt`, which drives the "recent" sort. That is a behaviour difference the owner should
decide on.

### B11. Bundle size (low priority for a local desktop app)
Scratch build: **792 KB minified / 236 KB gzip**, single chunk. esbuild breakdown
(`scratchpad/opt/bundle-breakdown.txt`): app source 323 KB, konva 189 KB, react-dom 128 KB,
react-reconciler 90 KB, @tauri-apps/api 20 KB.
- Loading from local disk means the payoff is parse time only (about 10 ms or less).
- Possible: `react-konva/lib/ReactKonvaCore` + `konva/lib/Core` + only the shapes used (Rect,
  Image, Group, Transformer, Line, Text, Circle…), perhaps −60 to −100 KB (unmeasured).
- Lazy-loading the modals (Export, Preview, Shortcuts, Templates management) is not worth it.
- `uuid` could become `crypto.randomUUID()` (1 KB).

### B12. Broad fs capability with no JS consumer (security more than perf)
`tauri_plugin_fs` is initialized with `fs:allow-read/write/remove/...` and `$HOME/**`
asset-protocol scope, but no frontend code imports `@tauri-apps/plugin-fs`. Removing the plugin
and its capabilities shrinks the binary and the attack surface. Confirm nothing invokes
`plugin:fs|*` through raw `invoke` strings (grep found none).

### Not worth it (checked)
- **Compact instead of pretty project JSON:** only 20% smaller on the user's data (391 KB → 313 KB
  across 18 projects), and it costs on-disk readability.
- **Code-splitting:** see B11.

---

## C. MEASUREMENTS / EVIDENCE

| What | Result | How |
|---|---|---|
| JS bundle | 791.92 KB min / 235.95 KB gzip, 1 chunk (Vite warns above 500 KB) | `npx vite build --outDir scratchpad/opt/dist` |
| Bundle composition | src 322.8, konva 188.8, react-dom 127.8, react-reconciler 89.8, @tauri-apps/api 20.2 KB | esbuild metafile → `scratchpad/opt/bundle-breakdown.txt` |
| Unused JS deps | `react-router-dom`, `@tauri-apps/plugin-fs`: 0 bytes bundled, 0 imports | grep and metafile |
| Rust deps | 391 → 348 crates after A3 (rav1e, ravif, exr removed) | `cargo tree -e normal` in scratch copy |
| Release binary | 17.25 MB (repo, Dec 13) → 13.03 MB (A3) → 10.43 MB (A3 + strip) | scratch `cargo build --release`, `strip` |
| Header-only dimension read | 5.1 ms (cold) | `examples/thumbbench.rs` |
| Full decode, 26MP JPEG | 279 ms | same |
| rotate90 of full raster | 154 ms | same |
| Quality pass, current order (rotate → Lanczos3) | 476 ms | same |
| Quality pass, A1 order (Lanczos3 → rotate) | 322 ms, max diff 1 LSB, same dims | same |
| Lanczos3 full → 1024 | 319 ms; with `thumbnail(2048)` pre-shrink 238 ms (mean diff 0.42) | same |
| Fast pass `thumbnail(256)` | 41 ms | same |
| `get_project` source reads skippable by A2 | 309 / 444 thumbnails already ≥ 960 px | `scratchpad/opt/thumbs.py` (sips) |
| Asset storage | 484 files / 7.82 GB; **332 unreferenced / 5.36 GB**; 3 byte-identical dups | `scratchpad/opt/assets_audit.py` |
| Project JSON | 18 projects, 391 KB pretty → 313 KB compact | python |
| Main-thread commands | 24 of 25 commands are sync `fn` (only `sample_screen_color` is async) | grep `src-tauri/src/commands` + Tauri 2 docs |
| Konva culling | none: `Container._drawChildren` draws all children; `Stage._toKonvaCanvas` draws whole layers | `node_modules/konva/lib/Container.js:231`, `Stage.js:212-236` |

Every scratch artifact is under
`/private/tmp/claude-501/-Users-williamhe-Desktop-stuff-Coding-photogram/80862b87-58c2-457d-8911-05b6b8974a3f/scratchpad/opt/`.
That folder holds `tauri-copy/` (modified Cargo.toml plus `examples/thumbbench.rs`), `dist/`,
`assets_audit.py`, `thumbs.py`, `bundle-breakdown.txt`, `release-build.log` and `pg-stripped`.
