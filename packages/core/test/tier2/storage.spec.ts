import { test, expect } from '@playwright/test';

test.describe('Storage — Tier 2', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/test/harness/index.html');
    await page.waitForSelector('#status:has-text("ready")');
  });

  test('storageQuota fields are non-null after one quota poll interval', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({ statsIntervalMs: 150 });
      await recorder.start();
      // Wait for at least 2 poll intervals
      await new Promise((r) => setTimeout(r, 400));
      const s = recorder.getStats();
      await recorder.stop();
      return {
        storageQuotaUsed: s.storageQuotaUsed,
        storageQuotaTotal: s.storageQuotaTotal,
        storageQuotaCheckedAt: s.storageQuotaCheckedAt,
      };
    });

    expect(result.storageQuotaUsed).not.toBeNull();
    expect(result.storageQuotaTotal).not.toBeNull();
    expect(result.storageQuotaCheckedAt).not.toBeNull();
    expect(result.storageQuotaUsed!).toBeGreaterThanOrEqual(0);
    expect(result.storageQuotaTotal!).toBeGreaterThan(0);
    // checkedAt is a Date.now() value — should be recent (< 5 s ago)
    expect(Date.now() - result.storageQuotaCheckedAt!).toBeLessThan(5000);
  });

  test('exportSession returns a valid SREC file with correct magic bytes', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const { openDB, upsertSession, writeChunk } = await import('/src/storage/idb.ts');

      // Seed a finalized session directly into IDB — the inline-blob worker used in
      // Playwright tests is a SAB-protocol stub and does not write to IDB. Seeding
      // replicates what the real worker.ts would write via EventStore.close().
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      const db = await openDB();
      await upsertSession(db, { sessionId, startedAt: now - 1000, url: location.href, stoppedAt: now });
      await writeChunk(db, sessionId, 0, new Uint8Array([0x01, 0x02, 0x03]));
      db.close();

      const recorder = createRecorder({});
      const bytes = await recorder.exportSession(sessionId);
      return {
        byteLength: bytes.byteLength,
        magic: Array.from(bytes.slice(0, 4)),
        version: bytes[4],
      };
    });

    // Magic bytes: 0x53 0x52 0x45 0x43 = "SREC"
    expect(result.magic).toEqual([0x53, 0x52, 0x45, 0x43]);
    expect(result.version).toBe(1);
    expect(result.byteLength).toBeGreaterThan(50);
  });

  test('exportSession includes the sessionId in the file header', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const { openDB, upsertSession } = await import('/src/storage/idb.ts');

      // Seed a finalized session directly into IDB — the inline-blob worker used in
      // Playwright tests is a SAB-protocol stub and does not write to IDB.
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      const db = await openDB();
      await upsertSession(db, { sessionId, startedAt: now - 1000, url: location.href, stoppedAt: now });
      db.close();

      const recorder = createRecorder({});
      const bytes = await recorder.exportSession(sessionId);
      const text = new TextDecoder().decode(bytes);
      return { sessionId, contained: text.includes(sessionId) };
    });

    expect(result.contained).toBe(true);
  });

  test('exportSession for a non-existent sessionId throws', async ({ page }) => {
    const threw = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({});
      try {
        await recorder.exportSession('00000000-0000-0000-0000-000000000000');
        return false;
      } catch {
        return true;
      }
    });

    expect(threw).toBe(true);
  });
});
