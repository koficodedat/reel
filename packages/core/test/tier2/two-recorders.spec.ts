import { test, expect } from '@playwright/test';

test.describe('Two recorders on the same page — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('two recorders operate independently', async ({ page }) => {
    const results = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      const rA = createRecorder({ worker: { strategy: 'inline-blob' } });
      const rB = createRecorder({ worker: { strategy: 'inline-blob' } });

      // Case 1: both reach 'recording' after start
      await rA.start();
      await rB.start();
      const bothRecording = rA.getState() === 'recording' && rB.getState() === 'recording';

      // Case 2: stopping A leaves B in 'recording'
      await rA.stop();
      const aStoppedBRecording = rA.getState() === 'stopped' && rB.getState() === 'recording';

      // Case 3: track() is isolated per recorder instance
      // Restart A as rA2 so we can test live isolation with two active recorders.
      const rA2 = createRecorder({ worker: { strategy: 'inline-blob' } });
      await rA2.start();
      rA2.track('a-event');
      rB.track('b-event');
      const a2Stats = rA2.getStats();
      const bStats = rB.getStats();
      // eventCountByType.custom is incremented only by track() calls; eventCount also
      // includes the DOM snapshot so eventCount !== 1 after a single track() call.
      const isolated =
        a2Stats.eventCountByType?.custom === 1 && bStats.eventCountByType?.custom === 1;

      // Case 4: stopping both reaches 'stopped'
      await rA2.stop();
      await rB.stop();
      const bothStopped = rA2.getState() === 'stopped' && rB.getState() === 'stopped';

      return { bothRecording, aStoppedBRecording, isolated, bothStopped };
    });

    expect(results.bothRecording).toBe(true);
    expect(results.aStoppedBRecording).toBe(true);
    expect(results.isolated).toBe(true);
    expect(results.bothStopped).toBe(true);
  });
});
