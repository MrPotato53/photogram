import type { Page } from '@playwright/test';
import { test, expect, type EditorDriver } from './fixtures';

/**
 * ⌘Z in the middle of a continuous action (a drag, a resize, a burst of
 * scroll-zoom) must abandon THAT action and put things back where it began.
 * It must never reach past it into history — that reverted an unrelated
 * earlier edit, and the live action then committed on top of the reverted
 * state.
 *
 * Every continuous action goes through services/gestureSession. One test per
 * action: make an earlier edit, start the action, ⌘Z mid-way, finish the
 * pointer movement, then check the action left no trace and the earlier edit
 * survived.
 *
 * Already covered elsewhere with the same rule: element drag, the straighten
 * dial, the crop toolbar's wheel, and number scrubbing.
 */

const MOD = 'ControlOrMeta';
const TWO_PHOTOS = {
  photos: [
    { photo: 'landscape' as const, x: 80, y: 120, width: 420, height: 280 },
    { photo: 'square' as const, x: 560, y: 600, width: 200, height: 200 },
  ],
};

/** Page-space centre of the first visible Konva node matching `selector`. */
async function nodeCenter(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const point = await page.evaluate((sel) => {
    const Konva = window.__e2e!.Konva;
    for (const stage of Konva.stages) {
      const node = stage.findOne(sel);
      if (!node || !node.isVisible()) continue;
      const rect = node.getClientRect();
      const origin = stage.container().getBoundingClientRect();
      return { x: origin.left + rect.x + rect.width / 2, y: origin.top + rect.y + rect.height / 2 };
    }
    return null;
  }, selector);
  if (!point) throw new Error(`No visible Konva node ${selector}`);
  return point;
}

/** Press at `from`, move by (dx, dy), ⌘Z, keep moving, release. */
async function dragWithUndoMidway(page: Page, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
  await page.keyboard.press(`${MOD}+z`);
  await page.mouse.move(from.x + dx * 1.5, from.y + dy * 1.5, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(250);
}

/** An earlier, unrelated edit the undo must not touch: move photo-1 left. */
async function earlierEdit(app: EditorDriver): Promise<number> {
  const depth = await app.undoDepth();
  await app.drag('photo-1', -60, 0);
  // The drag's history entry lands asynchronously.
  await expect.poll(() => app.undoDepth()).toBe(depth + 1);
  const x = (await app.element('photo-1'))!.x;
  expect(x).toBeLessThan(560);
  return x;
}

async function cropModeId(page: Page): Promise<string | null> {
  return page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId);
}

async function enterCrop(app: EditorDriver, page: Page, id = 'photo-0'): Promise<void> {
  await app.click(id);
  await page.keyboard.press('c');
  await expect.poll(() => cropModeId(page)).toBe(id);
}

async function cropHistoryIndex(page: Page): Promise<number> {
  return page.evaluate(() => window.__e2e!.stores.crop.getState().cropHistoryIndex);
}

