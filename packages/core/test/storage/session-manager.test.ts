import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  openDB, upsertSession, writeChunk, readSessionChunks,
  deleteSession, finalizeSession,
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
