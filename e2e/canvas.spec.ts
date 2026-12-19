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

test.describe('right-click selects the photo under the cursor', () => {
  test('with another photo selected, the menu acts on the right-clicked one', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await app.click('photo-0');
    await app.click('photo-1', { button: 'right' });
    expect(await app.selectedId()).toBe('photo-1');
    await page.locator('button', { hasText: /^Flip Horizontal/ }).click();
    expect((await app.element('photo-1'))!.flipX).toBe(true);
    expect((await app.element('photo-0'))!.flipX).toBeFalsy();
  });

  test('with nothing selected, right-clicking a photo opens its menu', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await app.click('photo-0', { button: 'right' });
    expect(await app.selectedId()).toBe('photo-0');
    await page.locator('button', { hasText: /^Duplicate(?! as)/ }).click();
    await expect.poll(async () => (await app.project()).elements.length).toBe(3);
    const copy = (await app.project()).elements.find((e) => !['photo-0', 'photo-1'].includes(e.id))!;
    expect(copy.x).toBe(80 + 20);
  });
});

test.describe('F-fill', () => {
  test('a tilted photo fills the area upright, keeping its straighten angle and flip', async ({ app, page }) => {
    await app.open({
      photos: [{ photo: 'landscape', x: 300, y: 400, width: 300, height: 200, rotation: 20, contentRotation: 5, flipX: true }],
    });
    const c = await app.center('photo-0');
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + 10, c.y + 10, { steps: 3 });
    await page.keyboard.down('f');
    await page.mouse.move(c.x + 40, c.y + 30, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('f');

    await expect.poll(async () => (await app.element('photo-0'))!.width).toBe(864);
    const filled = (await app.element('photo-0'))!;
    expect({ x: filled.x, y: filled.y, height: filled.height, rotation: filled.rotation }).toEqual({ x: 0, y: 0, height: 1080, rotation: 0 });
    expect(filled.contentRotation).toBe(5);
    expect(filled.flipX).toBe(true);
    expect((await app.saved()).elements[0].rotation).toBe(0);
  });
});

test.describe('focusing a rotated photo', () => {
  test('goes to the slide the photo is actually on', async ({ app, page }) => {
    // Rotated 90° about its top-left corner, so it sits LEFT of x: its
    // footprint spans 1178–1778 (slide 2), while x + width/2 is on slide 3.
    await app.open({ slides: 3, photos: [{ photo: 'landscape', x: 1778, y: 200, width: 400, height: 600, rotation: 90 }] });
    await page.evaluate(() => window.__e2e!.stores.element.getState().focusElement('photo-0'));
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.slide.getState().currentSlideIndex)).toBe(1);
    // And scrolls it into view.
    await expect
      .poll(async () => {
        const b = await app.box('photo-0');
        const width = await page.evaluate(() => window.innerWidth);
        return b.x + b.width / 2 > 0 && b.x + b.width / 2 < width;
      })
      .toBe(true);
  });
});

test.describe('duplicate slide', () => {
  test('copies only the photos that belong to the slide', async ({ app, page }) => {
    await app.open({
      slides: 3,
      photos: [
        // Belongs to slide 1, hangs into slide 2.
        { photo: 'landscape', x: 600, y: 100, width: 400, height: 300, id: 'left' },
        // Belongs to slide 2.
        { photo: 'square', x: 1000, y: 500, width: 300, height: 300, id: 'own' },
        // Belongs to slide 3, hangs into slide 2.
        { photo: 'portrait', x: 1600, y: 300, width: 400, height: 500, id: 'right' },
      ],
    });
    await page.evaluate(() => window.__e2e!.stores.slide.getState().duplicateSlide(1));
    await expect.poll(async () => (await app.project()).slides.length).toBe(4);
    const project = await app.project();
    expect(project.elements).toHaveLength(4);
    const copy = project.elements.find((e) => !['left', 'own', 'right'].includes(e.id))!;
    expect({ x: copy.x, y: copy.y }).toEqual({ x: 1000 + 864, y: 500 });
    expect(copy.assetPath).not.toBe(project.elements.find((e) => e.id === 'own')!.assetPath);
    expect(project.elements.find((e) => e.id === 'left')!.x).toBe(600);
    expect(project.elements.find((e) => e.id === 'right')!.x).toBe(1600 + 864);
  });
});

