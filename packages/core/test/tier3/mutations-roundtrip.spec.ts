import { test, expect } from '@playwright/test';

test.describe('DOM mutations — recording roundtrip', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/fixtures/mutations/index.html');
  });

  async function startRecorder(page: import('@playwright/test').Page) {
    await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
      });
      (window as any).__recorder = recorder;
      await recorder.start();
    });
  }

  async function stopAndPlay(page: import('@playwright/test').Page) {
    const sessionId = await page.evaluate(async () => {
      const r = (window as any).__recorder;
      await r.stop();
      return r.getStats().sessionId as string;
    });
    await page.evaluate(async (sid) => {
      const { createPlayer } = await import('@reel/player');
      const container = document.getElementById('player-container')!;
      container.innerHTML = '';
      const player = createPlayer(container, { session: { sessionId: sid } });
      (window as any).__player = player;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('player ready timeout')), 10_000);
        player.on('ready', () => { clearTimeout(t); resolve(); });
        player.on('error', (e: Error) => { clearTimeout(t); reject(e); });
      });
      await player.seek(30_000); // seek to end of recording (30 s >> actual duration; player clamps)
    }, sessionId);
    return page.frameLocator('#player-container iframe');
  }

  test('adding items one at a time replays correct count and order', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#btn-add').click();
    await page.locator('#btn-add').click();
    await page.locator('#btn-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#item-list .list-item').length === 3);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#count')).toHaveText('3');
    const items = iframe.locator('#item-list .list-item .item-text');
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toHaveText('Alpha');
    await expect(items.nth(1)).toHaveText('Beta');
    await expect(items.nth(2)).toHaveText('Gamma');
  });

  test('batch add of 10 items replays correctly', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#btn-add-10').click();
    await page.waitForFunction(() => document.querySelectorAll('#item-list .list-item').length === 10);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#count')).toHaveText('10');
    await expect(iframe.locator('#item-list .list-item')).toHaveCount(10);
  });

  test('add then remove replays correct final count', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#btn-add').click();
    await page.locator('#btn-add').click();
    await page.locator('#btn-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#item-list .list-item').length === 3);
    await page.locator('#btn-remove').click();
    await page.waitForFunction(() => document.querySelectorAll('#item-list .list-item').length === 2);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#count')).toHaveText('2');
    await expect(iframe.locator('#item-list .list-item')).toHaveCount(2);
    // Last item (Gamma) was removed — only Alpha and Beta remain
    const texts = iframe.locator('#item-list .list-item .item-text');
    await expect(texts.nth(0)).toHaveText('Alpha');
    await expect(texts.nth(1)).toHaveText('Beta');
  });

  test('clear all replays empty list', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#btn-add-10').click();
    await page.waitForFunction(() => document.querySelectorAll('#item-list .list-item').length === 10);
    await page.locator('#btn-clear').click();
    await page.waitForFunction(() => document.querySelectorAll('#item-list .list-item').length === 0);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#count')).toHaveText('0');
    await expect(iframe.locator('#item-list .list-item')).toHaveCount(0);
  });

  test('shuffle reorders items deterministically in replay', async ({ page }) => {
    await startRecorder(page);

    // Add 5 items, then shuffle — the LCG in the fixture is deterministic
    for (let i = 0; i < 5; i++) await page.locator('#btn-add').click();
    await page.waitForFunction(() => document.querySelectorAll('#item-list .list-item').length === 5);
    await page.locator('#btn-shuffle').click();

    // Capture the live page order (ground truth for what the player must show)
    const liveOrder = await page.locator('#item-list .list-item .item-text').allTextContents();

    const iframe = await stopAndPlay(page);

    // Player replay must show items in the same shuffled order as the live page
    const replayOrder = await iframe.locator('#item-list .list-item .item-text').allTextContents();
    expect(replayOrder).toEqual(liveOrder);
    expect(replayOrder).toHaveLength(5);
  });
});
