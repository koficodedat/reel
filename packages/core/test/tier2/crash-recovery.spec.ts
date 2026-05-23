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
          // Write an initial heartbeat synchronously on 'init' so the HeartbeatMonitor
          // sees a non-zero HEARTBEAT_TS value at its first check and knows the worker is
          // alive. The setInterval below then keeps updating it on the normal cadence.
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

    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');

    // Register error listener before crash to capture error codes
    await page.evaluate(() => {
      (window as any).__crashErrors = [];
      window.__recorder!.on('error', (e: any) => (window as any).__crashErrors.push(e.code));
    });

    // Inject crash — terminates the current worker
    await page.evaluate(() => window.__testHooks.injectCrash());

    // Wait for heartbeat timeout + recovery: 300ms timeout + 100ms interval + buffer
    await page.waitForTimeout(1000);

    // Should still be recording after automatic recovery
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');

    // Verify the error event fired with the correct code
    const errorCodes = await page.evaluate(() => (window as any).__crashErrors as string[]);
    expect(errorCodes).toContain('worker-crash');

    // Verify the recording-gap event was emitted and counted in stats
    const gapCount = await page.evaluate(() =>
      window.__testHooks.getStats().eventCountByType['recording-gap'] ?? 0
    );
    expect(gapCount).toBeGreaterThanOrEqual(1);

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
});
