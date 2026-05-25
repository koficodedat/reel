import { test, expect } from '@playwright/test';

test.describe('Worker spawn — all strategies', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('inline-blob: recorder starts and reaches recording state', async ({ page }) => {
    await page.evaluate(() =>
      window.__testHooks.createAndStart({ worker: { strategy: 'inline-blob' } }),
    );
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');
    await page.evaluate(() => window.__testHooks.stop());
  });

  test('provided + factory: recorder starts and reaches recording state', async ({ page }) => {
    await page.evaluate(async () => {
      const src = `
        postMessage({ type: 'ready' });
        self.onmessage = function(e) {
          if (!e.data || e.data.type !== 'init') return;
          var header = new Int32Array(e.data.sab, 0, 16);
          function poll() {
            if (Atomics.load(header, 2) === 1) { postMessage({ type: 'worker-stopped' }); return; }
            Atomics.waitAsync(header, 1, Atomics.load(header, 1)).value.then(poll);
          }
          poll();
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
        },
      });
    });
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');
    await page.evaluate(() => window.__testHooks.stop());
  });

  test('provided + raw worker instance: recorder starts and reaches recording state', async ({ page }) => {
    await page.evaluate(async () => {
      const src = `
        postMessage({ type: 'ready' });
        self.onmessage = function(e) {
          if (!e.data || e.data.type !== 'init') return;
          var header = new Int32Array(e.data.sab, 0, 16);
          function poll() {
            if (Atomics.load(header, 2) === 1) { postMessage({ type: 'worker-stopped' }); return; }
            Atomics.waitAsync(header, 1, Atomics.load(header, 1)).value.then(poll);
          }
          poll();
        };
      `;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      const w = new Worker(url);
      await window.__testHooks.createAndStart({
        worker: {
          strategy: 'provided',
          worker: w,
        },
      });
    });
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('recording');
    await page.evaluate(() => window.__testHooks.stop());
  });

  test('writeEvent returns true when recording', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());
    expect(await page.evaluate(() => window.__testHooks.writeTestEvent(42))).toBe(true);
    await page.evaluate(() => window.__testHooks.stop());
  });

  test('stop transitions to stopped state cleanly', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());
    await page.evaluate(() => window.__testHooks.stop());
    expect(await page.evaluate(() => window.__testHooks.getState())).toBe('stopped');
  });
});
