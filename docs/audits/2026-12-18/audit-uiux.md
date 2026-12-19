# Photogram — UI/UX audit (read-only)

Scope: src/components (Home, Editor, panels, common, modals), src/hooks (canvas, crop, undo, editor shortcuts),
keyboard registry, tailwind config, index.css, src-tauri/src/lib.rs (native menu). No files in the repo were changed.

## 0. Overall verdict

**Strengths (with evidence)**
- The interaction model is solid and close to what people expect from Figma or Keynote:
  - Space+drag and middle-click pan (CanvasArea.tsx:474-503).
  - Cmd/Ctrl+wheel and pinch zoom, anchored on the cursor (useCanvasZoom.ts:84-110).
  - Snapping with a detailed settings popover (EditBar.tsx SnapSettingsPopover).
  - Rotation snaps (CanvasArea.tsx:2105-2106).
  - Tab-cycling through elements (useCanvasKeyboard.ts:127-140).
  - Layer-order shortcuts.
- The context menu is rich and shows shortcut hints (CanvasArea.tsx:2265-2366, ContextMenu.tsx:84-101). The hints come from the registry, so they never drift from the real bindings.
- Undo covers more than the canvas: project rename and delete on Home (projectsStore.ts:106-121), shortcut edits (KeyboardShortcutsModal.tsx:16) and a separate crop-local stack.
- Shortcuts can be customized, with conflict detection and per-row reset (KeyboardShortcutsModal.tsx). This matches Figma/VS Code quality.
- Dragging media onto the canvas shows contextual labels: "Fill frame (F)" and "Replace image (R)" (useCanvasMediaDrop.ts:67,83). Coloured fill, replace and swap previews give good feedback (CanvasArea.tsx:2033-2079).
- Export runs in the background with a task tray, can be cancelled, and reveals the files in Finder when done (exportRunner.ts:80-125). It refuses to export with missing media and says why (exportRunner.ts:90-95).
- Destructive media deletion is confirmed only when the media is in use (MediaPoolPanel.tsx:529-536, 1083-1095). This is good error prevention without nagging.
- SlidesPanel prevents "delete both slide and element" (SlidesPanel.tsx:476-479, 524).

**Weaknesses (summary)**
1. **No modal or focus scoping for keyboard shortcuts.** This causes real cross-talk bugs (B1).
2. **Visual inconsistency.**
   - Light theme: about 110 hardcoded `gray-*` classes across 15 files ignore the theme tokens. TemplatePickerModal and TemplatesManagementModal are dark-only, hand-rolled modals (B4).
   - Toolbar: it references an undefined token, `text-theme-text-tertiary` (A1).
3. **Hidden affordances.**
   - Project cards open only on double-click.
   - Tab close and card menu buttons are invisible until hover, even for keyboard users.
   - The slide-tag delete "x" is 14px and hover-only.
   - The F/R/S/Alt/Shift modifiers are not listed in the shortcuts modal.
4. **Dead or orphaned features.**
   - `element.locked` is honoured everywhere but can never be set.
   - The Templates floating panel cannot be opened from any UI (B6, B7).
5. **Missing staples.** Multi-select, alignment/distribute, lock/hide, W/H fields, zoom-to-fit-all, Alt-drag duplicate, duplicate project, a File menu with ⌘W and ⌘, (C).

Intuitive? Mostly yes for single-photo editing, but discoverability is weak: many power features are invisible. Visually appealing? Yes in dark mode; the light theme is visibly broken in several surfaces. Usable? Yes, but B1 can silently destroy or move work behind modals.

---

## A. SAFE QUICK FIXES

All changes are className, attribute or copy only. No behaviour or layout change.

### A1. Undefined Tailwind token on the Undo/Redo disabled state
`src/components/Editor/EditorToolbar.tsx:116` and `:136`

The tailwind config (tailwind.config.js) defines only `text`, `text-secondary` and `text-muted`. `text-theme-text-tertiary` therefore generates no CSS.
```
- : 'text-theme-text-tertiary opacity-40 cursor-not-allowed'
+ : 'text-theme-text-muted opacity-40 cursor-not-allowed'
```

### A2. Undo/Redo tooltips: use the platform glyph format used everywhere else
`src/components/Editor/EditorToolbar.tsx:118` and `:138`

