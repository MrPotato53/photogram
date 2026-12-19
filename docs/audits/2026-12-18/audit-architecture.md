# Photogram — Architecture / Code-Quality Audit

Read-only audit. Baseline: `npm run check` is green (tsc clean, 9 validate scripts, 122 checks). No ESLint is configured, even though the code has 8 `eslint-disable` comments. `ts-prune` output: `scratchpad/arch/tsprune.txt`. knip would not run on Node 21.

Every "unused" claim below was checked by grepping `src/` and `scripts/`. The validate scripts import modules directly, so a symbol they use counts as used (for example `unionBounds` and `isWindowInsideRotatedImage` are kept).

---

## A. SAFE CLEANUPS (no behaviour change, local)

### A1. Dead code — nothing in src/ or scripts/ references these

| # | Location | What | Patch |
|---|---|---|---|
| 1 | `src/services/assetRetention.ts:39,46,129` | `isAssetSoftDeleted`, `getPendingDeletions`, `pruneOrphanedAssets` | delete |
| 2 | `src/services/projectPersistence.ts:43` | `hasPendingPersist` | delete |
| 3 | `src/services/tauri.ts:50` | `deleteMedia` (TS wrapper) | delete |
| 4 | `src-tauri/src/commands/media.rs:259-292` + `lib.rs` import/`generate_handler!` entry | Rust command `delete_media`. The frontend removes media through `updateProject` | delete both (Rust side is optional; it is harmless) |
| 5 | `src/types/index.ts:168` | `SortOption` | delete |
| 6 | `src/utils/coordinates.ts:16-151` | `screenToDesign`, `designToScreen`, `canvasToScreen`, `screenToCanvas`, `canvasToDesign`, `designToCanvas`, `calculateScale`. None are imported; the real conversions are inlined elsewhere (see B6) | delete; keep `Bounds`, `isPointInRotatedRect`, `getRotatedBounds` |
| 7 | `src/utils/imageCache.ts:77,85` | `isPreloading`, `clearImageCache`. projectStore's comment says the blanket clear was retired | delete |
| 8 | `src/utils/slideUtils.ts:78` | `toGlobalX` | delete |
| 9 | `src/components/Editor/index.ts`, `src/components/Editor/panels/index.ts` | Barrels nobody imports from | delete files |
| 10 | `src/stores/projectStore.ts:18,62-72` | `refreshProject` | delete |
| 11 | `src/stores/cropStore.ts:46-47,165-169` | `canUndoCropRect`, `canRedoCropRect` (useEditorHistory reads state directly) | delete |
| 12 | `src/stores/historyStore.ts` | `setConfig`, `_setUndoRedoInProgress` (never called); `HistoryConfig.hotTierSize` (never read) | delete |
| 13 | `src/types/history.ts:82` vs `src/stores/historyStore.ts:75` | `DEFAULT_HISTORY_CONFIG` duplicates the private `DEFAULT_CONFIG`; the exported one is unused | delete `DEFAULT_CONFIG`, import `DEFAULT_HISTORY_CONFIG` |
| 14 | `CanvasArea.tsx:73,101,391-395` + `hooks/canvas/useSlideExport.ts:123-132,154` | `onRenderSlideForExport` prop, its effect, and `renderSlideForExport`. EditorLayout never passes the prop; export moved to `offscreenSlideRenderer` | delete |
| 15 | `src/types/index.ts:34` | `Element.spanFrames`, never read or written (Rust `span_frames` too) | delete from TS. Keep the Rust field with `#[serde(default)]` so old files still load |
| 16 | `types/history.ts` `DeletedAssetInfo.deletedAt` / `historyEntryId` | Written in 2 places, never read (cleanup is done by reachability) | delete, or leave for B12 |

