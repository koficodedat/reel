import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRecorder } from '../src/recorder.js';
import { openDB, upsertSession, writeChunk } from '../src/storage/idb.js';
import { decodeReelFile } from '@reel/session';

vi.mock('../src/no-op-recorder.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/no-op-recorder.js')>();
  return { ...mod, isSSR: () => false };
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function seedStoppedSession(sessionId: string) {
  const db = await openDB();
  await upsertSession(db, { sessionId, startedAt: 1000, url: 'https://example.com', stoppedAt: 2000 });
  await writeChunk(db, sessionId, 0, new Uint8Array([0x01, 0x02, 0x03]));
  await writeChunk(db, sessionId, 1, new Uint8Array([0x04, 0x05]));
  db.close();
}

describe('recorder.exportSession', () => {
  it('returns a Uint8Array that decodeReelFile parses correctly', async () => {
    await seedStoppedSession('export-sess-1');
    const recorder = createRecorder();
    const data = await recorder.exportSession('export-sess-1');
    expect(data).toBeInstanceOf(Uint8Array);
    const decoded = decodeReelFile(data);
    expect(decoded.sessionId).toBe('export-sess-1');
    expect(decoded.url).toBe('https://example.com');
    expect(decoded.startedAt).toBe(1000);
    expect(decoded.stoppedAt).toBe(2000);
  });

  it('preserves chunk order: chunks returned in chunkIndex ascending order', async () => {
    await seedStoppedSession('export-sess-order');
    const recorder = createRecorder();
    const data = await recorder.exportSession('export-sess-order');
    const decoded = decodeReelFile(data);
    expect(decoded.chunks).toHaveLength(2);
    expect(decoded.chunks[0]).toEqual(new Uint8Array([0x01, 0x02, 0x03]));
    expect(decoded.chunks[1]).toEqual(new Uint8Array([0x04, 0x05]));
  });

  it('works on a historical session (written by a prior recorder instance)', async () => {
    await seedStoppedSession('export-historical');
    const recorder = createRecorder(); // new instance, no start() called
    const data = await recorder.exportSession('export-historical');
    expect(decodeReelFile(data).sessionId).toBe('export-historical');
  });

  it('throws ReelError("session-not-stopped") when stoppedAt is absent', async () => {
    const db = await openDB();
    await upsertSession(db, { sessionId: 'no-stop', startedAt: 1000, url: 'https://x.com' });
    db.close();
    const recorder = createRecorder();
    await expect(recorder.exportSession('no-stop')).rejects.toMatchObject({ code: 'session-not-stopped' });
  });

  it('throws ReelError("session-not-found") for unknown sessionId', async () => {
    const recorder = createRecorder();
    await expect(recorder.exportSession('does-not-exist')).rejects.toMatchObject({ code: 'session-not-found' });
  });

  it('throws ReelError("storage-unavailable") when openDB() rejected at construction', async () => {
    const idbModule = await import('../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB unavailable'));
    const recorder = createRecorder();
    await expect(recorder.exportSession('any-id')).rejects.toMatchObject({ code: 'storage-unavailable' });
  });

  it('throws ReelError("storage-unavailable") when openDB() hangs past 5s timeout', async () => {
    vi.useFakeTimers();
    const idbModule = await import('../src/storage/idb.js');
    // Mock openDB to never resolve (simulates IDB initialization stall)
    vi.spyOn(idbModule, 'openDB').mockReturnValueOnce(new Promise(() => { /* never resolves */ }));
    const recorder = createRecorder();
    const p = recorder.exportSession('any-id');
    // Suppress unhandled-rejection warning — the timer fires during advanceTimersByTimeAsync
    // and rejects p before the await expect(p) line below can attach a handler.
    p.catch(() => {});
    // Advance past the 5 000 ms IDB_OPEN_TIMEOUT_MS
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(p).rejects.toMatchObject({ code: 'storage-unavailable' });
    vi.useRealTimers();
  });
});
