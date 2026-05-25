import { test, expect } from '@playwright/test';

test.describe('stop() timeout — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  let blobUrl: string | null = null;

  test.afterEach(async ({ page }) => {
    if (blobUrl) {
      await page.evaluate((url) => URL.revokeObjectURL(url), blobUrl);
      blobUrl = null;
    }
    // Fire-and-forget: drop IDB state left by the timed-out stop.
    // We do not await — the worker's open connection blocks deleteDatabase
    // until the page navigates away (beforeEach does that on the next run).
    await page.evaluate(() => { indexedDB.deleteDatabase('reel'); });
  });

  test('stop() timeout emits worker-stop-timeout error and reaches stopped state', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      // Worker writes SAB heartbeats so HeartbeatMonitor does not fire a crash
      // before the stop timeout fires. The worker intentionally never writes WORKER_STOPPED.
      const src = `
        postMessage({ type: 'ready' });
        self.onmessage = function(e) {
          if (!e.data || e.data.type !== 'init') return;
          const header = new Int32Array(e.data.sab, 0, 16);
          // Keep writing HEARTBEAT_TS so the HeartbeatMonitor does not fire a crash
          // before the stop timeout fires. The worker intentionally never posts
          // 'worker-stopped' so the stop timeout fires instead.
          Atomics.store(header, 3, Math.floor(performance.now()));
          setInterval(function() {
            Atomics.store(header, 3, Math.floor(performance.now()));
          }, 50);
        };
      `;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      (window as any).__lastBlobUrl = url;

      return new Promise<{ code: string; state: string }>((resolve) => {
        const recorder = createRecorder({
          worker: {
            strategy: 'provided',
            factory: () => new Worker(url),
            stopTimeoutMs: 300,
            heartbeatIntervalMs: 100,
            // heartbeatTimeoutMs must exceed stopTimeoutMs so stop timeout fires first
            heartbeatTimeoutMs: 400,
          },
        });
        let errorCode = '';
        recorder.on('error', (e) => { errorCode = e.code; });
        recorder.on('stop', () => {
          resolve({ code: errorCode, state: recorder.getState() });
        });
        recorder.start().then(() => recorder.stop());
      });
    });

    blobUrl = await page.evaluate(() => (window as any).__lastBlobUrl ?? null);

    expect(result.code).toBe('worker-stop-timeout');
    expect(result.state).toBe('stopped');
  });
});
