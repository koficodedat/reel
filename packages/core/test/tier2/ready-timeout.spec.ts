import { test, expect } from '@playwright/test';

test.describe('Worker ready timeout — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('silent worker causes start() to reject with worker-init-timeout within readyTimeoutMs', async ({ page }) => {
    const result = await page.evaluate(async () => {
      // A worker that never posts 'ready'
      const src = `self.onmessage = function() {};`; // stays silent
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));

      const recorder = window.__recorder = (await import('../../src/index.js')).createRecorder({
        worker: {
          strategy: 'provided',
          factory: () => new Worker(url),
          readyTimeoutMs: 200,
        },
      });

      try {
        await recorder.start();
        return { threw: false, state: recorder.getState() };
      } catch (e: any) {
        return { threw: true, code: e.code, state: recorder.getState() };
      }
    });

    expect(result.threw).toBe(true);
    expect(result.code).toBe('worker-init-timeout');
    expect(result.state).toBe('stopped');
  });
});