The context menus use `formatKeystroke` (⌘Z). The toolbar hardcodes "Cmd+Z".
```
- title="Undo (Cmd+Z)"
+ title={`Undo (${formatKeystroke(REGISTRY_BY_ID['canvas.undo'].defaultBinding)})`}
- title="Redo (Cmd+Shift+Z)"
+ title={`Redo (${formatKeystroke(REGISTRY_BY_ID['canvas.redo'].defaultBinding)})`}
```
Imports to add: `REGISTRY_BY_ID` from '../../utils/keyboardShortcuts/registry' and `formatKeystroke` from '../../utils/keyboardShortcuts/keystroke'. This is the same pattern as `shortcutHint` in CanvasArea.tsx:51.

### A3. Icon-only buttons with no accessible name
None of these has a `title` or an `aria-label`.

| File:line | Button | Add |
|---|---|---|
| src/components/common/Modal.tsx:56 | modal close X | `aria-label="Close" title="Close (Esc)"` |
| src/components/Editor/FloatingPanel.tsx:289 | panel close X | `aria-label="Close panel" title="Close panel"` |
| src/components/Editor/DockedMediaPanel.tsx:106 | close X | `aria-label="Close Media Pool" title="Close"` |
| src/components/Editor/DockedLayersPanel.tsx:101 | close X | `aria-label="Close Layers" title="Close"` |
| src/components/TabBar.tsx:160 | tab close X | `aria-label={`Close ${tab.projectName}`} title="Close tab"` |
| src/components/Home/ProjectCard.tsx:91 | "⋮" menu | `aria-label="Project options" title="Options"` |
| src/components/Editor/PreviewModal.tsx:181 | close X | `aria-label="Close preview" title="Close (Esc)"` |
| src/components/Editor/TemplatePickerModal.tsx:129 | close X | `aria-label="Close" title="Close (Esc)"` |
| src/components/Editor/TemplatesManagementModal.tsx:261 | close X | `aria-label="Close" title="Close (Esc)"` |

### A4. Hover-only controls are invisible to keyboard focus
- `src/components/TabBar.tsx:167`: `'opacity-0 group-hover:opacity-100'` becomes `'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'`.
- `src/components/Home/ProjectCard.tsx:96`: same change.
- `src/components/Editor/TemplateCard.tsx:124` and `:143`: append `focus-visible:opacity-100` after `group-hover:opacity-100`.

### A5. Modal dialog semantics
`src/components/common/Modal.tsx:43-55`

On the inner panel `<div>`, add `role="dialog" aria-modal="true" aria-labelledby="modal-title"`. On the `<h2>` at :55, add `id="modal-title"`. Only one Modal is open at a time in practice. If stacking is a concern, use `useId()` instead of the fixed id.

### A6. Bottom info bar ignores the theme (poor contrast in light mode)
`src/components/Editor/EditorLayout.tsx:236-243`

`text-white` on `bg-gray-800/50` over the light-theme surface-200 blends to about #82878f. White text on that is about 3.6:1 contrast, which fails WCAG AA.
```
- <div className="flex-shrink-0 flex items-center justify-center gap-4 py-1.5 bg-gray-800/50 border-t border-theme-border">
-   <span className="text-white text-xs">
+ <div className="flex-shrink-0 flex items-center justify-center gap-4 py-1.5 bg-theme-bg-secondary border-t border-theme-border">
+   <span className="text-theme-text-secondary text-xs">
```
Apply the same change to the second span (:241). For the bullet at :240, change `text-gray-500` to `text-theme-text-muted`. Dark mode looks essentially the same.

### A7. Shortcut hints on the crop and zoom controls
- `src/components/Editor/CanvasCropToolbar.tsx:246` (Cancel): add `title="Cancel crop (Esc)"`.
- `src/components/Editor/CanvasCropToolbar.tsx:252` (Apply): add `title="Apply crop (↩)"`.
- `src/components/Editor/CanvasZoomControls.tsx:23`: `title="Zoom out"` becomes `title="Zoom out (⌘−)"`.
- `src/components/Editor/CanvasZoomControls.tsx:35`: `title="Zoom in"` becomes `title="Zoom in (⌘=)"`.
- `src/components/Editor/CanvasZoomControls.tsx:45`: `title="Reset zoom"` becomes `title="Reset zoom (⌘0)"`.

