import { test, expect } from './fixtures';

/**
 * Media pool (split out of MediaPoolPanel into panels/media/* and
 * hooks/media/*): import, drag onto the canvas, delete.
 *
 * Interference: importing is a slow backend round trip, so the user can
 * leave the project before it returns — the media must land in the project
 * it was imported into, never the one now open.
 */

const ONE_PHOTO = { name: 'Pool', photos: [{ photo: 'landscape' as const, x: 100, y: 200, width: 600, height: 400 }] };

async function importViaButton(page: import('@playwright/test').Page, names: string[]): Promise<void> {
  await page.evaluate((files) => {
    const backend = window.__e2e!.backend;
    backend.queueDialog(files.map((f) => backend.photoPath(f)));
  }, names);
  await page.getByText('+ Import Media').click();
}

test('importing adds the photo to the pool and saves it', async ({ app, page }) => {
  await app.open(ONE_PHOTO);
  await importViaButton(page, ['square']);
  await expect(page.getByTitle('square.png')).toBeVisible();
  const saved = await app.saved();
  expect(saved.mediaPool.map((m) => m.fileName)).toContain('square.png');
});

test('dragging a pool photo onto the canvas places it there; undo removes it', async ({ app, page }) => {
  await app.open(ONE_PHOTO);
  await importViaButton(page, ['square']);
  const tile = page.getByTitle('square.png');
  await expect(tile).toBeVisible();
  const from = (await tile.boundingBox())!;
  const target = await app.box('photo-0');
  // Drop on empty slide area below the existing photo.
  const drop = { x: target.x + target.width / 2, y: target.y + target.height + 120 };
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 40, { steps: 4 });
  await page.mouse.move(drop.x, drop.y, { steps: 10 });
  await page.mouse.up();

  await expect.poll(async () => (await app.project()).elements.length).toBe(2);
  const placed = (await app.project()).elements.find((e) => e.id !== 'photo-0')!;
  expect(placed.type).toBe('photo');
  // Dropped below the existing photo (which spans y 200–600), centred on the cursor.
  expect(placed.y + placed.height / 2).toBeGreaterThan(600);
  await app.waitForImage(placed.id);
  await app.expectColour(placed.id, 0.25, 0.25, 'red');
  expect((await app.saved()).elements).toHaveLength(2);

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await app.project()).elements.length).toBe(1);
});

/**
 * The pool lists every image the project uses, so deleting an image that
 * photos use turns those photos into empty frames: same place, size, tilt
 * and border, no image. One undo brings back both.
 */
test('deleting media that is on the canvas asks first, leaves empty frames; one undo restores', async ({ app, page }) => {
  await app.open({
    name: 'Pool',
    photos: [{ photo: 'landscape', x: 100, y: 200, width: 600, height: 400, rotation: 10, border: { width: 12, color: '#ff0000' } }],
  });
  const before = (await app.element('photo-0'))!;
  const depth = await app.undoDepth();
  await page.getByTitle('landscape.png').click();
  await page.keyboard.press('Backspace');
  await expect(page.getByText(/become empty frames/)).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => (await app.project()).mediaPool.length).toBe(0);

  const frame = (await app.element('photo-0'))!;
  expect(frame.type).toBe('placeholder');
  expect(frame.mediaId).toBeUndefined();
  expect(frame.assetPath).toBeUndefined();
  expect({ x: frame.x, y: frame.y, width: frame.width, height: frame.height, rotation: frame.rotation, border: frame.border })
    .toEqual({ x: 100, y: 200, width: 600, height: 400, rotation: 10, border: { width: 12, color: '#ff0000' } });
  const saved = await app.saved();
  expect(saved.mediaPool).toHaveLength(0);
  expect(saved.elements[0].type).toBe('placeholder');
  await expect.poll(() => app.undoDepth()).toBe(depth + 1);

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await app.project()).mediaPool.length).toBe(1);
  expect(await app.element('photo-0')).toEqual(before);
  await app.waitForImage('photo-0');
  await app.expectColour('photo-0', 0.3, 0.3, 'red');
});

test('deleting media no photo uses just removes it', async ({ app, page }) => {
  await app.open(ONE_PHOTO);
  await importViaButton(page, ['square']);
  await page.getByTitle('square.png').click();
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await app.project()).mediaPool.map((m) => m.fileName)).toEqual(['landscape.png']);
  expect((await app.element('photo-0'))!.type).toBe('photo');
});

