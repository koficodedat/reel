import { test, expect } from '@playwright/test';

test.describe('Crash detection and recovery', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('recorder recovers after worker crash when using factory strategy', async ({ page }) => {
    await page.evaluate(async () => {
      const src = `
        postMessage({ type: 'ready' });
        self.onmessage = function(e) {
          if (!e.data || e.data.type !== 'init') return;
          var header = new Int32Array(e.data.sab, 0, 16);
          Atomics.store(header, 3, Math.floor(performance.now()));
          setInterval(function() {
            Atomics.store(header, 3, Math.floor(performance.now()));
          }, 50);
        };
      `;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      await window.__testHooks.createAndStart({
        worker: {
          strategy: 'provided',
          factory: () => {
            const w = new Worker(url);
            window.__currentWorker = w; // injectCrash() uses this to terminate the worker
            return w;
          },
          heartbeatIntervalMs: 100,
          heartbeatTimeoutMs: 300,
          readyTimeoutMs: 3000,
          stopTimeoutMs: 1000,
        },
      });
    });

    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');

    await page.evaluate(() => {
      (window as any).__crashErrors = [];
      window.__recorder!.on('error', (e: any) => (window as any).__crashErrors.push(e.code));
    });

    await page.evaluate(() => window.__testHooks.injectCrash());

    // Wait for the recorder to recover — state returns to 'recording' once the new worker is ready
    await page.waitForFunction(
      () => window.__testHooks.getState() === 'recording',
      { timeout: 2000 },
    );

    // The worker-crash error event can fire after the state recovers; poll until the listener captures it
    await page.waitForFunction(
      () => ((window as any).__crashErrors as string[]).length > 0,
      { timeout: 1000 },
    );

    const errorCodes = await page.evaluate(() => (window as any).__crashErrors as string[]);
    expect(errorCodes).toContain('worker-crash');

    const gapCount = await page.evaluate(
      () => window.__testHooks.getStats().eventCountByType['recording-gap'] ?? 0,
    );
    expect(gapCount).toBeGreaterThanOrEqual(1);

    // Capture heartbeat timestamp from the respawned worker
    const ts1 = await page.evaluate(
      () => window.__testHooks.getStats().workerLastHeartbeatTs ?? 0,
    );

    // Wait for at least one new heartbeat cycle from the respawned worker
    await page.waitForFunction(
      (initial: number) => (window.__testHooks.getStats().workerLastHeartbeatTs ?? 0) > initial,
      ts1,
      { timeout: 1000 },
    );

    await page.evaluate(() => window.__testHooks.stop());
  });

  test('STOP flag wakes Worker and produces clean stop', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());
    await page.evaluate(() => {
      window.__testHooks.writeTestEvent(1);
      window.__testHooks.writeTestEvent(2);
    });
    await page.evaluate(() => window.__testHooks.stop());
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('stopped');
  });

  test('crash produces recording-gap event in stats', async ({ page }) => {
    await page.evaluate(async () => {
      const src = `
        postMessage({ type: 'ready' });
        self.onmessage = function(e) {
          if (!e.data || e.data.type !== 'init') return;
          var header = new Int32Array(e.data.sab, 0, 16);
          Atomics.store(header, 3, Math.floor(performance.now()));
          setInterval(function() {
            Atomics.store(header, 3, Math.floor(performance.now()));
          }, 50);
        };
      `;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      await window.__testHooks.createAndStart({
        worker: {
          strategy: 'provided',
          factory: () => {
            const w = new Worker(url);
            window.__currentWorker = w;
            return w;
          },
          heartbeatIntervalMs: 100,
          heartbeatTimeoutMs: 300,
          readyTimeoutMs: 3000,
          stopTimeoutMs: 1000,
        },
      });
    });

    await page.evaluate(() => window.__testHooks.injectCrash());

    await page.waitForFunction(
      () => window.__testHooks.getState() === 'recording',
      { timeout: 2000 },
    );

    // Wait until the recorder has emitted at least one recording-gap event before stopping
    await page.waitForFunction(
      () => (window.__testHooks.getStats().eventCountByType['recording-gap'] ?? 0) >= 1,
      { timeout: 1000 },
    );

    await page.evaluate(() => window.__testHooks.stop());

    const gapCount = await page.evaluate(
      () => window.__testHooks.getStats().eventCountByType['recording-gap'] ?? 0,
    );
    expect(gapCount).toBeGreaterThanOrEqual(1);
  });
});
