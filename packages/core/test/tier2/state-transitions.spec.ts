import { test, expect } from '@playwright/test';

test.describe('State machine transitions — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('invalid state transitions throw with code invalid-transition', async ({ page }) => {
    const results = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      function catchCode(fn: () => unknown): string {
        try { fn(); return 'no-throw'; } catch (e: any) { return e?.code ?? 'unknown'; }
      }

      const r1 = createRecorder({ worker: { strategy: 'inline-blob' } });

      // Case 1: stop() from 'idle' — assertTransition throws synchronously
      const stopFromIdle = catchCode(() => r1.stop());

      // Case 2: start() from 'recording' — assertTransition throws synchronously
      await r1.start();
      const startWhileRecording = catchCode(() => r1.start());

      // Case 3: discard() from 'stopped' — assertTransition throws synchronously
      await r1.stop();
      const discardFromStopped = catchCode(() => r1.discard());

      return { stopFromIdle, startWhileRecording, discardFromStopped };
    });

    expect(results.stopFromIdle).toBe('invalid-transition');
    expect(results.startWhileRecording).toBe('invalid-transition');
    expect(results.discardFromStopped).toBe('invalid-transition');
  });
});
