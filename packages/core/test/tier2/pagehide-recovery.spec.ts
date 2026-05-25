import { test, expect } from '@playwright/test';

test.describe('pagehide recovery — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test.afterEach(async ({ page }) => {
    await page.evaluate(async () => {
      // window.__r1 and __r2 use 'any' casts because the Window interface extension
      // from harness.ts is not in scope in this spec file's page.evaluate context
      for (const key of ['__r1', '__r2'] as const) {
        const r = (window as any)[key];
        if (r && r.getState() === 'recording') {
          await r.stop().catch(() => {});
        }
        (window as any)[key] = null;
      }
    });
  });

  test('pagehide writes recovery marker; next start() merges it and removes it', async ({ page }) => {
    const hasSAB = await page.evaluate(() => typeof SharedArrayBuffer !== 'undefined');
    expect(hasSAB, 'SharedArrayBuffer unavailable — check vite COOP/COEP headers').toBe(true);

    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');

      // Start recorder 1 and capture its sessionId via on('start')
      const r1 = createRecorder({ worker: { strategy: 'inline-blob' } });
      (window as any).__r1 = r1;
      const sessionId = await new Promise<string>((resolve, reject) => {
        r1.on('start', (e) => resolve(e.id));
        r1.start().catch(reject);
      });

      // Dispatch synthetic non-persisted pagehide — triggers UnloadHandler
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));

      // Read marker before recorder 2 consumes it
      const markerBefore = localStorage.getItem(`sr-recovery-${sessionId}`);

      // Start recorder 2 — recovery scan at the top of start() finds and merges the marker.
      // upsertSession() and localStorage.removeItem() both complete before start() resolves.
      const r2 = createRecorder({ worker: { strategy: 'inline-blob' } });
      (window as any).__r2 = r2;
      await r2.start();

      const markerAfter = localStorage.getItem(`sr-recovery-${sessionId}`);

      // Query IDB for the recovered session
      const sessionInIDB = await new Promise<boolean>((resolve) => {
        const req = indexedDB.open('reel', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('sessions', 'readonly');
          let found = false;
          const getReq = tx.objectStore('sessions').get(sessionId);
          getReq.onsuccess = () => { found = !!getReq.result; };
          getReq.onerror = () => { found = false; };
          tx.oncomplete = () => { db.close(); resolve(found); };
          tx.onerror = () => { db.close(); resolve(false); };
        };
        req.onerror = () => resolve(false);
      });

      await r2.stop();
      return { markerBefore, markerAfter, sessionInIDB, recoveredSessionId: sessionId };
    });

    // Test case 1: marker was written
    expect(result.markerBefore).not.toBeNull();
    expect(() => JSON.parse(result.markerBefore!)).not.toThrow();

    // Test case 2: session merged into IDB after recovery
    expect(result.sessionInIDB).toBe(true);

    // Test case 3: marker removed after recovery (not re-processed on next start)
    expect(result.markerAfter).toBeNull();

    // Test case 4: data integrity — recovered session exports as a valid SREC file.
    // The recovery scan now sets stoppedAt so exportSession() can produce the file.
    const exportResult = await page.evaluate(async (sid) => {
      const { createRecorder } = await import('/src/index.ts');
      // createRecorder() in stopped state just to call exportSession on the shared IDB
      const recorder = createRecorder({});
      const bytes = await recorder.exportSession(sid);
      return {
        magic: Array.from(bytes.slice(0, 4)),
        byteLength: bytes.byteLength,
      };
    }, result.recoveredSessionId);

    // Magic bytes: 0x53 0x52 0x45 0x43 = "SREC"
    expect(exportResult.magic).toEqual([0x53, 0x52, 0x45, 0x43]);
    // Must be non-trivially sized (header + at least one event chunk)
    expect(exportResult.byteLength).toBeGreaterThan(50);

    // Verify at least one chunk survived into the recovered IDB session
    const chunkCount = await page.evaluate(async (sid) => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      const bytes = await recorder.exportSession(sid);
      const view = new DataView(bytes.buffer);

      // Walk the SREC header to find chunkCount
      // Layout: 4(magic) + 1(version) + 1(sessionIdLen) + N(sessionId)
      //       + 8(startedAt) + 8(stoppedAt) + 2(urlLen) + M(url) + 4(chunkCount)
      let offset = 4 + 1; // skip magic + version
      const sessionIdLen = view.getUint8(offset); offset += 1;
      offset += sessionIdLen;    // skip sessionId bytes
      offset += 8 + 8;           // skip startedAt + stoppedAt
      const urlLen = view.getUint16(offset); offset += 2;
      offset += urlLen;          // skip url bytes
      const count = view.getUint32(offset);
      return count;
    }, result.recoveredSessionId);

    expect(chunkCount).toBeGreaterThanOrEqual(1);
  });
});
