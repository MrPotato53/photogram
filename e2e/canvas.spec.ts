import { test, expect } from './fixtures';

const MOD = 'ControlOrMeta';
const TWO_PHOTOS = {
  photos: [
    { photo: 'landscape' as const, x: 80, y: 120, width: 420, height: 280 },
    { photo: 'square' as const, x: 560, y: 600, width: 300, height: 300 },
  ],
};

test.describe('canvas interactions', () => {
  test('click selects a photo; clicking empty canvas deselects', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await app.click('photo-0');
    expect(await app.selectedId()).toBe('photo-0');
    const box = await app.box('photo-1');
    await page.mouse.click(box.x + box.width + 40, box.y + box.height + 40);
    expect(await app.selectedId()).toBeNull();
  });

  test('dragging moves the photo, records one undo step, saves, and undo restores', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    const before = await app.box('photo-0');
    const depth = await app.undoDepth();
    await app.drag('photo-0', 60, 40);

    const after = await app.box('photo-0');
    expect(after.x - before.x).toBeGreaterThan(40);
    expect(after.y - before.y).toBeGreaterThan(20);
    const moved = (await app.element('photo-0'))!;
    expect(moved.x).toBeGreaterThan(80);

    const saved = await app.saved();
    expect(saved.elements.find((e) => e.id === 'photo-0')!.x).toBe(moved.x);

    await page.keyboard.press(`${MOD}+z`);
    expect(await app.undoDepth()).toBe(depth);
    expect((await app.element('photo-0'))!.x).toBe(80);
  });

  test('a burst of arrow-key nudges is a single undo step', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await app.click('photo-0');
    const depth = await app.undoDepth();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(800); // the nudge session commits 500 ms after the last key
    expect((await app.element('photo-0'))!.x).toBe(86);
    expect(await app.undoDepth()).toBe(depth + 1);
    await page.keyboard.press(`${MOD}+z`);
    expect((await app.element('photo-0'))!.x).toBe(80);
  });

  test('delete removes the photo and undo brings it back', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await app.click('photo-0');
    await page.keyboard.press('Backspace');
    expect(await app.element('photo-0')).toBeUndefined();
    expect((await app.saved()).elements.map((e) => e.id)).toEqual(['photo-1']);
    await page.keyboard.press(`${MOD}+z`);
    expect(await app.element('photo-0')).toBeDefined();
  });

  test('duplicate makes an offset copy with its own asset', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await app.click('photo-0');
    await page.keyboard.press(`${MOD}+d`);
    await expect.poll(async () => (await app.project()).elements.length).toBe(3);
    const project = await app.project();
    const original = project.elements.find((e) => e.id === 'photo-0')!;
    const copy = project.elements.find((e) => !['photo-0', 'photo-1'].includes(e.id))!;
    expect(copy.x - original.x).toBe(20);
    expect(copy.y - original.y).toBe(20);
    expect(copy.assetPath).not.toBe(original.assetPath);
  });

  test('copy and paste adds a copy above every layer', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await app.click('photo-0');
    await page.keyboard.press(`${MOD}+c`);
    await page.keyboard.press(`${MOD}+v`);
    await expect.poll(async () => (await app.project()).elements.length).toBe(3);
    const project = await app.project();
    const pasted = project.elements.find((e) => !['photo-0', 'photo-1'].includes(e.id))!;
    expect(pasted.zIndex).toBeGreaterThan(Math.max(...project.elements.filter((e) => e !== pasted).map((e) => e.zIndex)));
    expect(await app.selectedId()).toBe(pasted.id);
  });

  test('a drag made while a duplicate is still copying its photo survives', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await page.evaluate(() => window.__e2e!.backend.delay('embed_element_asset', 700));
    await app.click('photo-0');
    await page.keyboard.press(`${MOD}+d`);
    await app.drag('photo-1', -80, -60);
    const draggedX = (await app.element('photo-1'))!.x;
    expect(draggedX).toBeLessThan(560);
    await expect.poll(async () => (await app.project()).elements.length, { timeout: 3000 }).toBe(3);
    expect((await app.element('photo-1'))!.x).toBe(draggedX);
    expect((await app.saved()).elements.find((e) => e.id === 'photo-1')!.x).toBe(draggedX);
  });
});

