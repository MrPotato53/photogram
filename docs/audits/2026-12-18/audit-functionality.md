# Photogram: functionality and correctness audit (canvas coordinate system)

Scope: read-only audit of `src/` at the working-tree state on 2026-12-18. Baseline `npm run check` passes: tsc, geometry 45, undo 9, viewport 15, loading 9, colour 15, transform 6, defaults 9, search 6, view-memory 7.
Scratch proofs are in `/private/tmp/claude-501/-Users-williamhe-Desktop-stuff-Coding-photogram/80862b87-58c2-457d-8911-05b6b8974a3f/scratchpad/func/`:
- `harness.mjs`: esbuild bundler, the same approach as `scripts/validate-*.mjs`
- `flip.mjs`: proves B1
- `rotated.mjs`: proves A2, A5, A6 and B2
- `swap.mjs`: proves C5

Run them with `node <file>` from that folder.

Coordinate conventions as the code uses them, checked and consistent:
- **Design space:** the layer is scaled by `scale*zoom` and offset by the viewport. Elements rotate about their top-left `(x,y)`.
- **Crop window:** normalized `[0,1]` against the source image. Inside crop mode, `cropRect` is in px relative to `fullBounds` (the un-cropped image rect, `getFullImageRect`).
- **Content rotation:** pivots on the full image's own centre. The direction conventions are consistent across `isWindowInsideRotatedImage`, `clampWindowToRotatedImage`, `contentPivotDisplay` and the Konva `rotation`; I checked the inverse rotations by hand.
- **Flip:** these are not consistent everywhere (see B1).

---

## A. Confirmed bugs with obvious, low-risk fixes

### A1. Flipping a straightened photo does not repaint (stale Group cache). Confidence: high.
- **Where:** `src/components/Editor/CanvasElementRenderer.tsx:144-178`, the cache `useLayoutEffect`.
- **Steps:**
  1. Keep the raster setting at "Match display" (the default).
  2. Straighten a photo (non-zero `contentRotation`) and apply.
  3. Flip it horizontally from the EditBar or the context menu.
  4. The canvas keeps showing the unflipped image until something else forces a re-cache (zoom step, resize, crop).
- **Root cause:** the rotated branch caches the clip **Group** (`getCacheNode(true)`), and the flip lives on the child `KonvaImage`'s `scaleX/scaleY` (`plan.image`). A Konva bitmap cache is never invalidated by changes on a child: `Node._clearSelfAndDescendantCache` only clears downwards, and `Container.drawScene` blits the cached canvas. The effect's dep list has no `flipX`/`flipY`. The flat branch is unaffected because there the flip is on the cached node's own transform, which is applied outside the cache.
- **Patch:** add the flip flags to the effect deps.
  ```diff
       element.contentRotation,
  +    // Flip lives on the CHILD image in the rotated branch; the Group's
  +    // bitmap cache doesn't see child changes, so re-cache on flip.
  +    element.flipX,
  +    element.flipY,
     ]);
  ```
  For flat photos this costs one extra re-cache per flip, which is harmless.

### A2. In crop mode, the move-compensation clamp is axis-aligned while content is rotated. Confidence: high.
- **Where:** `src/components/Editor/CropOverlay.tsx:557-566`. This is the effect that keeps `cropRect` visually still when `element.x/y` changes outside option+pan: arrow-key nudges (see A3), or any other external move.
- **Repro, proven in `rotated.mjs` §1:**
  - Portrait source 900×1600, straightened 90°, crop rect 1500×800 at x=-300. That is valid: `isWindowInsideRotatedImage` returns true.
  - Nudge the element 1px. The clamp `Math.max(0, Math.min(newX, fullBounds.width - prev.width))` gives `max(0, min(-301, -600)) = 0`.
  - The rect jumps to x=0 and now hangs outside the rotated image (blank area).
  - At 45° on 1600×1200, any shift toward a tilted edge also leaves the rect outside the image.
