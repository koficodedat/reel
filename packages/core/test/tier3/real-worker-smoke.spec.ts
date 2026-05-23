import { test, expect } from '@playwright/test';

/**
 * Verifies that the real worker (strategy: 'external', url: '/src/worker/worker.ts')
 * runs the full SAB → Worker → IDB pipeline. When stop() resolves:
 *   - session record exists in IDB with stoppedAt set
 *   - at least one event chunk exists in IDB
 *   - exportSession() returns a valid SREC file without any manual IDB seeding
 *
 * This spec guards the assumption that all tier3 fixture specs depend on:
 * the real worker pipeline requires no IDB seeding.
 */
test.describe('Real worker pipeline smoke test', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('real worker writes session + chunks to IDB; exportSession needs no seeding', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
      });
      await recorder.start();
      // track() dispatches a custom event through the real SAB → worker → IDB pipeline
      recorder.track('smoke-event');
      await recorder.stop();

      const sessionId = recorder.getStats().sessionId!;

      // exportSession must work without any manual IDB seeding
      const bytes = await recorder.exportSession(sessionId);

      // Verify IDB has a session record with stoppedAt
      const sessionRecord = await new Promise<{ stoppedAt: number | undefined }>((resolve) => {
        const req = indexedDB.open('reel', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('sessions', 'readonly');
          const getReq = tx.objectStore('sessions').get(sessionId);
          getReq.onsuccess = () => {
            const r = getReq.result as { stoppedAt?: number } | undefined;
            db.close();
            resolve({ stoppedAt: r?.stoppedAt });
          };
        };
        req.onerror = () => resolve({ stoppedAt: undefined });
      });

      // Verify IDB has at least one chunk
      const chunkCount = await new Promise<number>((resolve) => {
        const req = indexedDB.open('reel', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('chunks', 'readonly');
          const index = tx.objectStore('chunks').index('by_session');
          const countReq = index.count(IDBKeyRange.only(sessionId));
          countReq.onsuccess = () => { db.close(); resolve(countReq.result); };
          countReq.onerror = () => { db.close(); resolve(0); };
        };
        req.onerror = () => resolve(0);
      });

      return {
        magic: Array.from(bytes.slice(0, 4)),
        version: bytes[4],
        byteLength: bytes.byteLength,
        stoppedAt: sessionRecord.stoppedAt,
        chunkCount,
      };
    });

    // SREC magic bytes
    expect(result.magic).toEqual([0x53, 0x52, 0x45, 0x43]);
    expect(result.version).toBe(1);
    expect(result.byteLength).toBeGreaterThan(50);
    // stoppedAt was written by EventStore.close() in the real worker
    expect(typeof result.stoppedAt).toBe('number');
    expect(result.stoppedAt).toBeGreaterThan(0);
    // At least one chunk written
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
  });
});