Better: derive these from `REGISTRY_BY_ID['canvas.zoomOut' | 'canvas.zoomIn' | 'canvas.resetZoom']` via `formatKeystroke`, as in A2.

### A8. Delete-project copy contradicts actual behaviour
`src/components/Home/HomePage.tsx:232` says `"... This action cannot be undone."`. But deletion is undoable with ⌘Z on Home: see projectsStore.ts:114-121 (`restoreProjectApi`) and HomePage.tsx:23-24.
```
- message={`Are you sure you want to delete "${deleteState.name}"? This action cannot be undone.`}
+ message={`Delete "${deleteState.name}"? You can undo this with ⌘Z while on the Home screen.`}
```
Keep "cannot be undone" only if the owner doesn't trust the restore path. Confirm that the trash restore is permanent across restarts before changing this.

### A9. Typographic ellipses (cosmetic)
- `src/components/Home/HomePage.tsx:176`: "Loading projects..." becomes "Loading projects…".
- `src/components/Editor/EditorLayout.tsx:146`: "Loading project..." becomes "Loading project…".
- `src/components/Editor/ExportModal.tsx:383`: "Choose..." becomes "Choose…".

This matches the "…" already used in KeyboardShortcutsModal and the context menus.

### A10. Panel toggle tooltips should show their (customizable) key
`src/components/Editor/EditorToolbar.tsx:28` has `title={label}`. Pass the binding as well:
`title={hint ? `${label} (${hint})` : label}`, where `hint = formatKeystroke(useShortcutsStore(s => s.getBinding('togglePanel.<id>')))`.
This is low risk, but it adds a store subscription, so it is optional.

---

## B. DEBATABLE / DESIGN DECISIONS (owner review)

### B1. [HIGH, bug-class] Canvas shortcuts fire behind modals and other focused panels
**Problem.**
- `useCanvasKeyboard` (window keydown, useCanvasKeyboard.ts:59-224) and `useEditorShortcuts` (useEditorShortcuts.ts:31-58) only skip `<input>` and `<textarea>` targets. Nothing gates them on "a modal is open" or "another panel owns the keyboard", and no listener checks `e.defaultPrevented`. `grep defaultPrevented src` returns no hits.
- Concrete cases, each verified in code:
  - **PreviewModal** (PreviewModal.tsx:111-115) and **MediaPreviewModal** (MediaPreviewModal.tsx:88-93): ←/→ also nudge the selected canvas element 1px per press, and each nudge is a separate undo step.
  - **TemplatesManagementModal** (TemplatesManagementModal.tsx:117-119): Delete/Backspace deletes the template **and** the selected canvas element.
  - **MediaPoolPanel** (MediaPoolPanel.tsx:515-527): Backspace with media selected deletes the media **and** the selected canvas element. Unlike SlidesPanel (SlidesPanel.tsx:476-479, 524), it neither clears the canvas selection nor guards against it.
  - **Any Modal** (Modal.tsx:16-17 listens on document): Escape closes the modal **and** deselects the element, or **reverts an in-progress crop** (useCanvasKeyboard.ts:143-152, CropOverlay.tsx:685-692).
  - **ExportModal or Preferences open**, with focus on a button: M/L/S/E toggle panels behind the modal, and ⌘T adds a slide.
  - **CropOverlay Enter handler** (CropOverlay.tsx:685) also fires when Enter is pressed in the crop toolbar's custom-ratio `<input type=number>` (CanvasCropToolbar.tsx ~151), so typing a ratio and pressing Enter applies the crop.
- `<select>` elements are not excluded either. Arrow keys on a focused Select (for example, the Home sort or ExportModal) would nudge an element in the editor.

**Options.**
- (a) Add a global `keyboardOwner` stack in a tiny store, similar to the existing `useUndoScope` stack. Modals and focused panels push onto it, and canvas and editor shortcuts no-op unless the canvas is on top.
- (b) Each modal handler calls `stopPropagation` in the capture phase.
- (c) Canvas handlers check `e.defaultPrevented`, and every other handler `preventDefault`s.

**Recommendation.** Use (a): it matches the existing undo-scope architecture. As a cheap stop-gap, add `if (e.defaultPrevented) return;` plus `HTMLSelectElement` and `isContentEditable` to the target guard in both hooks.

