import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDB, writeCanvasBlob, readCanvasBlobsByHashes, deleteSession } from '../../src/storage/idb.js';
import { writeChunk, upsertSession } from '../../src/storage/idb.js';

let db: IDBDatabase;

beforeEach(async () => { db = await openDB(); });
afterEach(async () => {
  db.close();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('reel');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
});

describe('openDB', () => {
  it('creates canvas_blobs store', () => {
    expect(db.objectStoreNames.contains('canvas_blobs')).toBe(true);
  });
});

describe('writeCanvasBlob + readCanvasBlobsByHashes', () => {
  it('stores a blob and retrieves it by hash pair', async () => {
    const data = new Uint8Array([1, 2, 3, 4]);
    await writeCanvasBlob(db, 'sess-1', { hashHi: 0xAA, hashLo: 0xBB, width: 1, height: 1, data });
    const results = await readCanvasBlobsByHashes(db, 'sess-1', [[0xAA, 0xBB]]);
    expect(results).toHaveLength(1);
    expect(results[0]!.hashHi).toBe(0xAA);
    expect(results[0]!.hashLo).toBe(0xBB);
    expect(results[0]!.width).toBe(1);
    expect(results[0]!.height).toBe(1);
    expect(new Uint8Array(results[0]!.data)).toEqual(data);
  });

  it('returns only requested hashes', async () => {
    await writeCanvasBlob(db, 'sess-1', { hashHi: 1, hashLo: 1, width: 1, height: 1, data: new Uint8Array([1]) });
    await writeCanvasBlob(db, 'sess-1', { hashHi: 2, hashLo: 2, width: 1, height: 1, data: new Uint8Array([2]) });
    const results = await readCanvasBlobsByHashes(db, 'sess-1', [[1, 1]]);
    expect(results).toHaveLength(1);
    expect(results[0]!.hashHi).toBe(1);
  });

  it('returns empty array when no hashes provided', async () => {
    const results = await readCanvasBlobsByHashes(db, 'sess-1', []);
    expect(results).toHaveLength(0);
  });
});

describe('deleteSession cleans up canvas_blobs', () => {
  it('deletes canvas_blobs entries for the session', async () => {
    await upsertSession(db, { sessionId: 'sess-del', startedAt: 1, url: 'http://x.com' });
    await writeCanvasBlob(db, 'sess-del', { hashHi: 5, hashLo: 5, width: 1, height: 1, data: new Uint8Array([9]) });
    await deleteSession(db, 'sess-del');
    const results = await readCanvasBlobsByHashes(db, 'sess-del', [[5, 5]]);
    expect(results).toHaveLength(0);
  });
});
