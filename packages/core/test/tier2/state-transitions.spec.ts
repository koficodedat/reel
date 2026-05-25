import { test, expect } from '@playwright/test';

test.describe('State machine transitions — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('invalid state transitions throw with code invalid-transition', async ({ page }) => {
    const results = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      // catchCode must be async because stop() / discard() return Promises when
      // the state-machine throws asynchronously via assertTransition().
      async function catchCode(fn: () => unknown): Promise<string> {
        try {
          await fn();
          return 'no-throw';
        } catch (e: any) {
          return e?.code ?? 'unknown';
        }
      }

      const r1 = createRecorder({ worker: { strategy: 'inline-blob' } });

      // Case 1: stop() from 'idle'
      const stopFromIdle = await catchCode(() => r1.stop());

      // Case 2: discard() from 'idle'
      const discardFromIdle = await catchCode(() => r1.discard());

      // Case 3: start() from 'recording'
      await r1.start();
      const startWhileRecording = await catchCode(() => r1.start());

      // Case 4: discard() from 'stopped' (stop() from 'stopped' is intentionally idempotent)
      await r1.stop();
      const discardFromStopped = await catchCode(() => r1.discard());

      return { stopFromIdle, discardFromIdle, startWhileRecording, discardFromStopped };
    });

    expect(results.stopFromIdle).toBe('invalid-transition');
    expect(results.discardFromIdle).toBe('invalid-transition');
    expect(results.startWhileRecording).toBe('invalid-transition');
    expect(results.discardFromStopped).toBe('invalid-transition');
  });
});