test.describe('lock', () => {
  test('lock from the context menu blocks drag, delete and nudge; unlock restores them', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    // The photo menu acts on the current selection, so select first.
    await app.click('photo-0');
    await app.click('photo-0', { button: 'right' });
    await page.locator('button', { hasText: /^Lock/ }).click();
    expect((await app.element('photo-0'))!.locked).toBe(true);

    await app.drag('photo-0', 80, 0);
    expect((await app.element('photo-0'))!.x).toBe(80);

    await app.click('photo-0');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(700);
    const locked = (await app.element('photo-0'))!;
    expect(locked.x).toBe(80);

    await page.keyboard.press(`${MOD}+Shift+l`);
    expect((await app.element('photo-0'))!.locked).toBe(false);
    await app.drag('photo-0', 80, 0);
    expect((await app.element('photo-0'))!.x).toBeGreaterThan(80);
  });
});

test.describe('edit bar', () => {
  test('X is measured from the left edge of the photo\'s own slide', async ({ app, page }) => {
    await app.open({ slides: 2, photos: [{ photo: 'landscape', x: 864 + 100, y: 200, width: 400, height: 300 }] });
    // Slide 2 is off-screen; select as the Layers panel does.
    await page.evaluate(() => window.__e2e!.stores.element.getState().selectElement('photo-0'));
    const x = page.getByTitle(/X from the left edge of slide 2/).locator('input');
    await expect(x).toHaveValue('100');
    await x.fill('200');
    await x.press('Enter');
    await expect.poll(async () => (await app.element('photo-0'))!.x).toBe(864 + 200);
    expect((await app.saved()).elements[0].x).toBe(864 + 200);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await app.element('photo-0'))!.x).toBe(864 + 100);
  });
});

test.describe('context menus', () => {
  const OVERLAPPING = {
    photos: [
      { photo: 'landscape' as const, x: 100, y: 150, width: 500, height: 340 },
      { photo: 'square' as const, x: 300, y: 300, width: 400, height: 400 },
    ],
  };

  async function openPhotoMenu(app: import('./fixtures').EditorDriver, id: string) {
    await app.click(id);
    await app.click(id, { button: 'right' });
  }

  test('Flip Horizontal mirrors the photo; undo restores it', async ({ app, page }) => {
    await app.open({ photos: [OVERLAPPING.photos[0]] });
    await openPhotoMenu(app, 'photo-0');
    await page.locator('button', { hasText: /^Flip Horizontal/ }).click();
    expect((await app.element('photo-0'))!.flipX).toBe(true);
    await app.expectColour('photo-0', 0.25, 0.25, 'green');
    await page.keyboard.press('ControlOrMeta+z');
    await app.expectColour('photo-0', 0.25, 0.25, 'red');
  });

  test('Bring to Front puts the photo above the one covering it', async ({ app, page }) => {
    await app.open(OVERLAPPING);
    // Click the part of photo-0 that photo-1 doesn't cover.
    const box = await app.box('photo-0');
    await page.mouse.click(box.x + 20, box.y + 20);
    await page.mouse.click(box.x + 20, box.y + 20, { button: 'right' });
    await page.locator('button', { hasText: /^Bring to Front/ }).click();
    const [front, back] = [(await app.element('photo-0'))!, (await app.element('photo-1'))!];
    expect(front.zIndex).toBeGreaterThan(back.zIndex);
    expect((await app.saved()).elements.find((e) => e.id === 'photo-0')!.zIndex).toBe(front.zIndex);
  });

  test('empty-canvas menu: Add Frame, Duplicate Slide and Delete Slide', async ({ app, page }) => {
    await app.open({ photos: [OVERLAPPING.photos[0]] });
    const photo = await app.box('photo-0');
    // Two empty spots: Add Frame puts the new frame where the menu opened.
    const frameSpot = { x: photo.x + 40, y: photo.y + photo.height + 80 };
    const empty = { x: photo.x + photo.width + 40, y: photo.y + photo.height + 300 };
    const openEmptyMenu = () => page.mouse.click(empty.x, empty.y, { button: 'right' });

    await page.mouse.click(frameSpot.x, frameSpot.y, { button: 'right' });
    await page.locator('button', { hasText: /^Add Frame/ }).click();
    await expect.poll(async () => (await app.project()).elements.filter((e) => e.type === 'placeholder').length).toBe(1);

    await openEmptyMenu();
    await page.locator('button', { hasText: /^Duplicate Slide/ }).click();
    await expect.poll(async () => (await app.project()).slides.length).toBe(2);
    expect((await app.project()).elements).toHaveLength(4);

    await openEmptyMenu();
    await page.locator('button', { hasText: /^Delete Slide/ }).click();
    await expect.poll(async () => (await app.project()).slides.length).toBe(1);
    expect((await app.saved()).slides).toHaveLength(1);
  });
});
