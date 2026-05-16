import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  openDB, upsertSession, writeChunk, readSessionChunks,
  deleteSession, finalizeSession, deleteExpiredSessions,
} from '../../src/storage/idb.js';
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
    req.onerror  = () => resolve();
  });
});

describe('deleteSession', () => {
  it('removes the session header and all its chunks atomically', async () => {
    await upsertSession(db, { sessionId: 'sess-1', startedAt: 1000, url: 'https://a.com' });
    await writeChunk(db, 'sess-1', 0, new Uint8Array([0xaa]));
    await writeChunk(db, 'sess-1', 1, new Uint8Array([0xbb]));
    await writeChunk(db, 'sess-1', 2, new Uint8Array([0xcc]));

    await deleteSession(db, 'sess-1');

    expect(await readSessionChunks(db, 'sess-1')).toEqual([]);

    const sessions = await new Promise<SessionHeader[]>((resolve) => {
      const tx = db.transaction('sessions', 'readonly');
      const req = tx.objectStore('sessions').getAll();
      req.onsuccess = () => resolve(req.result as SessionHeader[]);
    });
    expect(sessions.find(s => s.sessionId === 'sess-1')).toBeUndefined();
  });

  it('resolves without throwing for a non-existent sessionId', async () => {
    await expect(deleteSession(db, 'no-such-id')).resolves.toBeUndefined();
  });
});

describe('finalizeSession', () => {
  it('writes stoppedAt to the existing record without altering other fields', async () => {
    await upsertSession(db, { sessionId: 'sess-1', startedAt: 1000, url: 'https://a.com' });

    await finalizeSession(db, 'sess-1', 2000);

    const sessions = await new Promise<SessionHeader[]>((resolve) => {
      const tx = db.transaction('sessions', 'readonly');
      const req = tx.objectStore('sessions').getAll();
      req.onsuccess = () => resolve(req.result as SessionHeader[]);
    });
    const record = sessions.find(s => s.sessionId === 'sess-1')!;
    expect(record.stoppedAt).toBe(2000);
    expect(record.startedAt).toBe(1000);
    expect(record.url).toBe('https://a.com');
  });

  it('resolves without throwing for a non-existent sessionId', async () => {
    await expect(finalizeSession(db, 'no-such-id', 9999)).resolves.toBeUndefined();
  });
});

describe('deleteExpiredSessions', () => {
  it('removes sessions with startedAt before the cutoff and all their chunks', async () => {
    const now = Date.now();
    await upsertSession(db, { sessionId: 'old-1', startedAt: now - 10000, url: 'https://a.com' });
    await upsertSession(db, { sessionId: 'old-2', startedAt: now - 20000, url: 'https://b.com' });
    await upsertSession(db, { sessionId: 'fresh', startedAt: now - 100,   url: 'https://c.com' });
    await writeChunk(db, 'old-1', 0, new Uint8Array([0x01]));
    await writeChunk(db, 'old-2', 0, new Uint8Array([0x02]));
    await writeChunk(db, 'fresh', 0, new Uint8Array([0x03]));

    await deleteExpiredSessions(db, 5000); // cutoff = now - 5000 ms

    const sessions = await new Promise<SessionHeader[]>((resolve) => {
      const tx = db.transaction('sessions', 'readonly');
      const req = tx.objectStore('sessions').getAll();
      req.onsuccess = () => resolve(req.result as SessionHeader[]);
    });
    expect(sessions.find(s => s.sessionId === 'old-1')).toBeUndefined();
    expect(sessions.find(s => s.sessionId === 'old-2')).toBeUndefined();
    expect(sessions.find(s => s.sessionId === 'fresh')).toBeDefined();
    expect(await readSessionChunks(db, 'old-1')).toEqual([]);
    expect(await readSessionChunks(db, 'old-2')).toEqual([]);
    expect(await readSessionChunks(db, 'fresh')).toHaveLength(1);
  });

  it('is a no-op when all sessions are within the cutoff', async () => {
    const now = Date.now();
    await upsertSession(db, { sessionId: 'sess-1', startedAt: now - 100, url: 'https://a.com' });
    await upsertSession(db, { sessionId: 'sess-2', startedAt: now - 200, url: 'https://b.com' });
    await writeChunk(db, 'sess-1', 0, new Uint8Array([0x01]));
    await writeChunk(db, 'sess-2', 0, new Uint8Array([0x02]));

    await deleteExpiredSessions(db, 5000);

    expect(await readSessionChunks(db, 'sess-1')).toHaveLength(1);
    expect(await readSessionChunks(db, 'sess-2')).toHaveLength(1);
  });

  it('chunks of an expired session are deleted alongside its header — no orphans', async () => {
    const now = Date.now();
    await upsertSession(db, { sessionId: 'expired', startedAt: now - 10000, url: 'https://a.com' });
    await writeChunk(db, 'expired', 0, new Uint8Array([0x01]));
    await writeChunk(db, 'expired', 1, new Uint8Array([0x02]));

    await deleteExpiredSessions(db, 5000);

    expect(await readSessionChunks(db, 'expired')).toEqual([]);
  });
});
