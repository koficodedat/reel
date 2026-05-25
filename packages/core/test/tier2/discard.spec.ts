import { test, expect, type Page } from '@playwright/test';

async function countIDB(page: Page): Promise<{ sessions: number; chunks: number }> {
  return page.evaluate(() =>
    new Promise<{ sessions: number; chunks: number }>((resolve) => {
      const req = indexedDB.open('reel', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['sessions', 'chunks'], 'readonly');
        const results = { sessions: -1, chunks: -1 };
        const sc = tx.objectStore('sessions').count();
        const cc = tx.objectStore('chunks').count();
        sc.onsuccess = () => { results.sessions = sc.result as number; };
        cc.onsuccess = () => { results.chunks = cc.result as number; };
        tx.oncomplete = () => { db.close(); resolve(results); };
        tx.onerror = () => { db.close(); resolve({ sessions: -1, chunks: -1 }); };
      };
      req.onerror = () => resolve({ sessions: -1, chunks: -1 });
    }),
  );
}

test.describe('recorder.discard() — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('discard() removes session and chunks from IDB', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());

    // Trigger a worker flush so buffered events (including the initial DOM snapshot) are
    // written to IDB as a chunk. UnloadHandler's visibilitychange listener posts
    // { type: 'flush' } to the worker, which calls EventStore.flush() → IDB write directly
    // from the worker context. Override document.hidden first so the handler fires.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true, writable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      // Restore so the rest of the page behaves normally.
      Object.defineProperty(document, 'hidden', { value: false, configurable: true, writable: true });
    });

    // Poll until BOTH a session record AND at least one chunk appear in IDB.
    // This is the meaningful precondition: verifies that discard() actually removes data,
    // not that it does nothing to an already-empty store.
    await page.waitForFunction(() =>
      new Promise<boolean>((resolve) => {
        const req = indexedDB.open('reel', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['sessions', 'chunks'], 'readonly');
          const results = { sessions: 0, chunks: 0 };
          const sc = tx.objectStore('sessions').count();
          const cc = tx.objectStore('chunks').count();
          sc.onsuccess = () => { results.sessions = sc.result as number; };
          cc.onsuccess = () => { results.chunks = cc.result as number; };
          tx.oncomplete = () => { db.close(); resolve(results.sessions >= 1 && results.chunks >= 1); };
          tx.onerror = () => { db.close(); resolve(false); };
        };
        req.onerror = () => resolve(false);
      }),
    );

    await page.evaluate(() => window.__testHooks.discard());

    const counts = await countIDB(page);
    expect(counts.sessions).toBe(0);
    expect(counts.chunks).toBe(0);
  });

  test('discard() during in-flight flush leaves IDB empty', async ({ page }) => {
    await page.evaluate(() => window.__testHooks.createAndStart());

    // Write several events to bulk up the shadow buffer
    await page.evaluate(() => {
      for (let i = 0; i < 20; i++) window.__testHooks.writeTestEvent(i);
    });

    // Trigger flush and discard() concurrently — discard must win
    await page.evaluate(async () => {
      // visibilitychange triggers flush inside the worker
      Object.defineProperty(document, 'hidden', { value: true, configurable: true, writable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { value: false, configurable: true, writable: true });
      // Call discard immediately — before flush has a chance to complete
      await window.__testHooks.discard();
    });

    // Give any in-flight IDB transactions time to settle
    await page.waitForTimeout(500);

    const counts = await countIDB(page);
    expect(counts.sessions).toBe(0);
    expect(counts.chunks).toBe(0);
  });
});
