import { test, expect } from '@playwright/test';

test.describe('Form — recording roundtrip', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/fixtures/form/index.html');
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

  test('text and email inputs are replayed with correct values', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#fullname').fill('Jane Smith');
    await page.locator('#email').fill('jane@example.com');
    await page.waitForTimeout(200);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#fullname')).toHaveValue('Jane Smith');
    await expect(iframe.locator('#email')).toHaveValue('jane@example.com');
  });

  test('select and radio inputs are replayed correctly', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#country').selectOption('ca');
    await page.locator('#plan-pro').check();
    await page.waitForTimeout(200);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#country')).toHaveValue('ca');
    await expect(iframe.locator('#plan-pro')).toBeChecked();
    await expect(iframe.locator('#plan-starter')).not.toBeChecked();
    await expect(iframe.locator('#plan-team')).not.toBeChecked();
  });

  test('checkbox and textarea are replayed correctly', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#newsletter').check();
    await page.locator('#bio').fill('Building something great.');
    await page.waitForTimeout(200);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#newsletter')).toBeChecked();
    await expect(iframe.locator('#bio')).toHaveValue('Building something great.');
  });

  test('validation error state is replayed', async ({ page }) => {
    await startRecorder(page);

    // Submit with empty name to trigger validation error
    await page.locator('.submit-btn').click();
    await page.waitForTimeout(200);

    const iframe = await stopAndPlay(page);

    // Error message should be visible and input should have invalid class
    await expect(iframe.locator('#fullname-err')).toBeVisible();
    await expect(iframe.locator('#fullname')).toHaveClass(/invalid/);
  });

  test('successful form submission shows success banner in replay', async ({ page }) => {
    await startRecorder(page);

    await page.locator('#fullname').fill('Alice Chen');
    await page.locator('#email').fill('alice@example.com');
    await page.locator('.submit-btn').click();
    await page.waitForTimeout(200);

    const iframe = await stopAndPlay(page);

    await expect(iframe.locator('#success-banner')).toBeVisible();
    await expect(iframe.locator('#reg-form')).not.toBeVisible();
  });
});
