import { test, expect } from './fixtures';

const PHOTOS = {
  photos: [
    { photo: 'landscape' as const, x: 80, y: 120, width: 420, height: 280 },
    { photo: 'square' as const, x: 560, y: 600, width: 300, height: 300 },
  ],
};

test('a failing save shows the indicator, keeps the edit, and heals itself', async ({ app, page }) => {
  await app.open(PHOTOS);
  await page.evaluate(() => window.__e2e!.backend.failNext('update_project', 2));
  await app.click('photo-0');
  await page.keyboard.press('Backspace');

  const indicator = page.getByText('Not saved · retrying');
  await expect(indicator).toBeVisible();
  expect(await app.element('photo-0')).toBeUndefined();

  // Retries at 1 s then 2 s; the third attempt lands.
  await expect(indicator).toBeHidden({ timeout: 10_000 });
  const saved = await page.evaluate(() => {
    const e2e = window.__e2e!;
    return e2e.backend.savedProject(e2e.stores.project.getState().project!.id)!;
  });
  expect(saved.elements.map((e) => e.id)).toEqual(['photo-1']);
});

test('the disk-full reason is explained on hover', async ({ app, page }) => {
  await app.open(PHOTOS);
  await page.evaluate(() => window.__e2e!.backend.failNext('update_project', 50));
  await app.click('photo-0');
  await page.keyboard.press('Backspace');
  const indicator = page.getByRole('button', { name: /Not saved/ });
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAttribute('title', /Your disk is full\./);
});

test('slide actions apply instantly and two quick adds both land', async ({ app, page }) => {
  await app.open(PHOTOS);
  await page.keyboard.press('ControlOrMeta+t');
  await page.keyboard.press('ControlOrMeta+t');
  await expect.poll(async () => (await app.project()).slides.length).toBe(3);
  expect((await app.saved()).slides).toHaveLength(3);
});

/**
 * Leaving or removing a project while its save is pending or failing.
 * The saver keeps every project's latest copy in memory until it lands, so:
 *   leaving (Home, another project, closing the tab) must not drop an edit;
 *   a failing save keeps retrying after the user has left the project;
 *   deleting the project ends its retries instead of failing forever;
 *   a slow save from the project you left can't overwrite the one you're in.
 */
test.describe('saves when leaving the project', () => {
  async function savedByName(page: import('@playwright/test').Page, name: string) {
    return page.evaluate((projectName) => {
      const { backend, stores } = window.__e2e!;
      const id = stores.projects.getState().projects.find((p) => p.name === projectName)?.id;
      return id ? backend.savedProject(id) : undefined;
    }, name);
  }

  test('an edit right before going Home is saved', async ({ app, page }) => {
    await app.open({ name: 'Left', ...PHOTOS });
    await page.evaluate(() => window.__e2e!.backend.delay('update_project', 400));
    await app.click('photo-0');
    await page.keyboard.press('Backspace');
    await page.locator('[data-tab-id]').first().click();
    await expect.poll(async () => (await savedByName(page, 'Left'))?.elements.length).toBe(1);
  });

  test('an edit right before closing the tab is saved', async ({ app, page }) => {
    await app.open({ name: 'Closed', ...PHOTOS });
    await page.evaluate(() => window.__e2e!.backend.delay('update_project', 400));
    await app.click('photo-0');
    await page.keyboard.press('Backspace');
    await page.locator('[data-tab-id]').nth(1).hover();
    await page.getByRole('button', { name: 'Close Closed' }).click();
    await expect.poll(async () => (await savedByName(page, 'Closed'))?.elements.length).toBe(1);
  });

  test('a failing save keeps retrying after switching projects, and both projects save', async ({ app, page }) => {
    await app.open({ name: 'First', ...PHOTOS }, { also: [{ name: 'Second', ...PHOTOS }] });
    await page.evaluate(() => window.__e2e!.backend.failNext('update_project', 2));
    await app.click('photo-0');
    await page.keyboard.press('Backspace');
    await expect(page.getByText('Not saved · retrying')).toBeVisible();

    await page.locator('[data-tab-id]').first().click();
    await page.getByText('Second', { exact: true }).dblclick();
    await app.waitForImage('photo-1');
    await app.click('photo-1');
    await page.keyboard.press('Backspace');

    await expect.poll(async () => (await savedByName(page, 'First'))?.elements.map((e) => e.id), { timeout: 10_000 }).toEqual(['photo-1']);
    await expect.poll(async () => (await savedByName(page, 'Second'))?.elements.map((e) => e.id)).toEqual(['photo-0']);
    await expect(page.getByText('Not saved · retrying')).toBeHidden({ timeout: 10_000 });
  });

  test('deleting a project whose save is failing stops the retries and clears the warning', async ({ app, page }) => {
    await app.open({ name: 'Doomed', ...PHOTOS });
    await page.evaluate(() => window.__e2e!.backend.failNext('update_project', 50));
    await app.click('photo-0');
    await page.keyboard.press('Backspace');
    await expect(page.getByText('Not saved · retrying')).toBeVisible();

    await page.locator('[data-tab-id]').first().click();
    await page.getByRole('button', { name: 'Project options' }).first().click();
    await page.locator('button', { hasText: /^Delete$/ }).first().click();
    await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
    await expect(page.getByText('Not saved · retrying')).toBeHidden({ timeout: 5_000 });
    expect(await page.evaluate(() => window.__e2e!.stores.saveStatus.getState().failure)).toBeNull();
  });
});
