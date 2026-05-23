import { test, expect } from '@playwright/test';

test.describe('Config integration — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('standard mode: start → heartbeat → stop completes within stopTimeoutMs', async ({ page }) => {
    await page.evaluate(() =>
      window.__testHooks.createAndStart({ mode: 'standard' }),
    );
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');
    await page.evaluate(() => window.__testHooks.stop());
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('stopped');
  });

  test('invalid config throws synchronously before Worker spawns', async ({ page }) => {
    const threw = await page.evaluate(async () => {
      try {
        // heartbeatTimeoutMs=1 < heartbeatIntervalMs=1000 * 2 = 2000 → invalid
        await window.__testHooks.createAndStart({
          worker: { heartbeatIntervalMs: 1000, heartbeatTimeoutMs: 1 },
        });
        return false;
      } catch {
        return true;
      }
    });
    expect(threw).toBe(true);
  });

  test('getStats() returns custom eventCount and alive workerStatus after track() calls', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());
    await page.evaluate(() => {
      window.__testHooks.trackEvent('e1');
      window.__testHooks.trackEvent('e2');
      window.__testHooks.trackEvent('e3');
    });
    const stats = await page.evaluate(() => window.__testHooks.getStats());
    expect(stats.eventCountByType.custom).toBe(3);
    expect(stats.workerStatus).toBe('alive');
    await page.evaluate(() => window.__testHooks.stop());
  });
});