test.describe('copies of a photo get their own image file', () => {
  test('even when the original file has been moved, from the photo\'s own copy', async ({ app, page }) => {
    await app.open(TWO_PHOTOS);
    await page.evaluate(() => {
      const backend = window.__e2e!.backend;
      backend.missingFiles.add(backend.photoPath('landscape'));
    });
    await app.click('photo-0');
    await page.keyboard.press(`${MOD}+d`);
    await expect.poll(async () => (await app.project()).elements.length).toBe(3);
    const project = await app.project();
    const original = project.elements.find((e) => e.id === 'photo-0')!;
    const copy = project.elements.find((e) => !['photo-0', 'photo-1'].includes(e.id))!;
    expect(copy.assetPath).toBeTruthy();
    expect(copy.assetPath).not.toBe(original.assetPath);
    await app.waitForImage(copy.id);
    await app.expectColour(copy.id, 0.25, 0.25, 'red');
  });

  test('pasting into another project adds the photo to that project\'s media pool', async ({ app, page }) => {
    await app.open(TWO_PHOTOS, { also: [{ name: 'Elsewhere', photos: [] }] });
    await app.click('photo-0');
    await page.keyboard.press(`${MOD}+c`);
    await page.locator('[data-tab-id]').first().click();
    await page.getByText('Elsewhere', { exact: true }).dblclick();
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.project.getState().project?.name)).toBe('Elsewhere');
    await page.mouse.click(400, 400);
    await page.keyboard.press(`${MOD}+v`);
    await expect.poll(async () => (await app.project()).elements.length).toBe(1);

    const project = await app.project();
    const pasted = project.elements[0];
    expect(project.mediaPool).toHaveLength(1);
    expect(project.mediaPool[0].fileName).toBe('landscape.png');
    expect(pasted.mediaId).toBe(project.mediaPool[0].id);
    expect((await app.saved()).mediaPool).toHaveLength(1);
  });
});

test.describe('canvas stays aligned with the page', () => {
  // Konva content must sit exactly on the DOM slide backdrop: the Layer's
  // screen origin equals the stage box's left margin / top. React's dev
  // double-mount rebuilt the Konva Stage at its first-render size and the
  // photos sat 24px left / 30px up until the next scroll.
  async function misalignment(page: import('@playwright/test').Page) {
    return page.evaluate(() => {
      const stage = window.__e2e!.Konva.stages.find((s) => s.container().isConnected)!;
      const box = stage.container().getBoundingClientRect();
      const host = stage.container().parentElement!.getBoundingClientRect();
      const layer = stage.getLayers()[0];
      return { dx: box.left + layer.x() - (host.left + 24), dy: box.top + layer.y() - host.top };
    });
  }

  const ALPHA = { name: 'Alpha', slides: 3, photos: [{ id: 'p1', photo: 'landscape' as const, x: 1000, y: 300, width: 500, height: 400 }] };
  const BETA = { name: 'Beta', photos: [{ id: 'b1', photo: 'square' as const, x: 100, y: 100, width: 300, height: 300 }] };

  test('when a project opens', async ({ app, page }) => {
    await app.open(ALPHA);
    await page.waitForTimeout(300);
    const { dx, dy } = await misalignment(page);
    expect(Math.abs(dx)).toBeLessThan(1);
    expect(Math.abs(dy)).toBeLessThan(1);
  });

  test('when switching back to a project', async ({ app, page }) => {
    await app.open(ALPHA, { also: [BETA] });
    await page.mouse.move(600, 400);
    await page.mouse.wheel(500, 0);
    await page.waitForTimeout(400);
    await page.locator('[data-tab-id]').first().click();
    await page.getByText('Beta', { exact: true }).dblclick();
    await app.waitForImage('b1');
    await page.locator('[data-tab-id]').filter({ hasText: 'Alpha' }).click();
    await app.waitForImage('p1');
    await page.waitForTimeout(300);
    const { dx, dy } = await misalignment(page);
    expect(Math.abs(dx)).toBeLessThan(1);
    expect(Math.abs(dy)).toBeLessThan(1);
  });
});
