# UI tests

Headless WebKit (Playwright) against the real frontend, with the Tauri backend replaced by an in-page fake (`src/testing/fakeBackend.ts`). Nothing opens on screen and the mouse is never taken over.

```
npm run e2e                      # everything (~30 s)
npm run e2e -- --ui              # watch / step through tests
npm run e2e -- -g "export"       # tests whose name matches
PERF=1 npm run e2e -- export-perf  # opt-in: 32 × 24 MP photo export, fails on any >250 ms freeze
```

When a test fails, Playwright keeps a screenshot and a trace in `test-results/`.

## What each spec covers, and what can interfere

| Spec | Covers | Interference tested |
|---|---|---|
| `canvas` | select, drag, nudge, delete, duplicate, copy/paste, lock, the edit bar's slide-relative X, context menus, right-click selects, F-fill of a tilted photo, focusing a rotated photo, Duplicate Slide copies only the slide's own photos, copies get their own file (even with the original moved), paste into another project adds the media | an edit while a slow asset copy is still running |
| `crop` | flipped/rotated rendering, enter/cancel/apply, zoom, moving the crop window, typing a negative angle, cancel leaves an uncropped photo untouched and unsaved | lock blocks crop |
| `media` | import, drag onto the canvas, deleting in-use media leaves empty frames (one undo restores), the empty-area menu, the relink message, JPEG/PNG-only pickers | leaving the project during a slow import; the panel redrawing while the relink message waits to close |
| `undo-gestures` | ⌘Z mid-action cancels that action and keeps the earlier edit: resize, rotate, crop corner/edge/box drag, crop zoom burst, layer and slide reordering, colour drag | the action is still in progress when undo arrives |
| `saves` | failing save → indicator → self-heal, disk-full message, instant slide actions | going Home / closing the tab right after an edit; a failing save while switching projects; deleting a project whose save is failing |
| `export` | file names, pixels of every exported file, JPEG, subsets, missing photo, disk full, blank-render guard, the fallback without OffscreenCanvas, responsiveness | — |
| `export-interference` | the export still finishes with the right pixels | going Home, switching projects, closing its tab, editing, undo, deleting the project, two exports at once, cancelling and exporting again, quitting (with and without an export or failing saves) |
| `theme` | the Preferences theme switch | — |

Exported files are always decoded and checked pixel by pixel (`exportHelpers.ts`). Checking only file names is how blank slides slipped through before.

## Keeping the fake honest

The fake backend must behave like the Rust commands. For example, `import_media_files` returns the new items but doesn't write the project, just like the real command. A fake that does more than the real backend hides bugs.