- **Root cause:** this is the same mistake CODE_REVIEW "Rotation round 5" fixed in `clampCropRect` and option+scroll, but this copy was missed.
- **Patch:** `clampWindowToRotatedImage` with `deg=0` is exactly the current axis clamp, so the unrotated behaviour is unchanged.
  ```diff
         setCropRect(prev => {
           const newX = prev.x - deltaX;
           const newY = prev.y - deltaY;
  -        // Clamp within bounds
  -        return {
  -          ...prev,
  -          x: Math.max(0, Math.min(newX, fullBounds.width - prev.width)),
  -          y: Math.max(0, Math.min(newY, fullBounds.height - prev.height)),
  -        };
  +        // Same containment rule as every other crop path (rotated: tilted quad).
  +        return clampWindowToRotatedImage(
  +          fullBounds.width, fullBounds.height, contentRotationLiveRef.current,
  +          { ...prev, x: newX, y: newY }
  +        );
         });
  ```
  `contentRotationLiveRef` is declared at line 611, which is after this effect at line 542. The ref is only read inside the callback, so this works at runtime, but for clarity move the `contentRotationLiveRef` declaration above this effect.

### A3. Canvas keyboard shortcuts stay live in crop mode and write transient crop state into global history and disk. Confidence: high.
- **Where:** `src/hooks/canvas/useCanvasKeyboard.ts:57-217`. The only crop gate is on Escape and `c`.
- **Steps:**
  1. Enter crop mode and option+scroll to zoom (crop values change via `updateElementLocal`).
  2. Press an arrow key. `onUpdateElement` → `updateElementClamped` → `elementStore.updateElement`, which does three things:
     - pushes a **global** history entry containing the transient crop values;
     - calls `schedulePersistProject()`;
     - moves the element. A2's effect then shifts the crop rect.
  3. Press Escape (Cancel). `handleCropCancel` restores x/y/crop **locally only**.
- **Result:**
  - The global stack's newest entry (nudged, with transient crop values) no longer matches the restored live state. The first Cmd+Z after leaving crop mode appears to do nothing; Cmd+Shift+Z brings back a crop the user cancelled.
  - If the 500ms persist fires before the Cancel, the transient crop is written to disk and stays there until the next write.
- **The same leak through other shortcuts:**
  - Cmd+D duplicates the element *with* its transient crop.
  - Cmd+V pastes.
  - Cmd+[ and ] reorder; `reorderElements` persists the whole project.
  - Tab moves the selection away from the cropping element, but crop mode stays open.
  - Delete/Backspace removes the element (crop exits).
- **Arrow keys on the Straighten slider:** the slider (`CanvasCropToolbar.tsx:186-196`) is a focusable `div`, and `preventDefault` does not stop the window listener. The `e.target instanceof HTMLInputElement` guard misses a `div`, so each ArrowLeft/Right on the slider rotates the content **and** nudges the element 1px.
- **Patch:** after the input-target guard, put the crop gate before every handler except zoom. Restructure so the zoom and Escape branches run first, then:
  ```ts
  // Crop mode owns the keyboard: the element's live state holds TRANSIENT
  // crop values (committed on Apply, discarded on Cancel). Any command that
  // writes the project now would bake them into history/disk.
  if (cropModeElementId) return;
  ```
  Concretely: move the existing Escape and Cmd+=/−/0 blocks above the Cmd+C block, then insert the gate. Cmd+C (copy) is harmless but also copies transient crop values, so gating it too is simplest.
- **Product note:** if arrow-to-pan the image in crop mode is wanted, implement it as `onElementDrag(x±1)` (local, compensated) plus `pushCropHistory`, not through `updateElement`.
- **Related leak through `useEditorShortcuts` (decide in B4):** `deleteCurrentSlide`, `duplicateCurrentSlide` and `newSlide` are also live during crop mode.

### A4. Deleting the slide that holds the cropping element leaves the editor stuck in crop mode. Confidence: high (by reading).
- **Where:** `src/stores/slideStore.ts:181-190` (`removeSlide`). It clears the selection when the removed elements include it, but never calls `exitCropMode`. Compare `elementStore.removeElement` at lines 182-185, which does.
- **Steps:**
  1. Enter crop mode on a photo.
  2. Delete its slide with the `deleteCurrentSlide` shortcut, the Slides-panel delete button, or the slide context menu.
- **Result:**
  - `croppingElement` becomes null, so no overlay renders, but `cropModeElementId` stays set.
  - Every element is non-draggable (`isDraggable = !cropModeElementId`).
  - EditBar is disabled.
  - Cmd+Z routes to the empty crop stack, so **the slide deletion cannot be undone** until the user happens to press Escape.
