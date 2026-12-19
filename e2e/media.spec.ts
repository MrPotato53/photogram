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
 * Current behaviour, pinned: deleting a pool item that photos on the canvas
 * use removes the pool item only. The placed photos own their image files
 * and keep showing. (The dialog's wording says they'd be removed too — an
 * open question for the product, see the report.)
 */
test('deleting media that is on the canvas asks first, removes the pool item; undo restores', async ({ app, page }) => {
  await app.open(ONE_PHOTO);
  await page.getByTitle('landscape.png').click();
  await page.keyboard.press('Backspace');
  await expect(page.getByText('This media is currently used on the canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => (await app.project()).mediaPool.length).toBe(0);
  expect((await app.saved()).mediaPool).toHaveLength(0);
  expect((await app.project()).elements).toHaveLength(1);
  await app.expectColour('photo-0', 0.25, 0.25, 'red');

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await app.project()).mediaPool.length).toBe(1);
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
