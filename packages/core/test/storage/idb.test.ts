import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDB, writeChunk, upsertSession, readSessionChunks, listSessions, getLastChunkIndex, setShareUrl, getSession, updateSessionMetadata } from '../../src/storage/idb.js';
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

describe('setShareUrl', () => {
  it('writes shareUrl to the existing SessionHeader', async () => {
    await upsertSession(db, { sessionId: 'sess-share', startedAt: 1000, url: 'https://a.com', stoppedAt: 2000 });
    await setShareUrl(db, 'sess-share', 'https://share.example.com/abc');
    const record = await getSession(db, 'sess-share');
    expect(record?.shareUrl).toBe('https://share.example.com/abc');
  });

  it('does not overwrite other SessionHeader fields when writing shareUrl', async () => {
    await upsertSession(db, { sessionId: 'sess-preserve', startedAt: 500, url: 'https://b.com', stoppedAt: 1500 });
    await setShareUrl(db, 'sess-preserve', 'https://share.example.com/xyz');
    const record = await getSession(db, 'sess-preserve');
    expect(record?.startedAt).toBe(500);
    expect(record?.url).toBe('https://b.com');
    expect(record?.stoppedAt).toBe(1500);
  });

  it('throws Error("session-not-found") when sessionId does not exist', async () => {
    await expect(setShareUrl(db, 'nonexistent', 'https://share.example.com/x')).rejects.toThrow('session-not-found');
  });

  it('overwrites a previously set shareUrl', async () => {
    await upsertSession(db, { sessionId: 'sess-overwrite', startedAt: 1000, url: 'https://c.com', stoppedAt: 2000 });
    await setShareUrl(db, 'sess-overwrite', 'https://old.example.com');
    await setShareUrl(db, 'sess-overwrite', 'https://new.example.com');
    const record = await getSession(db, 'sess-overwrite');
    expect(record?.shareUrl).toBe('https://new.example.com');
  });
});

describe('SessionHeader shareUrl field', () => {
  it('old records without shareUrl read back with shareUrl as undefined', async () => {
    // Simulate a record without shareUrl (as would exist before Phase 1.13)
    await upsertSession(db, { sessionId: 'old-sess', startedAt: 1000, url: 'https://d.com' });
    const record = await getSession(db, 'old-sess');
    expect(record?.shareUrl).toBeUndefined();
  });
});

describe('updateSessionMetadata', () => {
  it('writes metadata onto an existing session record', async () => {
    await upsertSession(db, { sessionId: 'sess-meta-1', startedAt: 1000, url: 'https://example.com', stoppedAt: 2000 });
    await updateSessionMetadata(db, 'sess-meta-1', { env: 'prod', build: '1.0.0' });

    const session = await getSession(db, 'sess-meta-1');
    expect(session?.metadata).toEqual({ env: 'prod', build: '1.0.0' });
  });

  it('preserves stoppedAt and other existing fields when writing metadata', async () => {
    await upsertSession(db, { sessionId: 'sess-meta-2', startedAt: 1000, url: 'https://example.com', stoppedAt: 9999 });
    await updateSessionMetadata(db, 'sess-meta-2', { key: 'val' });

    const session = await getSession(db, 'sess-meta-2');
    expect(session?.stoppedAt).toBe(9999);
    expect(session?.url).toBe('https://example.com');
    expect(session?.metadata).toEqual({ key: 'val' });
  });

  it('silently resolves without writing when session does not exist', async () => {
    await expect(updateSessionMetadata(db, 'nonexistent', { key: 'val' })).resolves.toBeUndefined();
    expect(await getSession(db, 'nonexistent')).toBeUndefined();
  });

  it('overwrites the entire metadata object on a second call', async () => {
    await upsertSession(db, { sessionId: 'sess-meta-3', startedAt: 1000, url: 'https://example.com' });
    await updateSessionMetadata(db, 'sess-meta-3', { env: 'prod' });
    await updateSessionMetadata(db, 'sess-meta-3', { env: 'staging' });

    const session = await getSession(db, 'sess-meta-3');
    expect(session?.metadata).toEqual({ env: 'staging' });
  });
});