- **Patch,** next to the selection clear:
  ```ts
  const cropId = useCropStore.getState().cropModeElementId;
  if (cropId && removedElements.some((el) => el.id === cropId)) {
    useCropStore.getState().exitCropMode();
  }
  ```
  `cropStore` already imports `elementStore`, and slideStore→cropStore introduces no cycle problem because both are read through `getState()` at call time. Any other path that removes elements wholesale (a template applied with replace) should get the same treatment; grep `elements: .*filter`, which today matches only elementStore.

### A5. Resize snapping on a rotated element snaps an invisible upright box. Confidence: high.
- **Where:** `src/components/Editor/CanvasArea.tsx:1378-1499` (`handleTransform`).
- **Repro:**
  1. Rotate a frame 90° (or 30°) and keep snapping on.
  2. Drag a side or corner handle near another element or a slide edge.
  3. Guides appear for an edge the user cannot see, and `node.scaleX/x` is rewritten so that the *unrotated* edge `x + w·sx` lands on the guide. The frame jumps or resizes along the wrong axis.
- **Root cause:** `findTransformSnap({x: node.x(), y: node.y(), width, height}, anchor, …)` assumes rotation 0, then writes `node.x/y` in parent axes. Drag snapping was made rotation-aware with `getRotatedBounds` in an earlier round; transform snapping never was.
- **Patch, minimal:** disable resize snapping for rotated elements.
  ```diff
       if (!anchorName || anchorName === 'rotater') return;
  +    // Resize snapping reasons in the element's unrotated box; for a tilted
  +    // frame that box is invisible and writing x/y back in parent axes moves
  +    // the frame. Until a rotation-aware version exists, don't snap tilted frames.
  +    const el = useProjectStore.getState().project?.elements.find((x) => x.id === selectedElementId);
  +    if (el && ((el.rotation % 360) + 360) % 360 !== 0) {
  +      setActiveGuides([]);
  +      return;
  +    }
  ```
  Use the store rotation, not `node.rotation()`. During a Transformer resize Konva decomposes a flipX node into rotation 180 / scaleY −1, which would wrongly disable snapping on flipped photos. I checked that the existing math is fine for flipped-but-unrotated nodes: the decomposed `x/y` is still the visual top-left because the offset is preserved.

### A6. Right-click and keyboard paste ignore rotation when centring. Confidence: high.
- **Where:** `src/stores/elementStore.ts:347-357` (`pasteElements`).
- **Repro, proven in `rotated.mjs` §4:** a 400×200 element rotated 90° at (1000,200). The code takes its centre as (1200,300); the visual centre is (900,400). A right-click paste lands up to a full dimension away from the cursor, possibly half off the slide.
- **Patch:**
  ```diff
  -      (acc, el) => ({
  -        minX: Math.min(acc.minX, el.x),
  -        minY: Math.min(acc.minY, el.y),
  -        maxX: Math.max(acc.maxX, el.x + el.width),
  -        maxY: Math.max(acc.maxY, el.y + el.height),
  -      }),
  +      (acc, el) => {
  +        const b = getRotatedBounds(el.x, el.y, el.width, el.height, el.rotation);
  +        return {
  +          minX: Math.min(acc.minX, b.x), minY: Math.min(acc.minY, b.y),
  +          maxX: Math.max(acc.maxX, b.x + b.width), maxY: Math.max(acc.maxY, b.y + b.height),
  +        };
  +      },
  ```
  The offset stays a pure translation, so relative layout is preserved, and unrotated behaviour is identical.
- **Similar but minor:** the focus-request scroll at `CanvasArea.tsx:1726-1727` centres on the unrotated box.

### A7. Cross-project paste aliases another project's asset file. Paste and duplicate have drifted from `duplicateSlide`. Confidence: high (by reading).
- **Where:**
  - `elementStore.ts:394-409` (`pasteElements`)
  - `elementStore.ts:458-470` (`duplicateSelectedElement`)
  - The correct version: `slideStore.ts:~323-340`