### A2. Stale or misleading comments (`CanvasArea.tsx`)
- `:862` "Handle drag with snapping - THROTTLED to reduce CPU usage". The throttle was removed (CODE_REVIEW perf #1). Reword.
- `:574`, `:782-785`, `:828`, `:860` are breadcrumbs ("Removed: This effect was conflicting…", "Zoom logic is handled by…", "File drop … handled by hooks", "Auto-scroll logic is handled…"). Delete.
- `:35` and `:52`: `const MIN_TRANSFORM_SIZE` and `const shortcutHint` sit between import statements. Move them below the imports.
- `CODE_REVIEW.md` "Remaining candidates" #2 (getWorldCenter/solvePositionForCenter) is already done (`utils/elementGeometry.ts`, used by EditBar and elementActions). Mark it done.
- `CONTEXT.md` and `PROJECT_STRUCTURE.md` are badly stale: "Konva (planned)", directory trees that don't exist, "Not started: snapping/templates/export". Either rewrite them or mark them historical. `src-tauri/CODE_REVIEW.md` is a second review log; merge it into the root one.

### A3. Trivial dedupes into helpers that already exist
1. **`slideStore.ts:195-207`**: `removeSlide` builds `trackDeletedAsset({... entries[currentIndex] ...})` by hand. That is exactly what `historyStore.trackOrphanedAsset(path, mediaId)` was written to replace, and this site was missed.
   ```ts
   for (const el of removedElements) if (el.assetPath) useHistoryStore.getState().trackOrphanedAsset(el.assetPath, el.mediaId);
   ```
2. **`mediaStore.ts` `applyThumbnailUpdates`** repeats `utils/projectMerge.withThumbnailPaths` line for line.
   ```ts
   const next = withThumbnailPaths(project, updates);
   if (next !== project) useProjectStore.getState().setProjectSilent(next);
   ```
3. **`assetRetention.ts:92`** calls `invoke('delete_element_asset', …)` raw. Use `deleteElementAsset` from `services/tauri.ts:111`; that wrapper is otherwise unused. This is the only raw `invoke` outside tauri.ts.
4. **`preferencesStore.ts`**: a `persist(newPrefs)` helper exists at line 20, but 10 setters (setTheme … setCustomAspectRatios, lines ~136-250) each repeat `set({preferences}); try { await savePreferences } catch { console.error }`. Replace each body with `await persist(newPrefs)`. For setTheme, call `applyTheme(theme)` first. About 60 lines go.
5. **`CanvasArea.tsx`** has 12 copies of `setContextMenu({ ...contextMenu, isOpen: false })`. The functional `closeContextMenu()` (~line 1541) already exists; use it.
6. **`CanvasArea.tsx:1874`**: `croppingFullBounds` re-derives `element.width / (cropWidth ?? 1)`. That is the last copy of the pattern photoFraming was created to own. Use `getFullImageRect(croppingElement)` and take `{width, height}`.
7. **`CanvasArea.tsx:1820-1827`**: both branches of `'lastCropRatio' in (element || {})` reduce to `setCropAspectRatio(element?.lastCropRatio ?? null); setShowCustomRatio(false);`.
8. **`CanvasArea.tsx:1156+1162` and `1206+1214`**: `setProjectSilent(p) … pushState(p, ctx)` is exactly `projectStore.setProject(p, ctx)`. Use it; the `pushState` and `setProjectSilent` selectors can then go.
9. **Hardcoded `24` = `CANVAS_SIDE_MARGIN`** at `CanvasArea.tsx:754, 1727`, `useCanvasMediaDrop.ts:124`, `useCanvasFileDrop.ts:105`. Also `48` (= 2×24) and `viewPadding = 24` in the slide-scroll effect (~line 798). Move `CANVAS_SIDE_MARGIN` into `constants/canvasLayout.ts` and import it.
10. **`MAX_SLIDES = 20`** is defined in `CanvasArea.tsx:78`, `SlidesPanel.tsx:19`, and as a literal in `slideStore.ts:64,96,287`. Make it one exported constant.
11. **`nextZIndex(elements)`**: `Math.max(...elements.map(e => e.zIndex))` appears at `slideStore.ts:100,310`, `elementStore.ts:379,447`, `useCanvasMediaDrop.ts:300,391`, `useCanvasFileDrop.ts:135`. Note: CanvasArea's own `maxZIndex` memo starts at **0**, everyone else starts at **-1**. That only matters if zIndex can go negative (it cannot today: reorder rebuilds it as 0..n-1), so unifying on -1 is safe.

### A4. Type tightening (compiles, no runtime change)
- `CanvasArea.tsx:506`: `{ capture: true } as any` becomes `true` (`removeEventListener` matches on the capture flag).
- `hooks/crop/useCropEdgeHandles.ts:18-19`: `any[]` becomes `Guide[]`.
- `CanvasElementRenderer.tsx:20-21`: `KonvaEventObject<any>` becomes `KonvaEventObject<DragEvent>`. `CropOverlayHandles.tsx:19,21`: `<any>` becomes `<DragEvent>`.
- The `interface CropRect {x,y,width,height}` is declared 5 times (`cropStore.ts:5`, `CropOverlayHandles.tsx:4`, `useCropEdgeHandles.ts:4`, `useCropRect.ts:9`, `useCropSnapping.ts:7`). There are about 18 more inline `{ x: number; y: number; width: number; height: number }` literals, 6 of them in CanvasArea (fill/replace/swap preview state and refs). Use `Bounds` from `utils/coordinates.ts`.

---

## B. MEDIUM REFACTORS / DEBATABLE (for owner review)

### B1. Stale-capture race in pessimistic store actions — HIGH
**Problem.** `elementStore.addElement/removeElement/reorderElements/pasteElements/duplicateSelectedElement`, all five `slideStore` actions and `mediaStore.removeMedia/removeSelectedMedia` share one pattern. They read `project` before `await embedElementAsset(...)` and `await updateProject(...)`, then `setProject(savedProject)`. Anything that lands in memory during the await is overwritten:
- a `thumbnails-ready` silent merge (the tile goes back to the placeholder; the same class of bug `preserveLiveThumbnails` fixes elsewhere),
- a debounced `updateElement`,
- a second quick action.

Paste and duplicate-slide embed assets one by one, so their window is longest. The pattern also makes every add, delete and paste wait on a full pretty-printed JSON round trip before the UI updates. `updateElement` is the only optimistic path.

**Proposal.** Make all of these optimistic: compute from the latest state, `setProject(p, ctx)`, then persist through one `persistProject({immediate})`. This is CODE_REVIEW candidate #1. Do the slow work (asset embeds) first, then re-read the store and apply the change to the current state, as `importMedia` already does.

**Risk.** Medium. It changes the failure semantics: today a failed save means nothing happens; afterwards the memory and disk copies diverge. That needs B8 (an error channel) or a rollback.

### B2. The backend writes the project file in several places with no lock — HIGH
- `media.rs:109-118` (import), `:224-245` (thumbnail coalescing writer thread), `:368-378` and `:673-681` (relink regeneration), and `projects.rs:157-168` (get_project heal/regen thread) all do read-JSON → modify → `write_atomic`, unsynchronised.
- Meanwhile the frontend writes the whole document (`update_project`) whenever it likes.
- These are lost updates: whichever write lands last wins on disk.
- `relink_media` / `bulk_relink_media` return the **disk** project, and `MediaPoolPanel.tsx:696,719` installs it wholesale with `setProject`. Any edit still waiting in the 500 ms debounce is dropped from memory, and the next flush persists that loss.
- Relink also pushes no history entry, but snapshots hold `mediaPool` by reference. So relinking and then undoing any earlier-recorded edit restores the pre-relink `filePath`, writes it to disk, and the photo shows as missing again.

**Proposal.**
1. Short term: add a per-project `Mutex` (a `tauri::State<HashMap<id, Mutex<()>>>`) around every read-modify-write in Rust.
2. For relink, merge only the changed `mediaPool` entries into the live project (as `importMedia` does) and push a `media/update` history entry.
3. Long term (C2): one writer.

**Risk.** Low for the lock, medium for the relink merge.

### B3. Inconsistent history granularity
- **Multi-file Finder drop onto the canvas** (`useCanvasFileDrop.ts:~120-185`) creates one history entry for the import plus one per `addElement`. Dropping 5 files takes 6 undos, and undoing halfway leaves orphaned media.
- **Every `updateElement` is labelled `source: 'transform'`** (`elementStore.ts:146`), so it is debounced for 300 ms. Discrete commands (flip, reset crop, border, centre, crop confirm, fill) that happen within 300 ms of another update merge into one step, and every label reads "Update element".
- **Proposal.** Add an `addElements(elements[], ctx)` batch action. Give `updateElement` an optional `ctx` with a `debounce` flag that only drag/nudge/scrub set.
- **Risk.** Low.

### B4. Keyboard handling is spread out
- There are about 20 `window`/`document` keydown listeners.
- `useCanvasKeyboard.ts` hardcodes copy, paste, duplicate, layer order, slide navigation and Tab. The registry (`utils/keyboardShortcuts/registry.ts:85-107`) lists the same bindings as `customizable:false`. So there are two sources of truth, and menu hints (`CanvasArea shortcutHint`) read the registry while behaviour reads the hook.
- The "is the target a text field?" guard is copied 5 times (`useUndoShortcuts.ts` has `isTextEntry`, which handles contentEditable; `CanvasArea.tsx:477`, `useEditorShortcuts.ts:34`, `useCanvasKeyboard.ts:61`, `SlidesPanel.tsx:474` and `HomePage.tsx:49` do not).
- Modifier latches are hand-rolled three ways. CanvasArea's Shift/Alt latch has a blur reset (`:600-640`). **CropOverlay's Shift latch (`:169-180`) does not**, so Shift can stay stuck after Cmd-Tab. `useCanvasFillMode` has its own.
- **Proposal.**
  - Export `isTextEntry` from one place.
  - Write `useHeldKey(key, {resetOnBlur})`.
  - Route `useCanvasKeyboard` through `shortcutsStore.matchEvent` the way undo already does.
- **Risk.** Low to medium. Behaviour should stay the same, but test key repeat and modifier edge cases.

### B5. Logic that diverged in CanvasArea (the duplication has already produced a bug)
- "Select the slide under an element" (`getRotatedBounds` → `getSlideIndexFromCenter` → range check → `setCurrentSlide`) is written out 4 times: `handleElementClick`, `handleDragStart`, the fill branch of `handleDragEnd`, and the end of `handleDragEnd`.
- The **5th copy**, the focus-request effect (`:1708`), uses `getSlideIndexFromCenter(element.x, element.width)`. That ignores rotation, and its centring math (`:1727`) uses the unrotated centre plus a hardcoded 24. For rotated elements, layers-panel double-click picks the wrong slide and scrolls to the wrong point.
- Other repeats:
  - The block that clears drop previews: drag cancel and `handleDragEnd`.
  - The "visible-box snap" block with the magic threshold `10`: `handleDragMove` and `handleDragEnd`.
  - The preview diff-and-set block: 3 times in `handleDragMove`.
  - The crop-original restore: `onRestoreCropState` and `handleCropCancel`.
- **Proposal.** Extract `slideIndexUnder(el)`, `clearDropPreviews()`, `snapVisibleBox(...)`, `restoreCropOriginal()`, and a `SNAP_THRESHOLD_PX` constant.
- **Risk.** Low.

### B6. Client→design coordinate conversion is inlined 4 ways
- The paste-at-viewport-centre math (`CanvasArea.tsx:718-772`), the focus centring (`:1716-1734`), `useCanvasMediaDrop.screenToDesign` (`:119`) and `useCanvasFileDrop` (`:103-115`) each compute `(client − stageRect.left − 24) / (scale*zoom)`.
- Meanwhile `utils/coordinates.ts` ships 7 unused converters (A1-6) and `canvasViewport.getDesignPointer` exists for Konva events.
- **Proposal.** Add one `clientToDesign(clientX, clientY, stageContainerEl, scale*zoom)` in `canvasViewport.ts`, unit-tested in `validate-viewport`.

### B7. `slideStore.duplicateSlide` uses a different notion of slide membership
- It selects elements with an axis-aligned overlap test (`elementRight > slideLeft && elementLeft < slideRight`).
- Remove and reorder use `getHomeSlideIndex` (rotated centre).
- So an element homed on slide N-1 that overhangs into N gets copied, and the copy lands on N+1.
- Rotation is ignored too.
- Decide which rule is intended: copy by home slide, or copy everything visible.

### B8. No user-facing error channel
- About 60 `catch` blocks only `console.error`. Every store action, persist failure, relink failure and file-dialog failure is silent.
- A failed debounced persist (`projectPersistence.ts:37`) means memory and disk disagree with no sign. Reopening the project loses edits.
- The only surfaced errors are export (taskStore/TaskTray) and the relink summary toast.
- **Proposal.** A small `notify.error(msg)` store and toast host, plus a `withErrorToast(fn, msg)` wrapper for store actions. Also keep the project dirty and retry persistence on failure.

### B9. UI scaffolding that should be shared
- **Modals.** `PreviewModal`, `MediaPreviewModal`, `TemplatePickerModal` and `TemplatesManagementModal` each hand-roll overlay, Esc and click-outside. `common/Modal.tsx` exists but has a fixed header and padding. Add a headless `ModalShell` (overlay, Esc, focus trap, scroll lock) and build `Modal` on it.
- **Context menus.** `MediaPoolPanel.tsx:161-292` defines its own two (`MediaContextMenu`, `EmptyAreaContextMenu`) instead of `common/ContextMenu`. Users notice: no Esc, no viewport clamping, z-index 150 vs 50.
- **Docked panels.** `DockedLayersPanel` and `DockedMediaPanel` are about 95% identical (diff: side, min/max width, store key, resize direction). Make one `DockedPanel {panelKey, side, title, minWidth, maxWidth}`.
- **Drag lifecycles.** Hand-rolled mousedown→window mousemove/mouseup appears in 11 components. `hooks/useScrubDrag.ts` is close to a general `usePointerDrag`.
- **Risk.** Low to medium (visual parity checks needed).

### B10. Supported image formats are listed 5 times and have drifted
- `NewProjectModal.tsx:188` (no bmp/tiff)
- `MediaPoolPanel.tsx:551` and `:800` (no tiff)
- `MediaPoolPanel.tsx:770` and `useCanvasFileDrop.ts:97` (with tiff)
- Rust `image_processing.rs:119` (with tiff)

So TIFF can be dragged in but not picked in a dialog. One `IMAGE_EXTENSIONS` constant would make them consistent; note that this changes what the dialogs accept.

### B11. Drift between the Rust and TS models
- **`Project.templates`**: Rust requires it (no `#[serde(default)]`); TS never reads it. Templates live in `templates.json`. Add the serde default first, then drop it from TS.
- **`Element.scale`** is always 1 and never rendered (already in CODE_REVIEW Arch #5). **`Element.locked`** is read in 4 places but nothing can set it, and the layers panel draws a lock icon that can never appear. Either finish the feature or remove both fields (keep the Rust fields with defaults).
- **`TemplateElement`** (Rust) has no `last_crop_ratio`, but TS `Template.elements` (`Omit<Element,'mediaId'|'assetPath'>`) includes `lastCropRatio`, so it is silently dropped on save.
- **`AspectRatio.width/height`** are `u32` in Rust and `number` in TS. A fractional custom ratio would make `create_project` fail deserialization. Check that NewProjectModal enforces integers.
- **The `Element` constructor literal** (`id,type,x,y,w,h,rotation:0,scale:1,locked:false,zIndex`) is repeated in 6 places (CanvasArea `handleCreateFrame` and `handleAddFrame`, useCanvasMediaDrop ×2, useCanvasFileDrop, templateSlide). A `createElement(partial)` factory would mean the next field (or removing `scale`) is a one-line change.

### B12. Asset retention has two sources of truth
- `assetRetention.ts` keeps module-level `pendingDeletions`/`softDeletedAssets` and a global `currentProjectId`.
- `historyStore.deletedAssets` mirrors them, and `importSession` re-syncs them by hand.
- Assets of elements **added** on a redo branch that later gets truncated never enter `deletedAssets`, so they are never cleaned up. That leak only grows. (CODE_REVIEW Arch #7 covers the reverse case.)
- **Proposal.** Derive cleanup purely from reachability: "assets in pruned or truncated entries that are not in remaining entries or the live project". Delete the dual tracking. It is easy to test in `validate-undo`.

### B13. Crop-mode plumbing
- `useCropRect` takes `existingCropX/Y/W/H` and `elementCropX/Y/Width/Height`, and CropOverlay passes the same values to both (`CropOverlay.tsx:128-143`).
- `CropHistoryEntry` flattens a `CropWindow` into 4 fields, and the entry is built in about 8 places.
- CropOverlay recomputes `fullBoundsX/Y` (`:126-127`) instead of calling `getFullImageRect`.
- **Proposal.** `CropHistoryEntry {cropRect: Bounds, elementPos, crop: CropWindow, contentRotation}` and one `makeEntry()`.

### B14. Tooling
- Add ESLint with `react-hooks/exhaustive-deps`. The 8 `eslint-disable` comments currently suppress a linter that doesn't exist, and many `useCallback` dep lists are hand-maintained and stale. Example: `handleDragEnd` lists `updateProject`, `snapSettings`, `totalDesignWidth`, `elements` and `designSize.height` without using them, so it re-creates the callback for every element change.
- Add `cargo clippy` / `cargo test`. There are 0 Rust tests.

### B15. To pass to the functional-audit agent (not verified in depth)
- `CanvasArea.handleTransform` (`:1378`) snaps the axis-aligned `node.x/y/w/h` box and ignores rotation. Drag snapping uses the rotated visible box. Resize snapping on rotated elements will align an invisible box.
- `useSlideExport` (thumbnails and preview) renders from the live, viewport-windowed Stage with adaptive raster caches, while export and project thumbnails use `offscreenSlideRenderer`. Two render paths can disagree; slides scrolled off screen may preview at low raster resolution.

---

## C. MAJOR REWORKS (later)

### C1. Decompose `CanvasArea.tsx` (2369 lines, about 25 store selectors, 15 effects)
Target is a shell of about 400 lines plus focused hooks and components:
1. `useCanvasPan` — the space/middle-mouse pan effect, `:413-514`, about 100 lines. Fully self-contained.
2. `useCanvasLayout` — canvasSize ResizeObserver, scale, slide-scroll-into-view, focus-request centring.
3. `useElementDragController` — handleDragStart/Move/End, the cancel gesture, previews, snap lines, and the swap/replace/fill transfers (about 450 lines). The transfers (`:1100-1265`) should move into `services/photoTransferActions.ts` as store-level commands (`swapPhotos(a, b)`, `transferPhoto(src, target)`, `fillRegion(id, bounds)`) with one atomic `setProject(p, ctx)` plus persist. That also closes CODE_REVIEW candidate #5.
4. `useTransformSnap` — handleTransformStart/Transform/End, about 150 lines.
5. `CanvasContextMenu.tsx` — both menus, the handlers and `contextMenu` state, about 350 lines. Most actions already live in `elementActions`.
6. `useCropSession` — the crop original-state ref, aspect/straighten/custom-ratio state, confirm/cancel/restore, and the enter/exit layout effect, about 200 lines. Pass CropOverlay one `session` object.
7. Keep the drop-preview state (fill/replace/swap) in one small store or reducer instead of 3 `useState` + 3 refs + listener refs.

### C2. One project writer / command layer
- Today mutations reach disk 5 ways: `await updateProject` in stores, the debounced `schedulePersistProject`, direct `updateProject` from CanvasArea/historyStore/snapStore, backend-initiated writes, and backend-returned projects installed wholesale.
- Replace them with `projectCommands.apply(mutator, {history, debounce})`. It reads the latest state, applies the mutation immutably, pushes history, and enqueues a serialized persist (one in flight at a time, latest wins).
- The backend should stop rewriting the project file. Thumbnails, import and relink return deltas or events that the frontend merges and persists, or the backend takes the lock from B2.
- Covers B1, B2, CODE_REVIEW Arch #2 and remaining candidate #1.

### C3. Explicit `slideId` on elements (CODE_REVIEW Arch #1)
This is still the largest structural simplification. About 120 lines of shift math and home-slide rules in `slideStore` would go away, along with B7.

### C4. Decompose `CropOverlay.tsx` (1471 lines)
Split by concern:
- `useCropPan` (option-drag): panStart state and the drag-bound math.
- `useCropZoom` (option-scroll): the scale refs at `:707-877`.
- `useCropRotationRefit` (`:878-1117`).
- `useCropRotationPreview` (`:1118-1200`).
- `useCropHistorySync` (restore effects `:540-700`).

Replace the more than 15 "latest-value mirror" refs (`xRef.current = x`) with one `useLatest`. Keep the JSX in CropOverlay with the existing `CropOverlay*` subcomponents.

### C5. Decompose `MediaPoolPanel.tsx` (1169 lines)
- Move `MediaItemComponent` into `MediaPoolTile.tsx`.
- Move relink (single, bulk, confirm dialog, summary toast, missing-file detection; about 400 lines, `:428-480` and `:666-845`) into `useMediaRelink` + `RelinkSummaryToast.tsx`.
- Move the drag-out-to-canvas mousedown/drag lifecycle (`:566-626`) into `useMediaDragOut`.
- Swap the bespoke menus for common `ContextMenu` (B9).
- The panel shell keeps zoom, grid, selection and import.

### C6. Unified keyboard dispatcher
One root keydown that resolves `matchEvent` → actionId → handler, using the scope stack the undo scopes already have (modal > panel > canvas). Remove the per-component global listeners. Esc, Delete and S currently rely on ordering and early returns across 4-6 listeners. That is fragile and the cause of the historical "Delete fired twice" bug.

### C7. Tests
Add a Rust test module for:
- `write_atomic`
- relink matching
- template reorder
- the project read/modify/write helpers (also dedupe the ~10 copies of read+parse+write in `media.rs`, `projects.rs` and `templates.rs` into `load_project` / `save_project`)

JS harness gaps:
- `utils/snapping.ts` (613 lines, untested)
- slideStore shift math for remove/reorder/duplicate (pure enough to extract)
- historyStore asset cleanup
- `projectMerge`
- `keystroke` matching
- `konvaPhotoProps`

There is no component or E2E coverage.

---

## D. Quality scorecard

| Area | Score | Justification |
|---|---|---|
| Geometry / pure utils | **8** | photoFraming, contentRotation, elementGeometry and transformCommit are pure, well documented, centralised and tested (45 geometry checks). Deductions: dead `coordinates.ts` converters, and conversion math still inlined in 4 places. |
| Store design & boundaries | **5** | Immutability is respected (needed for reference snapshots). But persistence is split across stores, components and services. The pessimistic await-then-overwrite pattern loses concurrent updates. Stores import each other directly (element↔crop↔clipboard↔history); the lazy-getter pattern is used only for history and snap. |
| Undo/redo | **6** | `useEditorHistory`, undo scopes and `createUndoStack` are a good design, and nothing bypasses `useEditorHistory`. But history granularity is inconsistent (multi-drop N+1 entries, everything labelled 'transform', relink not recorded yet reverted by undo), and asset retention keeps two sources of truth. |
| Modularity / file size | **4** | 3 god components (2369 / 1471 / 1169 lines). CanvasArea alone holds pan, layout, drag, transfer, transform snap, context menu and crop session. Hooks were extracted, but each takes 10+ params and ref plumbing. |
| Duplication | **5** | The earlier centralisation pass was real and effective, but many repeats remain: modal/menu scaffolding, docked panels, keydown and modifier latches, image extensions, zIndex, the element literal, MAX_SLIDES, slide-under-element, the 24 px margin. One divergence is already a bug (focus effect ignores rotation). |
| Dead code / hygiene | **7** | No console.log, no unimported files, `noUnusedLocals` is on. About 25 unused exports and props remain, plus stale docs and breadcrumb comments. |
| Type quality | **7** | `strict` is on, only 7 `any`, 2 `as unknown as`. Weaker spots: vestigial model fields (`scale`, `locked`, `spanFrames`, `templates`), the redeclared CropRect, and the TemplateElement drift. |
| Error handling | **3** | Errors are logged but not surfaced to the user. Persist failures silently desync memory from disk. Rust has many `let _ =` / `if let Ok` swallows in the background writers. |
| Backend (Rust) | **5** | Atomic writes and a trash with undo are good. Read-modify-write races, ~10 copies of the load/parse/save code, a dead command, and no tests. |
| Tests | **5** | The custom esbuild harness is clever and covers geometry, viewport, undo-stack, colour and loading well (122 checks). No coverage for snapping, slide shifting, history asset cleanup, stores, components or Rust, and no lint. |
| **Overall** | **5.5** | A thoughtful codebase with excellent comments and a healthy habit of centralising after bugs. The main debts are the god components, the multi-path persistence and concurrency model, and missing user-facing error handling. |