test.describe('⌘Z cancels the action in progress', () => {
  test('resizing with a handle', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    const movedX = await earlierEdit(app);
    await app.click('photo-0');
    const depth = await app.undoDepth();

    await dragWithUndoMidway(page, await nodeCenter(page, '.bottom-right'), 80, 60);

    const photo = (await app.element('photo-0'))!;
    expect({ x: photo.x, y: photo.y, width: photo.width, height: photo.height }).toEqual({ x: 80, y: 120, width: 420, height: 280 });
    expect((await app.element('photo-1'))!.x).toBe(movedX);
    expect(await app.undoDepth()).toBe(depth);
    // The node on screen is back too, not just the stored frame.
    const box = await app.box('photo-0');
    const control = await app.box('photo-1');
    expect(box.width / box.height).toBeCloseTo(420 / 280, 1);
    expect(box.width / control.width).toBeCloseTo(420 / 200, 1);
  });

  test('rotating with the rotate handle', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    const movedX = await earlierEdit(app);
    await app.click('photo-0');
    const depth = await app.undoDepth();

    await dragWithUndoMidway(page, await nodeCenter(page, '.rotater'), 120, 80);

    expect((await app.element('photo-0'))!.rotation).toBe(0);
    expect((await app.element('photo-1'))!.x).toBe(movedX);
    expect(await app.undoDepth()).toBe(depth);
  });

  test('dragging a crop corner', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await enterCrop(app, page);
    // Earlier crop edit: pull the top-left corner in.
    const corner = await nodeCenter(page, '.crop-corner-top-left');
    await page.mouse.move(corner.x, corner.y);
    await page.mouse.down();
    await page.mouse.move(corner.x + 50, corner.y + 30, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    const afterFirst = await nodeCenter(page, '.crop-corner-top-left');
    const index = await cropHistoryIndex(page);

    await dragWithUndoMidway(page, afterFirst, 60, 40);

    const now = await nodeCenter(page, '.crop-corner-top-left');
    expect(now.x).toBeCloseTo(afterFirst.x, 0);
    expect(now.y).toBeCloseTo(afterFirst.y, 0);
    expect(await cropHistoryIndex(page)).toBe(index);
    expect(await cropModeId(page)).toBe('photo-0');
  });

  test('dragging a crop edge', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await enterCrop(app, page);
    const before = await nodeCenter(page, '.crop-edge-right');
    const index = await cropHistoryIndex(page);

    await dragWithUndoMidway(page, before, -70, 0);

    const now = await nodeCenter(page, '.crop-edge-right');
    expect(now.x).toBeCloseTo(before.x, 0);
    expect(await cropHistoryIndex(page)).toBe(index);
  });

  test('panning the photo inside the crop box', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await enterCrop(app, page);
    const c = await app.center('photo-0');
    await page.mouse.move(c.x, c.y);
    await page.keyboard.down('Alt');
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -120);
    await page.keyboard.up('Alt');
    // Let the zoom burst settle into its own history entry.
    await page.waitForTimeout(600);
    const zoomed = (await app.element('photo-0'))!;
    const index = await cropHistoryIndex(page);

    await dragWithUndoMidway(page, c, 60, 0);

    const now = (await app.element('photo-0'))!;
    expect(now.cropX).toBeCloseTo(zoomed.cropX!, 5);
    expect(now.cropWidth).toBeCloseTo(zoomed.cropWidth!, 5);
    expect(await cropHistoryIndex(page)).toBe(index);
  });

  test('a burst of Option+scroll zoom in crop mode', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await enterCrop(app, page);
    const c = await app.center('photo-0');
    await page.mouse.move(c.x, c.y);
    await page.keyboard.down('Alt');
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
    await page.keyboard.up('Alt');
    // ⌘Z straight away, while the burst is still open.
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(async () => (await app.element('photo-0'))!.cropWidth ?? 1).toBe(1);
    // The burst must not commit later on its own.
    await page.waitForTimeout(600);
    expect((await app.element('photo-0'))!.cropWidth ?? 1).toBe(1);
    expect(await cropModeId(page)).toBe('photo-0');
  });

  test('reordering layers by drag', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    const movedX = await earlierEdit(app);
    await page.keyboard.press('l');
    const rows = page.locator('[data-layer-id]');
    await expect(rows).toHaveCount(2);
    const order = async () => (await app.project()).elements.map((e) => [e.id, e.zIndex]);
    const before = await order();
    const depth = await app.undoDepth();

    const bottom = (await rows.nth(1).locator('[title="Drag to reorder"]').boundingBox())!;
    const top = (await rows.nth(0).boundingBox())!;
    const from = { x: bottom.x + bottom.width / 2, y: bottom.y + bottom.height / 2 };
    await dragWithUndoMidway(page, from, 0, top.y - from.y + 2);

    expect(await order()).toEqual(before);
    expect((await app.element('photo-1'))!.x).toBe(movedX);
    expect(await app.undoDepth()).toBe(depth);
  });

  test('reordering slides by drag', async ({ app, page }) => {
    await app.open({ slides: 2, photos: TWO_PHOTOS.photos });
    const movedX = await earlierEdit(app);
    await page.keyboard.press('s');
    await expect(page.locator('[data-slide-index="1"]')).toBeVisible();
    const slideIds = async () => (await app.project()).slides.map((s) => s.id);
    const before = await slideIds();
    const depth = await app.undoDepth();

    const first = (await page.locator('[data-slide-index="0"]').boundingBox())!;
    const second = (await page.locator('[data-slide-index="1"]').boundingBox())!;
    const from = { x: first.x + first.width / 2, y: first.y + first.height / 2 };
    await dragWithUndoMidway(page, from, second.x + second.width * 0.8 - from.x, 0);

    expect(await slideIds()).toEqual(before);
    expect((await app.element('photo-1'))!.x).toBe(movedX);
    expect(await app.undoDepth()).toBe(depth);
  });

  test('dragging in the colour picker', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await app.click('photo-0');
    await app.click('photo-0', { button: 'right' });
    const initialDepth = await app.undoDepth();
    await page.locator('button', { hasText: /^Add Border/ }).click();
    await expect.poll(() => app.undoDepth()).toBe(initialDepth + 1);
    const colour = (await app.element('photo-0'))!.border!.color;
    const depth = initialDepth + 1;

    const area = (await page.getByRole('slider', { name: 'Saturation and brightness' }).boundingBox())!;
    await dragWithUndoMidway(page, { x: area.x + area.width * 0.2, y: area.y + area.height * 0.2 }, area.width * 0.4, area.height * 0.4);

    expect((await app.element('photo-0'))!.border!.color).toBe(colour);
    expect(await app.undoDepth()).toBe(depth);
    expect((await app.saved()).elements.find((e) => e.id === 'photo-0')!.border!.color).toBe(colour);
  });
});