### B2. Nudge creates one undo entry per keypress
`useCanvasKeyboard.ts:197-212` calls `updateElement`, which calls `setProject` with history on every keydown (elementStore.ts:127-150). Holding an arrow key floods the history: historyStore.ts has no coalescing (no hits for "coalesc"). Figma and Keynote coalesce consecutive nudges into one step.
**Recommendation:** apply live updates with `updateElementLocal` while arrow keys repeat, then commit one entry on keyup or after a ~500 ms idle. This is the same live/commit pattern EditBar already uses (EditBar.tsx:357-372).

### B3. EditBar X/Y show global strip coordinates
`EditBar.tsx:529` and `:542` show `selectedElement.x` raw. Elements share one global x-axis across slides (types/index.ts:104-106), so a photo at the left edge of slide 3 (1080-wide) reads X = 2160. Every comparable tool shows coordinates relative to the current artboard or slide.
**Options:** (a) display and accept slide-relative X via `getSlideIndex`, converting back on commit; (b) keep global and add a slide indicator.
**Recommendation:** (a).

### B4. Light theme is half-implemented
- Theme tokens exist (index.css:31-51, tailwind.config.js `theme.*`), but about 110 hardcoded `gray-*` usages remain.
- The heaviest are CanvasCropToolbar (22), TemplatePickerModal (14), TemplatesManagementModal (12), PreviewModal (12), CanvasZoomControls (9), TemplateCard (8), SlidesPanel (7) and EditBar (7).
- TemplatePickerModal.tsx:121-124 and TemplatesManagementModal.tsx:253-256 are fully custom, always-dark modals that duplicate Modal.tsx. Each has its own Escape and click-outside handling.

**Options:**
- (a) Make the floating canvas HUDs (zoom, crop toolbar, slide tags) intentionally dark in both themes, like Figma's canvas HUD, and migrate everything else to tokens.
- (b) Drop the light theme.

**Recommendation:** (a). Also rebuild the two template modals on `Modal` with a new `size="xl"`.

