import { test, expect } from './fixtures';

const one = (extra: Record<string, unknown> = {}) => ({
  photos: [{ photo: 'landscape' as const, x: 200, y: 300, width: 600, height: 400, ...extra }],
});

test.describe('photo rendering', () => {
  test('an unflipped photo draws red top-left and yellow bottom-right', async ({ app }) => {
    await app.open(one());
    await app.expectColour('photo-0', 0.25, 0.25, 'red');
    await app.expectColour('photo-0', 0.75, 0.75, 'yellow');
  });

  test('flipX mirrors the content inside the frame', async ({ app }) => {
    await app.open(one({ flipX: true }));
    await app.expectColour('photo-0', 0.25, 0.25, 'green');
    await app.expectColour('photo-0', 0.75, 0.25, 'red');
  });

  test('flipY mirrors vertically', async ({ app }) => {
    await app.open(one({ flipY: true }));
    await app.expectColour('photo-0', 0.25, 0.25, 'blue');
  });

  test('a crop window shows only that part of the photo', async ({ app }) => {
    // Right half of the source: green on top, yellow below.
    await app.open(one({ cropX: 0.5, cropY: 0, cropWidth: 0.5, cropHeight: 1, width: 300, height: 400 }));
    await app.expectColour('photo-0', 0.5, 0.25, 'green');
    await app.expectColour('photo-0', 0.5, 0.75, 'yellow');
  });
});

test.describe('crop mode', () => {
  test('C enters crop mode and Escape leaves it with the photo unchanged', async ({ app, page }) => {
    await app.open(one());
    const before = (await app.element('photo-0'))!;
    const depth = await app.undoDepth();
    await app.click('photo-0');
    await page.keyboard.press('c');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBe('photo-0');
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBeNull();
    // Same frame and same visible framing (an absent crop means the whole
    // photo), and nothing added to undo.
    const after = (await app.element('photo-0'))!;
    const framing = (e: typeof after) => ({
      x: e.x, y: e.y, width: e.width, height: e.height, rotation: e.rotation,
      crop: [e.cropX ?? 0, e.cropY ?? 0, e.cropWidth ?? 1, e.cropHeight ?? 1],
      contentRotation: e.contentRotation ?? 0, flipX: !!e.flipX, flipY: !!e.flipY,
    });
    expect(framing(after)).toEqual(framing(before));
    expect(await app.undoDepth()).toBe(depth);
  });

  test('applying crop on a rotated, flipped photo keeps the frame where it was', async ({ app, page }) => {
    await app.open(one({ rotation: 30, flipX: true }));
    const before = (await app.element('photo-0'))!;
    await app.click('photo-0');
    await page.keyboard.press('c');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBe('photo-0');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBeNull();
    const after = (await app.element('photo-0'))!;
    expect(after.x).toBeCloseTo(before.x, 3);
    expect(after.y).toBeCloseTo(before.y, 3);
    expect(after.rotation).toBe(30);
    expect(after.flipX).toBe(true);
  });

  test('a locked photo cannot enter crop mode', async ({ app, page }) => {
    await app.open(one({ locked: true }));
    await page.evaluate(() => window.__e2e!.stores.element.getState().selectElement('photo-0'));
    await page.keyboard.press('c');
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBeNull();
  });
});

test.describe('crop zoom and pan', () => {
  async function enterCrop(app: import('./fixtures').EditorDriver, page: import('@playwright/test').Page) {
    await app.click('photo-0');
    await page.keyboard.press('c');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBe('photo-0');
  }

  test('Option+scroll zooms in, Enter applies it, and one undo takes it back', async ({ app, page }) => {
    await app.open(one());
    const depth = await app.undoDepth();
    await enterCrop(app, page);
    const c = await app.center('photo-0');
    await page.mouse.move(c.x, c.y);
    await page.keyboard.down('Alt');
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -120);
    await page.keyboard.up('Alt');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBeNull();

    const zoomed = (await app.element('photo-0'))!;
    expect(zoomed.cropWidth!).toBeLessThan(0.95);
    expect(zoomed.cropHeight!).toBeLessThan(0.95);
    expect({ x: zoomed.x, y: zoomed.y, width: zoomed.width, height: zoomed.height }).toEqual({ x: 200, y: 300, width: 600, height: 400 });
    expect((await app.saved()).elements[0].cropWidth).toBe(zoomed.cropWidth);
    await expect.poll(() => app.undoDepth()).toBe(depth + 1);

    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await app.element('photo-0'))!.cropWidth ?? 1).toBe(1);
  });

  test('after zooming, dragging the photo pans the crop', async ({ app, page }) => {
    await app.open(one());
    await enterCrop(app, page);
    const c = await app.center('photo-0');
    await page.mouse.move(c.x, c.y);
    await page.keyboard.down('Alt');
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -120);
    await page.keyboard.up('Alt');
    const before = (await app.element('photo-0'))!.cropX!;
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + 60, c.y, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press('Enter');
    const after = (await app.element('photo-0'))!;
    // Inside the crop box, dragging moves the crop window over the photo:
    // dragging right frames more of its right side. The frame keeps its size.
    expect(after.cropX!).toBeGreaterThan(before);
    expect({ width: after.width, height: after.height }).toEqual({ width: 600, height: 400 });
  });
});

test.describe('crop toolbar and cancel', () => {
  async function enterCrop(app: import('./fixtures').EditorDriver, page: import('@playwright/test').Page) {
    await app.click('photo-0');
    await page.keyboard.press('c');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBe('photo-0');
  }

  test('a negative angle can be typed into the angle box', async ({ app, page }) => {
    await app.open(one());
    await enterCrop(app, page);
    const angle = page.getByRole('spinbutton');
    await angle.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('-5');
    await expect(angle).toHaveValue('-5');
    // Leave the box, then apply the crop.
    await page.keyboard.press('Tab');
    await page.mouse.click(5, 300);
    await app.click('photo-0');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBeNull();
    expect((await app.element('photo-0'))!.contentRotation).toBe(-5);
  });

  test('cancelling a crop leaves an uncropped photo exactly as it was', async ({ app, page }) => {
    await app.open(one());
    const saves = () => page.evaluate(() => window.__e2e!.backend.callsOf('update_project').length);
    const savesBefore = await saves();
    await enterCrop(app, page);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => window.__e2e!.stores.crop.getState().cropModeElementId)).toBeNull();
    const element = (await app.element('photo-0'))!;
    for (const key of ['cropX', 'cropY', 'cropWidth', 'cropHeight']) expect(element).not.toHaveProperty(key);
    // Nothing changed, so nothing needed saving (counted before app.saved(),
    // which forces a write of its own).
    await page.waitForTimeout(700);
    expect(await saves()).toBe(savesBefore);
    const saved = await app.saved();
    for (const key of ['cropX', 'cropY', 'cropWidth', 'cropHeight']) expect(saved.elements[0]).not.toHaveProperty(key);
  });
});
