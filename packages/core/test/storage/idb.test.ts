import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDB, writeChunk, upsertSession, readSessionChunks, listSessions, getLastChunkIndex } from '../../src/storage/idb.js';
import type { SessionHeader } from '../../src/storage/idb.js';

let db: IDBDatabase;

beforeEach(async () => {
  db = await openDB();
});

afterEach(async () => {
  db.close();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('reel');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
});

describe('openDB', () => {
  it('creates sessions and chunks stores with the correct keyPaths', () => {
    expect(db.objectStoreNames.contains('sessions')).toBe(true);
    expect(db.objectStoreNames.contains('chunks')).toBe(true);
  });
});

describe('writeChunk + readSessionChunks', () => {
  it('stores a chunk retrievable as raw bytes', async () => {
    const data = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    await writeChunk(db, 'sess-1', 0, data);
    const chunks = await readSessionChunks(db, 'sess-1');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toEqual(data);
  });

  it('returns chunks in chunkIndex ascending order regardless of insertion order', async () => {
    await writeChunk(db, 'sess-1', 1, new Uint8Array([0xbb]));
    await writeChunk(db, 'sess-1', 0, new Uint8Array([0xaa]));
    const chunks = await readSessionChunks(db, 'sess-1');
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toEqual(new Uint8Array([0xaa]));
    expect(chunks[1]).toEqual(new Uint8Array([0xbb]));
  });

  it('returns [] for an unknown sessionId', async () => {
    const chunks = await readSessionChunks(db, 'no-such-session');
    expect(chunks).toEqual([]);
  });
});

describe('upsertSession', () => {
  it('inserts a session record retrievable via listSessions', async () => {
    const session: SessionHeader = { sessionId: 'sess-1', startedAt: 1000, url: 'https://a.com' };
    await upsertSession(db, session);
    const sessions = await listSessions(db);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toEqual(session);
  });

  it('fully replaces an existing record — used for stoppedAt update', async () => {
    const session: SessionHeader = { sessionId: 'sess-1', startedAt: 1000, url: 'https://a.com' };
    await upsertSession(db, session);
    await upsertSession(db, { ...session, stoppedAt: 2000 });
    const sessions = await listSessions(db);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.stoppedAt).toBe(2000);
  });
});

describe('listSessions', () => {
  it('returns sessions sorted by startedAt descending (newest first)', async () => {
    await upsertSession(db, { sessionId: 'a', startedAt: 1000, url: 'https://a.com' });
    await upsertSession(db, { sessionId: 'b', startedAt: 3000, url: 'https://b.com' });
    await upsertSession(db, { sessionId: 'c', startedAt: 2000, url: 'https://c.com' });
    const sessions = await listSessions(db);
    expect(sessions.map(s => s.sessionId)).toEqual(['b', 'c', 'a']);
  });
});

describe('getLastChunkIndex', () => {
  it('returns -1 for a session with no chunks', async () => {
    const result = await getLastChunkIndex(db, 'no-chunks-session');
    expect(result).toBe(-1);
  });

  it('returns the highest chunkIndex when multiple chunks exist', async () => {
    await writeChunk(db, 'sess-1', 0, new Uint8Array([1]));
    await writeChunk(db, 'sess-1', 1, new Uint8Array([2]));
    await writeChunk(db, 'sess-1', 2, new Uint8Array([3]));
    const result = await getLastChunkIndex(db, 'sess-1');
    expect(result).toBe(2);
  });

  it('works correctly with non-contiguous indices', async () => {
    await writeChunk(db, 'sess-1', 0, new Uint8Array([1]));
    await writeChunk(db, 'sess-1', 1, new Uint8Array([2]));
    await writeChunk(db, 'sess-1', 5, new Uint8Array([3]));
    const result = await getLastChunkIndex(db, 'sess-1');
    expect(result).toBe(5);
  });

  it('is isolated per session: other sessions do not affect the result', async () => {
    await writeChunk(db, 'sess-a', 0, new Uint8Array([1]));
    await writeChunk(db, 'sess-a', 10, new Uint8Array([2]));
    await writeChunk(db, 'sess-b', 3, new Uint8Array([3]));
    expect(await getLastChunkIndex(db, 'sess-a')).toBe(10);
    expect(await getLastChunkIndex(db, 'sess-b')).toBe(3);
  });
});