### B5. Muted-text contrast and tiny type
`text-theme-text-muted` is surface-500 (#71717a). On surface-900 (#18181b) that is about 4.0:1, and on the light theme's surface-100 about 4.4:1. Both are below AA (4.5:1) for 11-12px text. There are also six usages of `text-[10px]` and `text-[9px]`, for example KeyboardShortcutsModal.tsx:296 and SlidesPanel.tsx:246.
**Recommendation:** in dark mode, raise muted text to surface-400. Use a 11px minimum.

### B6. `locked` is a dead feature
`Element.locked` (types/index.ts:32) is respected by drag (CanvasElementRenderer.tsx:223), by keyboard nudge and delete (useCanvasKeyboard.ts:193-194), and by the Layers lock icon (LayersPanel.tsx:296). But no code path ever sets it to true: grep finds only `locked: false` in templatesStore.ts:99 and template copy-through.
**Options:** (a) expose Lock/Unlock in the context menu, the Layers row (click the icon) and ⌘⇧L; (b) delete the field and its branches.
**Recommendation:** (a). Lock is an industry staple, and the plumbing already exists.

### B7. The Templates floating panel is unreachable
EditorLayout.tsx:209-219 renders `TemplatesPanel` when `panels.templates.isOpen`, but nothing toggles it:
- the toolbar `panelButtons` (EditorToolbar.tsx:51-94) omit it;
- there is no shortcut in the registry;
- grep `'templates'` finds only panelStore and viewMemory.

Its UI copy (TemplatesPanel.tsx:353, "Double-click to add slide. Right-click to manage. Drag to reorder.") is therefore never seen. The template picker modal and the management modal cover the same ground.
**Recommendation:** decide between deleting TemplatesPanel or adding a toolbar toggle. Deleting reduces duplication.

### B8. Project cards open only on double-click
ProjectCard.tsx:60 handles open on double-click only, with `cursor-pointer` and no single-click action. The card is a `<div>`: not focusable, and Enter does nothing.
- Finder and Lightroom use single-click to select and double-click to open.
- Canva, Figma and Keynote galleries use single-click to open.
- Here a single click does nothing visible: there is no selection state either.

**Options:** (a) single-click opens; (b) single-click selects (with a ring), double-click or Enter opens, and Delete deletes.
**Recommendation:** (a) for simplicity, plus `role="button" tabIndex={0}` and Enter to open.

### B9. The slide-tag delete "x" is an accidental-delete trap
CanvasSlideIndicators.tsx:45-56: a 14px hover-only button sits flush against the slide-number tag, which is itself a click target for "go to slide". Undo exists, but this violates Fitts's law (distinct targets that small and adjacent are easy to mis-hit).
**Recommendation:** remove it. Slide deletion is already in the canvas context menu (CanvasArea.tsx:2358-2362) and the slides panel.

In the same area, SlidesPanel.tsx:250-266 shows a red delete badge **only after right-click**, while the context menu that opens alongside it also offers Delete. This is redundant and confusing; drop the badge.

### B10. Zoom % is relative to fit-height, not to pixels
`scale = canvasHeight / DESIGN_HEIGHT` (CanvasArea.tsx:113), and `resetZoom` sets `zoomLevel` to 1 (useCanvasZoom.ts:136). "100%" therefore means "slides fit the viewport height", not actual pixels.
**Options:** (a) rename "Reset" to "Fit" and keep the relative %; (b) show the true %, and add separate "Fit slide", "Fit all" and "100%" commands.
**Recommendation:** (a) now, (b) later (see C3).

### B11. Space is swallowed globally
CanvasArea.tsx:484 calls `preventDefault()` on Space for any target that is not an `<input>` or `<textarea>`, including focused `<button>`s. This breaks the standard Space-activates-button behaviour anywhere in the editor, modals included.
**Recommendation:** only arm Space-pan when `document.activeElement` is body or the canvas container. This overlaps with B1.

### B12. Scale semantics in the EditBar
Scale % is relative to "fit the canvas" (EditBar.tsx:327-350), not to the image's native size or the frame. Users expect W×H in pixels; Canva and Figma show W/H with an aspect-lock toggle.
**Recommendation:** add W/H fields with an aspect lock, and keep Scale as secondary or drop it.

### B13. Bottom info bar duplicates information and costs vertical space
EditorLayout.tsx:235-244 shows "Slide X of N" and the ratio name. The slide tags on the canvas and the slides panel already show the current slide.
**Options:** (a) merge it into the toolbar left cluster, next to the project name; (b) keep it.
**Recommendation:** (a) gains about 28px of canvas height.

### B14. Export settings are not remembered
`outputFolder` starts as null on every open (ExportModal.tsx:42), and ExportModal unmounts on close (EditorLayout.tsx:262). Format and quality also reset (ExportModal.tsx:40-41). Only resolution has a "remember" option. Exporting the same carousel repeatedly forces the folder picker every time.
**Recommendation:** persist the last folder per project, and format and quality app-wide, using the same mechanism as `defaultExportResolution`.

Also, filenames are `Name_1.png` … `Name_10.png` with no zero-padding (src-tauri/src/commands/export.rs:48-51). These sort wrongly in some upload pickers and non-natural sorts. Consider `Name_01`. This is debatable because it changes the output filenames.

### B15. Native macOS menu is minimal
src-tauri/src/lib.rs:50-79 has only App, Edit and Window menus. It is missing:
- File: New Project ⌘N, Close Tab ⌘W, Export ⌘E;
- Preferences ⌘, (macOS HIG standard; grep finds no `mod+,`);
- View: Zoom ⌘=, ⌘−, ⌘0, and toggle panels.

The menu bar is the primary discoverability surface on macOS.
**Recommendation:** add File and View menus that emit events to the existing handlers, as `open_shortcuts` already does.

### B16. Crop ratio presets are landscape-biased
CanvasCropToolbar.tsx:120-127 offers Free, Original, 1:1, 4:5, 16:9 and 1.91:1. There is no 9:16 (Stories/Reels), 3:4, 2:3 or 4:3, and no orientation-swap toggle.
**Recommendation:** add a "⇄" orientation toggle, as Lightroom does, plus 2:3, 3:4 and 9:16.

### B17. The Layers list is flat across all slides
LayersPanel.tsx:22-25 sorts every element in the project by zIndex. With 20 slides of 3-4 photos each, that is one 60-80 row list with names like "Photo 12" or truncated filenames (LayersPanel.tsx:172-181).
**Recommendation:** group rows by slide with collapsible headers, or filter to the current slide by default.

### B18. Error and loading states are dead ends
- EditorLayout.tsx:133-139 shows "Failed to load project: {error}" in red with no "Back to Home" or "Retry" button.
- MAX_SLIDES = 20: when it is reached, the add-slide buttons simply disappear (CanvasArea.tsx:2154, SlidesPanel.tsx:629) with no explanation. The constant is also duplicated in 3 files: CanvasArea.tsx:78, SlidesPanel.tsx:19 and TemplatesPanel.
**Recommendation:** add a Back/Retry button, and show a disabled add button with the tooltip "Instagram carousels max out at 20 slides".

---

## C. MISSING FEATURES (each verified absent; ranked by user value ÷ effort)

| # | Feature | Evidence of absence | Value | Effort |
|---|---|---|---|---|
| C1 | **Lock/unlock UI** | B6: field plumbed, never settable | High | **XS** |
| C2 | **Keyboard-scope fix** (not a feature, but the top priority) | B1 | High | S |
| C3 | **Zoom to fit all slides / zoom to selection** (⇧1 / ⇧2 in Figma) | useCanvasZoom.ts only has in, out, reset (:128-143). No `fit` hits besides EditBar. | High (20-slide carousels) | S |
| C4 | **Alt/Option-drag to duplicate** | no altKey usage in element drag (CanvasArea altKey only at :610-621, which is crop scale) | High | S |
| C5 | **Remember export folder and format** | B14 | High | XS |
| C6 | **File/View native menus, ⌘W close tab, ⌘, preferences** | B15; no `mod+,` or ⌘W handler (grep) | Med-High | S |
| C7 | **Rename project from the editor** (double-click the title in the toolbar or tab) | EditorToolbar.tsx:100-102 is a static `<h1>`; no rename in TabBar | Medium | S |
| C8 | **Duplicate project** | no `duplicateProject` or `duplicate_project` in src or src-tauri | Medium | S (Rust copy dir + id) |
| C9 | **Multi-select** (shift-click, marquee, ⌘A) and group move/delete/align | elementStore has a single `selectedElementId`; no `selectedElementIds`, marquee or select-all anywhere | Very high | **L** (touches transformer, drag, history, EditBar) |
| C10 | **Align and distribute** (to slide; to selection once C9 exists) | only "Center on Slide" in the context menu (CanvasArea.tsx:2327-2329) | High | S for align-to-slide (left/right/top/bottom/center H/V); M with C9 |
| C11 | **Undo/redo feedback** (transient "Undo: Move photo" toast) | no toast system outside export and media relink (grep toast) | Medium | S (labels already exist in history entries) |
| C12 | **W/H numeric fields with aspect lock** | EditBar shows X, Y, Scale and Rotation only (EditBar.tsx:524-584) | Medium | S |
| C13 | **Hide/show element (eye) in Layers** | no visibility field in `Element` (types/index.ts:20-54) | Medium | M (schema + renderer + export) |
| C14 | **Empty-canvas onboarding hint** ("Drag photos from the Media Pool or drop files here") | no empty-slide guidance in CanvasArea; Layers has one (LayersPanel.tsx:185-203) | Medium | XS |
| C15 | **Shortcut list completeness**: Space-pan, middle-drag, ⌘/pinch-zoom, F/R/S drag modifiers, Alt-wheel and Shift-pan in crop, Enter to apply crop | registry.ts has none of these | Medium | XS (read-only rows) |
| C16 | **Media pool sort/filter** (name, date, "unused only") | no sort or filter UI in MediaPoolPanel.tsx | Medium | S |
| C17 | **Tab reorder by drag and middle-click close** | TabBar.tsx has none | Low-Med | S |
| C18 | **Slide reorder by dragging canvas slide tags** | CanvasSlideIndicators.tsx is click-only (reorder exists only in SlidesPanel) | Low | M |
| C19 | **Export as a single PDF or ZIP, or export the current slide only from the context menu** | export.rs writes PNG/JPEG only | Low-Med | M |
| C20 | **Focus trap and focus return in modals** | Modal.tsx has no focus management | Low (a11y) | S |

**Suggested order:** C2 (B1), C1, C5, C14, C15, C3, C4, C10 (to slide), C6, C7, C11, C12, then C9 as a planned project.
