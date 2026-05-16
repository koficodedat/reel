import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventStore } from '../../src/worker/event-store.js';
import { openDB, readSessionChunks, listSessions } from '../../src/storage/idb.js';

const SESSION = { sessionId: 'test-session', startedAt: 1000, url: 'https://example.com' };

let db: IDBDatabase;

beforeEach(async () => {
  db = await openDB();
});

afterEach(async () => {
  vi.useRealTimers();
  db.close();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('reel');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
});

describe('EventStore — buffering', () => {
  it('append accumulates frames without flushing before the size threshold', async () => {
    const store = new EventStore(db, SESSION, { maxBytes: 100, intervalMs: 60_000 });
    store.append(new Uint8Array([1, 2, 3]));
    store.append(new Uint8Array([4, 5, 6]));
    await Promise.resolve(); // drain microtasks
    const chunks = await readSessionChunks(db, SESSION.sessionId);
    expect(chunks).toHaveLength(0);
    await store.close();
  });
});

describe('EventStore — size-triggered flush', () => {
  it('reaching maxBytes triggers a flush; chunk written, buffer reset', async () => {
    const store = new EventStore(db, SESSION, { maxBytes: 10, intervalMs: 60_000 });
    store.append(new Uint8Array(10)); // exactly maxBytes
    await new Promise(resolve => setTimeout(resolve, 0));
    const chunks = await readSessionChunks(db, SESSION.sessionId);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.byteLength).toBe(10);
    await store.close();
  });

  it('second size flush writes chunkIndex 1', async () => {
    const store = new EventStore(db, SESSION, { maxBytes: 10, intervalMs: 60_000 });
    store.append(new Uint8Array(10)); // flush 1
    await new Promise(resolve => setTimeout(resolve, 0));
    store.append(new Uint8Array(10)); // flush 2
    await store.close();
    const chunks = await readSessionChunks(db, SESSION.sessionId);
    expect(chunks).toHaveLength(2);
  });
});

describe('EventStore — concurrent flush', () => {
  it('frames appended while a flush is running are not dropped', async () => {
    const store = new EventStore(db, SESSION, { maxBytes: 10, intervalMs: 60_000 });
    store.append(new Uint8Array(10)); // triggers flush 1
    store.append(new Uint8Array(5));  // held while flush 1 runs; picked up by close's flush
    await store.close();
    const chunks = await readSessionChunks(db, SESSION.sessionId);
    const totalBytes = chunks.reduce((sum, c) => sum + c.byteLength, 0);
    expect(totalBytes).toBe(15);
  });

  it('post-flush re-trigger: if buffer is still ≥ maxBytes after flush, flushes again immediately', async () => {
    const store = new EventStore(db, SESSION, { maxBytes: 10, intervalMs: 60_000 });
    store.append(new Uint8Array(10)); // triggers flush 1
    store.append(new Uint8Array(10)); // held; ≥ maxBytes → post-flush re-trigger starts flush 2
    // Two IDB writes need two setImmediate cycles; use a real settle that drains both.
    await new Promise(resolve => setTimeout(resolve, 10)); // let both flushes settle
    const chunks = await readSessionChunks(db, SESSION.sessionId);
    expect(chunks).toHaveLength(2);
    await store.close();
  });
});

describe('EventStore — close()', () => {
  it('close() flushes remaining frames and writes stoppedAt', async () => {
    const store = new EventStore(db, SESSION, { maxBytes: 1000, intervalMs: 60_000 });
    store.append(new Uint8Array([0xde, 0xad]));
    await store.close();
    const chunks = await readSessionChunks(db, SESSION.sessionId);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toEqual(new Uint8Array([0xde, 0xad]));
    const sessions = await listSessions(db);
    expect(sessions[0]!.stoppedAt).toBeDefined();
  });

  it('close() with empty buffer writes no chunk but still updates stoppedAt', async () => {
    const store = new EventStore(db, SESSION, { maxBytes: 1000, intervalMs: 60_000 });
    await store.close();
    const chunks = await readSessionChunks(db, SESSION.sessionId);
    expect(chunks).toHaveLength(0);
    const sessions = await listSessions(db);
    expect(sessions[0]!.stoppedAt).toBeDefined();
  });

  it('close() called immediately after construction awaits #initPromise before writing stoppedAt', async () => {
    // The constructor fire-and-forgets upsertSession({…no stoppedAt}).
    // close() must await that promise before writing stoppedAt, so the init upsert
    // cannot overwrite the stoppedAt written by close().
    const store = new EventStore(db, SESSION, { maxBytes: 1000, intervalMs: 60_000 });
    await store.close(); // called before initPromise may have settled
    const sessions = await listSessions(db);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.stoppedAt).toBeGreaterThan(0);
  });
});

