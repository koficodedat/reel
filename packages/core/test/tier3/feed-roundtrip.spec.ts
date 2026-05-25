import { test, expect } from '@playwright/test';

test.describe('News feed SPA — navigation roundtrip', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/fixtures/feed/index.html');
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

  test('initial feed view is replayed with all article cards', async ({ page }) => {
    await startRecorder(page);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('.article-card')).toHaveCount(3);
    await expect(iframe.locator('.article-card').nth(0).locator('h3')).toHaveText('The SAB Ring Buffer');
    await expect(iframe.locator('.article-card').nth(1).locator('h3')).toHaveText('Binary Encoding vs JSON');
    await expect(iframe.locator('.article-card').nth(2).locator('h3')).toHaveText('Replay Without Screenshots');
  });

  test('clicking an article card navigates to article view in replay', async ({ page }) => {
    await startRecorder(page);

    // Click the second article card
    await page.locator('.article-card').nth(1).locator('.read-more').click();
    await page.waitForSelector('#view-article');

    const iframe = await stopAndPlay(page);

    // Replay ends at the article detail view
    await expect(iframe.locator('#view-article')).toBeVisible();
    await expect(iframe.locator('#view-feed')).not.toBeVisible();
    await expect(iframe.locator('#article-title')).toHaveText('Binary Encoding vs JSON');
    await expect(iframe.locator('#article-tag')).toHaveText('Performance');
  });

  test('back navigation returns to feed view in replay', async ({ page }) => {
    await startRecorder(page);

    // Navigate to article 3, then back
    await page.locator('.article-card').nth(2).locator('.read-more').click();
    await page.waitForSelector('#view-article');
    await page.locator('.back-link').click();
    await page.waitForSelector('.article-card');

    const iframe = await stopAndPlay(page);

    // Replay ends back at feed view
    await expect(iframe.locator('#view-feed')).toBeVisible();
    await expect(iframe.locator('#view-article')).not.toBeVisible();
    await expect(iframe.locator('.article-card')).toHaveCount(3);
  });
});