- **Repro:**
  1. Copy a photo in project A.
  2. Switch tabs to project B and paste. The clipboard store is global.
  3. `media` is not found in B's pool, so no embed happens, and the new element keeps **A's `assetPath`** (absolute path into A's assets dir) and a dangling `mediaId`.
  4. In A, delete the original photo and let the deletion fall off history. A's cleanup checks only A's history, so it deletes the file.
  5. The photo in project B is now broken permanently.
- Same-project duplicate or paste after the media was removed from the pool also aliases. Cleanup is reference-checked within one project, so that case is not data loss, but it breaks "one file per element".
- **Patch:** in both places, mirror `duplicateSlide`.
  ```ts
  const sourcePath = media?.filePath || element.assetPath;
  try {
    if (!sourcePath) throw new Error('No source file for asset embed');
    elementWithAsset.assetPath = await embedElementAsset(project.id, element.id, sourcePath);
  } catch (error) {
    console.error('Failed to embed asset:', error);
    elementWithAsset.assetPath = undefined; // never alias another element's file
  }
  ```
  The guard `element.type === 'photo' && element.mediaId` should become `element.type === 'photo' && (element.mediaId || element.assetPath)`. This is a natural candidate for a shared `cloneElementAsset(project, element, newId)` helper, since three copies already exist.

---

## B. Likely bugs or risky fixes that need an owner decision

### B1. Flip semantics disagree between the flat renderer and both the straightened renderer and crop mode. Confidence: high (proven in `flip.mjs`).
- **Three places mirror the photo, in two different ways:**
  - **Flat render** (`planPhotoDraw` flat branch): Konva `crop` picks source `[cropX, cropX+cw]`, then mirrors it in place. **Mirror of the window.**
  - **Straightened render** (rotated branch): draws the full image mirrored about its own centre. The frame then shows source `[1-cropX-cw, 1-cropX]`. **Window over the mirrored image.**
  - **Crop mode** (`CanvasElementRenderer.tsx:363-389`, plus `CropOverlay` and `useCropRect.confirmCrop`): full image mirrored about the full rect; the box at `cropX` covers source `[1-cropX-cw, 1-cropX]`; Apply stores the box position as `cropX` unchanged. **Same as the straightened render.**
- **Proof:** a 2000×1000 source, `cropX=0`, `cw=0.5`, `flipX` on.
  - Flat shows source x 0→0.5.
  - With `contentRotation=1e-9`, the rotated branch shows 0.5→1.
  - The crop-mode box covers 0.5→1.
- **User-visible effects:**
  1. Open crop on a flipped photo that has an off-centre crop. The content under the box changes to the *other side* of the photo.
  2. Apply without touching anything and the original region comes back. Preview ≠ result.
  3. Straightening a flipped, cropped photo by 0.1° jumps the framing to the mirrored region.
  4. Toggling flip on a straightened, off-centre-cropped photo shows a different region rather than mirroring what was visible.
- `elementGeometry.getUncroppedFrame` already encodes this split (`mirrorsWindow = !el.contentRotation`), so the inconsistency is known locally but never reconciled.
- **Fix options:**
  - **(a) Data-preserving, recommended.** Define stored crop as source space (what the flat renderer and existing files assume). Convert at the two "display-space" consumers:
    - the rotated plan uses `winX = (flipX ? 1 - cropX - cw : cropX) * full.width` (same for Y);
    - crop mode converts on entry (`existingCropX` → display) and back in `confirmCrop`, `onElementScale` and the history entries.
    - `getUncroppedFrame` then always uses the mirrored hidden-left when flipped.
    - `fitCropToRotation` is flip-symmetric, so it is unaffected.
  - **(b)** Make the flat renderer use display space (`crop.x = (1-cropX-cw)·natW` when flipped), and make `toggleFlip` mirror `cropX` so a flip keeps the same pixels. This changes the look of already-saved flipped and cropped photos unless a migration is added.
- **Risk:** touches every crop path plus the thumbnail and export renderers (`planPhotoDraw`). It needs new harness checks: "flip then straighten 0.1° shows the same pixels" and "enter crop then apply on a flipped photo is identity".

### B2. Cropping an element that is rotated on the canvas. The preview is misplaced and Apply moves the frame. Confidence: high (proven in `rotated.mjs` §2–3).
CODE_REVIEW lists the preview half as "known, deliberately unfixed". The **Apply** half is a separate bug:
- **Where:** `CanvasArea.handleCropConfirm` (1757-1759), `newX = full.x + crop.cropX * full.width` with `getFullImageRect`.
- **Problem:** this is axis-aligned. The frame of a 90°-rotated, 200×100 element at (500,100), cropped to its right half, is committed at (600,100); the pixels were at (500,200). The photo visibly jumps on Apply.
- **Apply-only fix,** consistent with `getUncroppedFrame` and reset-crop:
  ```ts
  const c = getCropWindow(element);
  const off = rotate((crop.cropX - c.cropX) * full.width, (crop.cropY - c.cropY) * full.height, element.rotation);
  newX = element.x + off.x; newY = element.y + off.y;
  ```
  `rotate` would need to be exported from `elementGeometry.ts`. This is identical at rotation 0.
- **Why risky:** the crop-mode preview for rotated elements is also misplaced. The image is drawn at the axis-aligned `full.x` and rotated about it (`CanvasElementRenderer.tsx:378`), the overlay chrome is upright, and edge handles and snapping are unrotated. Fixing only Apply makes the result differ from the (wrong) preview in a new way.
- **Proper fix:** render the crop session inside a Group at `(element.x, element.y)` rotated by `element.rotation`. `cropRect`, `fullBounds`, the handles, the dark overlay and the dial would then all live in element-local space, and `contentPivotDisplay`'s manual composition would become unnecessary. This is a design rework.

### B3. Rotated crop: edge and corner handles pre-clamp to the unrotated `[0, fullBounds]` box. Confidence: high by reading; the geometry is the same as round 5's.
- **Where:**
  - `CropOverlay.tsx` corner drag: lines 254-288 and 304-431 (`Math.max(0,…)`, `fullBounds.width - cropRect.x`)
  - `useCropEdgeHandles.ts`: `newX = Math.max(0,…)`, `newWidth ≤ fullBounds.width - snapRect.x`, and the aspect branch's `fullBounds.height` clamps
- **Effect:** for a portrait 900×1600 image straightened 90°, the rotated image spans x ∈ [-350, 1250], but handles can never move the left edge below x=0 or the right edge past 900. The user can't widen the box to the whole rotated image. Only the drag path and option+scroll were made rotation-aware.
- **Fix:** when `contentRotation ≠ 0`, skip the axis pre-clamps and limit each moving edge against the rotated quad. `clampCropRect` already handles position, but it shrinks uniformly, which is wrong for a single-edge drag. A per-edge limit needs a small solver (binary search on the edge position with `isWindowInsideRotatedImage`). That is new geometry, hence B.

### B4. Crop session state lives in the live project; anything that writes the project mid-crop bakes it in. Confidence: high.
- **What happens:** `updateElementLocal` writes option+scroll, option+pan and refit crop values into `project.elements`. Any `updateProject`/`setProject` during the session snapshots and persists them. Paths:
  - `removeSlide` and `duplicateSlide`: shortcut, Slides panel or context menu. Duplicate-slide **permanently copies** the transient crop into the new slide.
  - `addSlide`.
  - Slides and Layers panel actions, `reorderElements`.
  - The keyboard paths in A3.
  - `leaveProject`: tab switch mid-crop calls `exitCropMode()` without the cancel restore. Its `parkSession({project})` then parks the transient crop, so reopening the tab shows an un-applied zoom/pan as if applied.
- **Fix options:**
  - (a) Hold crop-session values in cropStore and render the crop-mode node from them. Cleanest, but a rework.
  - (b) Make `exitCropMode` itself perform the cancel restore. Move `cropOriginalStateRef` into cropStore so `leaveProject`, `removeElement` and `removeSlide` all get it.
  - (c) Gate project-mutating UI while cropping.
- (b) and (c) are moderate in size and need a decision on whether panels should be usable during crop.
- **Duplication to fix with this:** cancel logic exists twice, `handleCropCancel` and `onRestoreCropState`. Both run on Escape (CropOverlay's window listener and useCanvasKeyboard's).

### B5. Undo inside crop mode can be overridden by the angle refit. Confidence: medium; needs a runtime test.
- **Where:** `CropOverlay.tsx:615-641` (restore) and `973-1024` (refit `useLayoutEffect`).
- **Mechanism:**
  1. An undo whose entry has a different `contentRotation` triggers `onContentRotationChange`, `onElementScale` and the `useCropRect` rect restore in one batch.
  2. In the following commit, the refit layout effect runs (angle changed) *before* the `rotationRestoreInProgressRef` watcher. It recomputes size **and position** from `naturalBoundsRef`.
  3. If a resize happened between the two entries, that anchor was re-anchored by the resize. The refit then writes a `cropRect` and crop values that differ from the entry being restored. The box lands at `nat.rectX*scale` instead of `entry.cropRect.x`, and redo is then not an exact inverse.
- **Suggested fix:** in the refit, `if (rotationRestoreInProgressRef.current) { refitAngleRef.current = contentRotation; return; }` and then let the size watcher re-anchor. Add a harness-style scenario test before changing this.

### B6. F-fill into a region keeps the element's canvas rotation. Confidence: high; the right behaviour is a product decision.
- **Where:** `CanvasArea.tsx:1222-1262`.
- **Effect:** `fillUpdates` sets x/y/width/height to the axis-aligned region but not `rotation`. A 30°-tilted photo F-dropped into a slide region ends up tilted 30° about the region's top-left corner and hangs out of the region.
- Media-pool F-fill (`useCanvasMediaDrop.ts:300-312`) creates elements with `rotation: 0`, so the two fill paths disagree.
- **Likely fix:** add `rotation: 0` to `fillUpdates`.

---

## C. Correctness concerns and fragile spots worth tests

1. **Transform during an undo.** Undo is not a "gesture" for Transformer resizes (only drag, dial, wheel and scrub register). Cmd+Z mid-resize reverts history; then `transformEnd` commits the node's pre-undo-based frame on top. Low frequency.
2. **Dial unmount mid-drag** (`CropRotationDial` `cleanupRef = finish`). Exiting crop mode while dragging the pill calls `onRotationChange` and `onRotateEnd` after exit. That sets `cropContentRotation` non-zero outside crop mode (re-seeded on next entry, so benign) and pushes into the just-cleared crop history. Calling `teardown` on unmount instead of `finish` would be cleaner.
3. **Rotation number input** (`CanvasCropToolbar.tsx:225-234`). Typing "-" yields `""`, so `parseFloat` gives NaN, the value is forced to `0`, and the controlled input rewrites the field. Negative angles can't be typed by starting with "-". Each keystroke also triggers a refit.
4. **`adaptCropToFrame` clamps the carried window into `[0, 1-w]`.** Rotated windows may legitimately have `cropX<0` or `cropWidth>1` (round-4 note). Swapping a 90°-straightened photo into an identically shaped frame shifts its framing by about 50px the first time (`swap.mjs`). It is stable afterwards and only hits extreme framings. Skip the clamp when `contentRotation≠0` and let `fitCropToRotation` seat the window.
5. **Inline re-derivations of the framing math.** These still exist despite the single-source rule; the values match today:
   - `CanvasArea.tsx:1873-1878` `croppingFullBounds`: use `getFullImageRect`.
   - `CanvasArea.tsx:1790-1798`.
   - `CropOverlay.tsx:97-100, 126-127, 725-726, 1312-1313`: `element.x - existingCropX*fullBounds.width`, which is `getFullImageRect(element).x`.
   - `photoRaster.ts:57-58`.
6. **Magic `24` px stage offset.** Paste and focus-scroll (`CanvasArea.tsx:745-746, 1726`) hard-code it instead of using `canvasViewport` helpers. A layout change would silently offset pastes.
7. **`useCropSnapping`** recomputes `calculateSnapLines` on every handle and drag move. This is a perf issue, not correctness: CODE_REVIEW's "compute once per gesture" rule was applied to element drag and transform but not to crop.
8. **Fallback dimensions** `media?.width ?? frame.width` in swap, replace and fill (`CanvasArea.tsx:1123, 1172, 1238`). When the pool entry is gone, the crop is computed against the frame's aspect, so the photo stretches. Import also falls back to (1080,1080) for unreadable headers (Rust `import_media_files`). Consider loading `naturalWidth/Height` from the already-decoded image (`useCanvasImages`) as the fallback.
9. **The option+scroll wheel listener is on `window`.** Option+scroll anywhere (Layers panel, Media pool) while cropping zooms the image and `preventDefault`s the panel's scroll.
10. **Free-resize distortion.** Side-handle resize of a cropped photo stretches the image (crop values fixed while the frame aspect changes). `isAspectDistorted` plus "Reset aspect ratio" exists, so this looks deliberate. Industry tools re-crop instead; worth an owner call.
11. **Tests worth adding to the harness:**
    - flip ∘ straighten(ε) and flip ∘ crop-enter/apply identity (B1);
    - crop confirm on a rotated element preserves content position (B2);
    - crop compensation keeps the rect inside the rotated image (A2);
    - paste centre with rotated elements (A6);
    - crop-history undo/redo round-trip across a resize and an angle change (B5), as a pure reducer-style model of `naturalBoundsRef`.