describe('EventStore — timer flush', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('timer flush fires after intervalMs and writes a chunk', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearInterval'] });
    const store = new EventStore(db, SESSION, { maxBytes: 1000, intervalMs: 1000 });
    store.append(new Uint8Array([0xab]));

    await vi.advanceTimersByTimeAsync(999);
    let chunks = await readSessionChunks(db, SESSION.sessionId);
    expect(chunks).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(2); // cross the 1000 ms boundary
    chunks = await readSessionChunks(db, SESSION.sessionId);
    expect(chunks).toHaveLength(1);

    await store.close();
  });
});

describe('EventStore — constructor', () => {
  it('constructor upserts the initial session record with no stoppedAt', async () => {
    const store = new EventStore(db, SESSION, { maxBytes: 1000, intervalMs: 60_000 });
    await new Promise(resolve => setTimeout(resolve, 0));
    const sessions = await listSessions(db);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.sessionId).toBe(SESSION.sessionId);
    expect(sessions[0]!.startedAt).toBe(SESSION.startedAt);
    expect(sessions[0]!.url).toBe(SESSION.url);
    expect(sessions[0]!.stoppedAt).toBeUndefined();
    await store.close();
  });
});

describe('EventStore — null db (no-op mode)', () => {
  it('append, flush, and close are all silent no-ops when db is null', async () => {
    const store = new EventStore(null, SESSION);
    store.append(new Uint8Array([1, 2, 3]));
    await store.flush();
    await store.close(); // must not throw
  });
});

describe('EventStore — writeChunk failure', () => {
  it('chunkIndex advances even when writeChunk fails — next flush gets a fresh key', async () => {
    // Spy on writeChunk at the module level to make the first call reject
    const idbModule = await import('../../src/storage/idb.js');
    const spy = vi.spyOn(idbModule, 'writeChunk').mockRejectedValueOnce(new Error('quota exceeded'));

    const store = new EventStore(db, SESSION, { maxBytes: 10, intervalMs: 60_000 });
    store.append(new Uint8Array(10)); // triggers flush → writeChunk fails (chunkIndex 0 is used, then index advances to 1)
    await new Promise(resolve => setTimeout(resolve, 10)); // let the failed flush settle

    spy.mockRestore();

    store.append(new Uint8Array(5));  // triggers no flush (5 < 10); picked up by close
    await store.close(); // flushes remaining 5 bytes with chunkIndex 1

    const chunks = await readSessionChunks(db, SESSION.sessionId);
    // chunk 0 failed to write; chunk 1 (the remaining 5 bytes) succeeded
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.byteLength).toBe(5);

    spy.mockRestore(); // idempotent — safe to call twice
  });
});

describe('EventStore — flush() #closed guard', () => {
  it('flush() is a no-op after close() sets #closed — prevents post-stoppedAt writes', async () => {
    const idbModule = await import('../../src/storage/idb.js');
    const writeSpy = vi.spyOn(idbModule, 'writeChunk');

    const store = new EventStore(db, SESSION, { maxBytes: 1000, intervalMs: 60_000 });
    store.append(new Uint8Array([0xde, 0xad]));
    await store.close(); // flushes 0xde 0xad as chunk 0, then sets #closed, writes stoppedAt

    writeSpy.mockClear(); // ignore writeChunk calls from close()

    await store.flush(); // #closed guard must short-circuit without calling writeChunk

    expect(writeSpy).not.toHaveBeenCalled();
    writeSpy.mockRestore();
  });
});

describe('EventStore — close() flushes before marking closed', () => {
  it('writes buffered data to IDB before setting #closed, so the final chunk is not lost', async () => {
    const store = new EventStore(db, { sessionId: 'close-flush-test', startedAt: Date.now(), url: '' });

    // Append some data — enough to be in the buffer but below auto-flush threshold
    const payload = new Uint8Array([0xAA, 0xBB, 0xCC]);
    store.append(payload);

    // Before close: no chunks written yet (buffer not at flush threshold)
    const chunksBefore = await readSessionChunks(db, 'close-flush-test');
    expect(chunksBefore).toHaveLength(0);

    // close() should flush the buffered data to IDB
    await store.close();

    // After close: the chunk must exist
    const chunksAfter = await readSessionChunks(db, 'close-flush-test');
    expect(chunksAfter).toHaveLength(1);
    expect(Array.from(chunksAfter[0]!)).toEqual([0xAA, 0xBB, 0xCC]);
  });

  it('a manual flush() after close() is a no-op — no duplicate chunk written', async () => {
    const store = new EventStore(db, { sessionId: 'no-dup-chunk', startedAt: Date.now(), url: '' });

    store.append(new Uint8Array([0x01]));
    await store.close(); // flush happens here

    // Try to flush again — #closed guard should prevent this
    await store.flush();

    const chunks = await readSessionChunks(db, 'no-dup-chunk');
    expect(chunks).toHaveLength(1); // only one chunk; no duplicate
  });
});
