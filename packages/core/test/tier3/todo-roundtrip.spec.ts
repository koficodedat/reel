import { test, expect } from '@playwright/test';

/**
 * Records real user interactions on the Todo SPA fixture using the full
 * SAB → Worker → IDB pipeline (strategy: 'external'), then replays in the
 * player and asserts iframe content via page.frameLocator().
 *
 * These tests are visual: Playwright's trace viewer shows the iframe state.
 * Run with --ui or --headed to watch the replay render.
 */
test.describe('Todo SPA — recording roundtrip', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/fixtures/todo/index.html');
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

  test('added todo appears in replay after seek', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#new-todo').fill('Buy oat milk');
    await page.locator('#add-btn').click();
    await page.waitForSelector('#todo-list .todo-item');

    const iframe = await stopAndPlay(page);

    // The player's iframe should show the todo item that was added
    await expect(iframe.locator('#todo-list .todo-item label')).toHaveText('Buy oat milk');
    // Item should be active (not done) — no strikethrough class
    await expect(iframe.locator('#todo-list .todo-item')).not.toHaveClass(/done/);
  });

  test('completed todo shows as done in replay', async ({ page }) => {
    await startRecorder(page);

    // Add a todo
    await page.locator('#new-todo').fill('Write tests');
    await page.locator('#add-btn').click();
    await page.waitForSelector('#todo-list .todo-item');

    // Complete it
    await page.locator('#todo-list .todo-item input[type=checkbox]').check();
    await page.waitForSelector('#todo-list .todo-item.done');

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#todo-list .todo-item label')).toHaveText('Write tests');
    await expect(iframe.locator('#todo-list .todo-item')).toHaveClass(/done/);
  });

  test('multiple todos and delete replay correctly', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#new-todo').fill('Item Alpha');
    await page.locator('#add-btn').click();
    await page.locator('#new-todo').fill('Item Beta');
    await page.locator('#add-btn').click();
    await page.locator('#new-todo').fill('Item Gamma');
    await page.locator('#add-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('#todo-list .todo-item').length === 3);

    // Delete the second item (Beta)
    await page.locator('#todo-list .todo-item').nth(1).locator('.delete-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('#todo-list .todo-item').length === 2);

    const iframe = await stopAndPlay(page);

    const items = iframe.locator('#todo-list .todo-item label');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toHaveText('Item Alpha');
    await expect(items.nth(1)).toHaveText('Item Gamma');
  });

  test('hash-route filter navigation is replayed', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#new-todo').fill('Active task');
    await page.locator('#add-btn').click();
    await page.locator('#new-todo').fill('Done task');
    await page.locator('#add-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('#todo-list .todo-item').length === 2);

    // Complete the second task
    await page.locator('#todo-list .todo-item').nth(1).locator('input[type=checkbox]').check();
    await page.waitForSelector('#todo-list .todo-item.done');

    // Navigate to Active filter
    await page.locator('#filter-active').click();
    await page.waitForFunction(() => document.querySelectorAll('#todo-list .todo-item').length === 1);

    const iframe = await stopAndPlay(page);

    // Replay ends at the Active filter view — only "Active task" visible
    const items = iframe.locator('#todo-list .todo-item label');
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveText('Active task');
  });
});
