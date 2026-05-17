import { describe, it, expect, beforeEach } from 'vitest';
import { openDB, writeChunk, upsertSession, readChunk, getSession, getLastChunkIndex } from '../../src/storage/idb.js';

let db: IDBDatabase;

beforeEach(async () => {
  db = await openDB();
  // Seed: one session, two chunks
  await upsertSession(db, { sessionId: 's1', startedAt: 1000, url: 'https://x.com', stoppedAt: 2000 });
  await writeChunk(db, 's1', 0, new Uint8Array([1, 2, 3]));
  await writeChunk(db, 's1', 1, new Uint8Array([4, 5, 6]));
});

describe('readChunk', () => {
  it('returns the data for an existing [sessionId, chunkIndex]', async () => {
    const data = await readChunk(db, 's1', 0);
    expect(data).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('returns undefined for a missing chunkIndex', async () => {
    expect(await readChunk(db, 's1', 99)).toBeUndefined();
  });

  it('returns undefined for a missing sessionId', async () => {
    expect(await readChunk(db, 'nope', 0)).toBeUndefined();
  });
});

describe('getSession', () => {
  it('returns the SessionHeader for an existing sessionId', async () => {
    const s = await getSession(db, 's1');
    expect(s).toEqual({ sessionId: 's1', startedAt: 1000, url: 'https://x.com', stoppedAt: 2000 });
  });

  it('returns undefined for a missing sessionId', async () => {
    expect(await getSession(db, 'nope')).toBeUndefined();
  });
});

describe('getLastChunkIndex', () => {
  it('returns highest chunkIndex for a session with chunks', async () => {
    expect(await getLastChunkIndex(db, 's1')).toBe(1);
  });

  it('returns -1 when no chunks exist for session', async () => {
    await upsertSession(db, { sessionId: 's2', startedAt: 1000, url: 'https://x.com' });
    expect(await getLastChunkIndex(db, 's2')).toBe(-1);
  });
});
