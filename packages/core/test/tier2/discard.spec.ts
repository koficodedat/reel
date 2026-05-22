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

    // EventStore's upsertSession() is fire-and-forget from recorder.start().
    // Poll until the session record appears so the post-discard assertion is not a race.
    await page.waitForFunction(async () =>
      new Promise<boolean>((resolve) => {
        const req = indexedDB.open('reel', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('sessions', 'readonly');
          let result = false;
          const count = tx.objectStore('sessions').count();
          count.onsuccess = () => { result = (count.result as number) >= 1; };
          count.onerror = () => { result = false; };
          tx.oncomplete = () => { db.close(); resolve(result); };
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
});
