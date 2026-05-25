import { test, expect } from '@playwright/test';

test.describe('External worker strategy — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('external strategy starts, records, and stops cleanly', async ({ page }) => {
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
      recorder.track('from-external-worker');
      await recorder.stop();
      return {
        stateAfterStart,
        stateFinal: recorder.getState(),
        customEventCount: recorder.getStats().eventCountByType['custom'] ?? 0,
      };
    });

    expect(result.stateAfterStart).toBe('recording');
    expect(result.stateFinal).toBe('stopped');
    // Exactly one custom event: the recorder.track() call above
    expect(result.customEventCount).toBe(1);
  });

  test('external strategy worker reports alive status during recording', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: {
          strategy: 'external',
          url: '/test/harness/test-worker.ts',
          heartbeatIntervalMs: 100,
          heartbeatTimeoutMs: 500,
        },
      });
      await recorder.start();
      // Wait for at least 2 heartbeat cycles
      await new Promise((r) => setTimeout(r, 250));
      const stats = recorder.getStats();
      await recorder.stop();
      return {
        workerStatus: stats.workerStatus,
        workerLastHeartbeatTs: stats.workerLastHeartbeatTs,
      };
    });

    expect(result.workerStatus).toBe('alive');
    expect(result.workerLastHeartbeatTs).not.toBeNull();
  });
});
