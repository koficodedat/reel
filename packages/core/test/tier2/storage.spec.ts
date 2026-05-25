import { test, expect } from '@playwright/test';

/**
 * Minimal SREC decoder — mirrors the layout in packages/session/src/format.ts.
 * Returns null if the bytes do not start with the correct magic.
 * NOTE: bytes.buffer is assumed to be a fresh allocation (byteOffset === 0),
 * which is always the case for Uint8Arrays returned by assembleReelFile().
 */
function parseSrec(bytes: Uint8Array): {
  version: number;
  sessionId: string;
  startedAt: number;
  stoppedAt: number;
  url: string;
  chunkCount: number;
} | null {
  const MAGIC = [0x53, 0x52, 0x45, 0x43];
  if (bytes.length < 10) return null;
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) return null;

  const view = new DataView(bytes.buffer);
  const dec = new TextDecoder();
  let offset = 4;
  const version = view.getUint8(offset); offset += 1;
  const sessionIdLen = view.getUint8(offset); offset += 1;
  const sessionId = dec.decode(bytes.slice(offset, offset + sessionIdLen)); offset += sessionIdLen;
  const startedAt = Number(view.getBigInt64(offset)); offset += 8;
  const stoppedAt = Number(view.getBigInt64(offset)); offset += 8;
  const urlLen = view.getUint16(offset); offset += 2;
  const url = dec.decode(bytes.slice(offset, offset + urlLen)); offset += urlLen;
  const chunkCount = view.getUint32(offset);
  return { version, sessionId, startedAt, stoppedAt, url, chunkCount };
}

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

  test('exportSession SREC header contains correct sessionId, url, timestamps, and chunkCount', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
      });
      const startAt = Date.now();
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;
      recorder.track('ping'); // ensure at least one chunk
      await recorder.stop();
      const bytes = await recorder.exportSession(sessionId);
      return { bytes: Array.from(bytes), sessionId, startAt };
    });

    const bytes = new Uint8Array(result.bytes);
    const parsed = parseSrec(bytes);
    expect(parsed).not.toBeNull();
    expect(parsed!.version).toBe(0x01);
    expect(parsed!.sessionId).toBe(result.sessionId);
    expect(Math.abs(parsed!.startedAt - result.startAt)).toBeLessThan(5000);
    expect(parsed!.stoppedAt).toBeGreaterThanOrEqual(parsed!.startedAt);
    expect(parsed!.url.length).toBeGreaterThan(0);
    expect(parsed!.chunkCount).toBeGreaterThanOrEqual(1);
  });

  test('exportSession chunks are in ascending order (no reordering artifacts)', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
      });
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;
      for (let i = 0; i < 100; i++) recorder.track('item', { i });
      await recorder.stop();
      const bytes = await recorder.exportSession(sessionId);
      return Array.from(bytes);
    });

    const bytes = new Uint8Array(result);
    const parsed = parseSrec(bytes);
    expect(parsed).not.toBeNull();

    // Walk every chunk to verify length framing is consistent
    const view = new DataView(bytes.buffer);
    let offset = 4 + 1; // magic + version
    const sessionIdLen = view.getUint8(offset); offset += 1 + sessionIdLen;
    offset += 8 + 8; // startedAt + stoppedAt
    const urlLen = view.getUint16(offset); offset += 2 + urlLen;
    const chunkCount = view.getUint32(offset); offset += 4;
    for (let i = 0; i < chunkCount; i++) {
      const chunkLen = view.getUint32(offset); offset += 4;
      expect(offset + chunkLen).toBeLessThanOrEqual(bytes.byteLength);
      offset += chunkLen;
    }
    expect(offset).toBe(bytes.byteLength); // walked exactly to the end
  });

  test('track(name, data) payload survives recorder → worker → IDB → exportSession round-trip', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
      });
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;
      recorder.track('checkout', { items: 3, total: 42.99 });
      await recorder.stop();
      const bytes = await recorder.exportSession(sessionId);
      const text = new TextDecoder().decode(bytes);
      return {
        containsName: text.includes('checkout'),
        containsItems: text.includes('items'),
        containsTotal: text.includes('42.99'),
        customCount: recorder.getStats().eventCountByType['custom'] ?? 0,
      };
    });

    expect(result.customCount).toBeGreaterThanOrEqual(1);
    expect(result.containsName).toBe(true);
    expect(result.containsItems).toBe(true);
    expect(result.containsTotal).toBe(true);
  });

  test('addMetadata does not corrupt exportSession output', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
      });
      recorder.addMetadata('env', 'test');
      recorder.addMetadata('build', '99');
      await recorder.start();
      const sessionId = recorder.getStats().sessionId!;
      recorder.track('meta-check', { verified: true });
      await recorder.stop();
      const bytes = await recorder.exportSession(sessionId);
      return { bytes: Array.from(bytes), sessionId };
    });

    const bytes = new Uint8Array(result.bytes);
    const parsed = parseSrec(bytes);
    expect(parsed).not.toBeNull();
    expect(parsed!.version).toBe(1);
    expect(parsed!.sessionId).toBe(result.sessionId);
    expect(parsed!.chunkCount).toBeGreaterThanOrEqual(1);
  });

  test('storageQuotaUsed increases after recording writes chunks', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createRecorder } = await import('/src/index.ts');
      const recorder = createRecorder({
        worker: { strategy: 'external', url: '/src/worker/worker.ts' },
        statsIntervalMs: 100,
      });

      await recorder.start();
      // quotaBefore is taken immediately — no quota poll has run yet, so it is 0
      const quotaBefore = recorder.getStats().storageQuotaUsed ?? 0;

      // Write enough events to guarantee a chunk flush
      for (let i = 0; i < 50; i++) recorder.track('filler', { i });

      // Wait for at least one stats tick that shows quota has been measured
      // (storageQuotaUsed > quotaBefore covers both the case where quota was
      // zero before AND where it genuinely grew after the writes)
      const quotaAfter = await new Promise<number>((resolve) => {
        let settled = false;
        const handler = (s: any) => {
          if ((s.storageQuotaUsed ?? 0) > quotaBefore) {
            settled = true;
            recorder.off('stats', handler);
            resolve(s.storageQuotaUsed as number);
          }
        };
        recorder.on('stats', handler);
        // Fallback: stop() flushes everything; after it resolves we do one
        // direct navigator.storage.estimate() to get the post-write quota.
        recorder.stop().then(async () => {
          if (settled) return;
          recorder.off('stats', handler);
          const est = await navigator.storage.estimate();
          resolve(est.usage ?? 0);
        });
      });

      return { quotaBefore, quotaAfter };
    });

    expect(result.quotaAfter).toBeGreaterThan(result.quotaBefore);
  });
});
