import { test, expect } from '@playwright/test';

test.describe('CSP-strict external worker strategy — Tier 2', () => {
  test('external strategy starts and stops under strict worker-src CSP', async ({ page }) => {
    await page.route('**/test/harness/index.html', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'content-security-policy': "worker-src 'self'",
        },
      });
    });
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');

    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: {
          strategy: 'external',
          url: '/test/harness/test-worker.ts',
        },
      });
      await recorder.start();
      const stateAfterStart = recorder.getState();
      await recorder.stop();
      return {
        stateAfterStart,
        stateFinal: recorder.getState(),
      };
    });

    expect(result.stateAfterStart).toBe('recording');
    expect(result.stateFinal).toBe('stopped');
  });

  test('blob: worker is blocked under strict worker-src CSP', async ({ page }) => {
    await page.route('**/test/harness/index.html', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'content-security-policy': "worker-src 'self'",
        },
      });
    });
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');

    const blocked = await page.evaluate(async () => {
      const src = `self.onmessage = function() {};`;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      return new Promise<boolean>((resolve) => {
        const w = new Worker(url);
        w.onerror = () => resolve(true); // CSP blocked it
        setTimeout(() => resolve(false), 1000); // did not block
      });
    });

    expect(blocked).toBe(true);
  });
});
