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
    const result = await page.evaluate(async () => {
      try {
        // heartbeatTimeoutMs=1 < heartbeatIntervalMs=1000 * 2 = 2000 → invalid
        await window.__testHooks.createAndStart({
          worker: { heartbeatIntervalMs: 1000, heartbeatTimeoutMs: 1 },
        });
        return { threw: false, code: null as string | null };
      } catch (e: any) {
        return { threw: true, code: (e?.code ?? null) as string | null };
      }
    });
    expect(result.threw).toBe(true);
    expect(result.code).toBe('invalid-config');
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

  test('getStats().workerLastHeartbeatTs is a main-thread timestamp within heartbeatTimeoutMs', async ({ page }) => {
    // Use a short heartbeatIntervalMs so the monitor observes a value change quickly.
    await page.evaluate(() =>
      window.__testHooks.createAndStart({
        worker: { heartbeatIntervalMs: 100, heartbeatTimeoutMs: 500 },
      }),
    );

    // Wait for at least 2 heartbeat intervals to guarantee lastChangedAt() is set.
    await page.waitForTimeout(250);

    const result = await page.evaluate(() => {
      const stats = window.__testHooks.getStats();
      const now = performance.now();
      const hbTs = (stats as import('/src/index.ts').RecorderStats).workerLastHeartbeatTs;
      return {
        workerLastHeartbeatTs: hbTs,
        staleness: hbTs !== null ? now - hbTs : null,
      };
    });

    // lastChangedAt() should be non-null — at least one heartbeat change observed.
    expect(result.workerLastHeartbeatTs).not.toBeNull();
    // Staleness must be non-negative (it's in the past) and well within the timeout.
    expect(result.staleness).toBeGreaterThanOrEqual(0);
    expect(result.staleness).toBeLessThan(500); // heartbeatTimeoutMs

    await page.evaluate(() => window.__testHooks.stop());
  });
});
