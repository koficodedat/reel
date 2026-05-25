import { test, expect } from '@playwright/test';

const CSP = "worker-src 'self'";

test.describe('CSP-strict external worker strategy — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/test/harness/index.html', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'content-security-policy': CSP,
        },
      });
    });
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('external strategy starts and stops under strict worker-src CSP', async ({ page }) => {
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

  test('blob: URL worker is blocked under worker-src \'self\' CSP', async ({ page }) => {
    const blocked = await page.evaluate(() => new Promise<boolean>((resolve) => {
      document.addEventListener('securitypolicyviolation', (e) => {
        if (e.violatedDirective.startsWith('worker-src')) resolve(true);
      }, { once: true });
      const src = `self.onmessage = function() {};`;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      const w = new Worker(url);
      // terminate and revoke regardless of outcome
      setTimeout(() => {
        w.terminate();
        URL.revokeObjectURL(url);
        resolve(false); // CSP was not enforced
      }, 300);
    }));

    expect(blocked).toBe(true);
  });
});