test('cancelling the delete dialog keeps the media and its photo', async ({ app, page }) => {
  await app.open(ONE_PHOTO);
  await page.getByTitle('landscape.png').click();
  await page.keyboard.press('Backspace');
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect((await app.project()).mediaPool).toHaveLength(1);
  expect((await app.project()).elements).toHaveLength(1);
});

test('leaving the project during a slow import puts the media in the right project', async ({ app, page }) => {
  await app.open(ONE_PHOTO, { also: [{ name: 'Elsewhere', photos: [] }] });
  await page.evaluate(() => window.__e2e!.backend.delay('import_media_files', 800));
  await importViaButton(page, ['square']);
  await page.locator('[data-tab-id]').first().click();
  await page.getByText('Elsewhere', { exact: true }).dblclick();
  await expect.poll(() => page.evaluate(() => window.__e2e!.stores.project.getState().project?.name)).toBe('Elsewhere');
  await page.waitForTimeout(1200);

  expect((await app.project()).mediaPool).toHaveLength(0);
  const pool = await page.evaluate(() => {
    const { backend, stores } = window.__e2e!;
    const id = stores.projects.getState().projects.find((p) => p.name === 'Pool')!.id;
    return backend.savedProject(id)!.mediaPool.map((m) => m.fileName);
  });
  expect(pool).toContain('square.png');
});

test('the empty-area menu never pops up later on its own', async ({ app, page }) => {
  await app.open(ONE_PHOTO);
  // Nothing is missing, so right-clicking empty pool space shows no menu.
  const tile = (await page.getByTitle('landscape.png').boundingBox())!;
  await page.mouse.click(tile.x + 10, tile.y + tile.height + 60, { button: 'right' });
  await expect(page.getByText(/missing item/)).toHaveCount(0);
  // A file then goes missing: no menu may appear without a click.
  await page.evaluate(() => {
    const backend = window.__e2e!.backend;
    backend.missingFiles.add(backend.photoPath('square'));
  });
  await importViaButton(page, ['square']);
  await expect(page.getByTitle('square.png')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByText(/missing item/)).toHaveCount(0);
});

test('a clean relink message closes by itself even while the panel keeps redrawing', async ({ app, page }) => {
  await app.open(ONE_PHOTO);
  await page.evaluate(() => {
    const backend = window.__e2e!.backend;
    backend.missingFiles.add(backend.photoPath('square'));
    backend.bulkRelinkStatus = 'exact';
  });
  await importViaButton(page, ['square']);
  await expect(page.getByTitle('square.png')).toBeVisible();
  const tile = (await page.getByTitle('square.png').boundingBox())!;
  await page.mouse.click(tile.x + 10, tile.y + tile.height + 60, { button: 'right' });
  await page.evaluate(() => window.__e2e!.backend.queueDialog('/Users/test/Found'));
  await page.getByText(/missing item.*choose folder/).click();
  await expect(page.getByText(/^Relinked 1 of 1/)).toBeVisible();

  // Redraw the panel every 400 ms (any project change does), as thumbnails
  // arriving would.
  await page.evaluate(() => {
    const store = window.__e2e!.stores.project;
    const timer = setInterval(() => store.setState({ project: { ...store.getState().project! } }), 400);
    setTimeout(() => clearInterval(timer), 8000);
  });
  await expect(page.getByText(/^Relinked 1 of 1/)).toHaveCount(0, { timeout: 6000 });
});

test('image pickers offer JPEG and PNG, not TIFF', async ({ app, page }) => {
  await app.open(ONE_PHOTO);
  // Import picker.
  await page.evaluate(() => window.__e2e!.backend.queueDialog(null));
  await page.getByText('+ Import Media').click();
  // Bulk relink "choose files" picker.
  await page.evaluate(() => {
    const backend = window.__e2e!.backend;
    backend.missingFiles.add(backend.photoPath('square'));
  });
  await importViaButton(page, ['square']);
  await expect(page.getByTitle('square.png')).toBeVisible();
  const tile = (await page.getByTitle('square.png').boundingBox())!;
  await page.mouse.click(tile.x + 10, tile.y + tile.height + 60, { button: 'right' });
  await page.evaluate(() => window.__e2e!.backend.queueDialog(null));
  await page.getByText(/missing item.*choose files/).click();
  await page.waitForTimeout(200);

  const filters = await page.evaluate(() =>
    window.__e2e!.backend.callsOf('plugin:dialog|open').map((args) => JSON.stringify(args))
  );
  expect(filters.length).toBeGreaterThanOrEqual(3);
  for (const f of filters.filter((f) => f.includes('extensions'))) {
    expect(f).toContain('"png"');
    expect(f).toContain('"jpg"');
    expect(f).not.toMatch(/"tiff?"/);
  }
});
