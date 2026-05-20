import { describe, it, expect } from 'vitest';
import { openDB, upsertSession, writeChunk, readSessionChunks } from '../../src/storage/idb.js';
import { encode, decodeChunk } from '../../src/transport/codec.js';
import { PAYLOAD_OFFSET } from '../../src/transport/sab-constants.js';
import type { RecordingEvent } from '../../src/recording/events.js';

function stripHeader(event: RecordingEvent): Uint8Array {
  return encode(event).subarray(PAYLOAD_OFFSET);
}

function buildChunk(events: RecordingEvent[]): Uint8Array {
  const parts = events.map(stripHeader);
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out;
}

describe('codec → IDB → decode end-to-end', () => {
  it('two chunks written to IDB are read back and decoded identically', async () => {
    const db = await openDB();
    try {
      const sessionId = 'e2e-test-session-001';

      await upsertSession(db, {
        sessionId,
        startedAt: 1_000_000,
        stoppedAt: 1_005_000,
        url: 'https://example.com/',
      });

      const chunk0Events: RecordingEvent[] = [
        { type: 'resize',     width: 1280, height: 720, ts: 100 },
        { type: 'navigation', url: 'https://example.com/', method: 'push', ts: 200 },
      ];
      const chunk1Events: RecordingEvent[] = [
        { type: 'scroll',  targetNodeId: 1, x: 0, y: 100, ts: 1_000 },
        { type: 'pointer', kind: 'pointerdown', targetNodeId: 2, x: 50, y: 80, retargeted: false, ts: 2_000 },
        { type: 'pointer', kind: 'pointerup',   targetNodeId: 2, x: 50, y: 80, retargeted: false, ts: 2_050 },
      ];

      await writeChunk(db, sessionId, 0, buildChunk(chunk0Events));
      await writeChunk(db, sessionId, 1, buildChunk(chunk1Events));

      const chunks = await readSessionChunks(db, sessionId);
      expect(chunks).toHaveLength(2);

      expect(decodeChunk(chunks[0]!)).toEqual(chunk0Events);
      expect(decodeChunk(chunks[1]!)).toEqual(chunk1Events);
    } finally {
      db.close();
    }
  });

  it('chunks are returned in chunkIndex order regardless of write order', async () => {
    const db = await openDB();
    try {
      const sessionId = 'e2e-test-session-002';

      await upsertSession(db, { sessionId, startedAt: 1_000_000, stoppedAt: 1_005_000, url: 'https://example.com/' });

      const firstEvent:  RecordingEvent = { type: 'resize', width: 800, height: 600, ts: 100 };
      const secondEvent: RecordingEvent = { type: 'resize', width: 900, height: 700, ts: 200 };

      // Write in reverse order
      await writeChunk(db, sessionId, 1, buildChunk([secondEvent]));
      await writeChunk(db, sessionId, 0, buildChunk([firstEvent]));

      const chunks = await readSessionChunks(db, sessionId);
      expect(decodeChunk(chunks[0]!)).toEqual([firstEvent]);
      expect(decodeChunk(chunks[1]!)).toEqual([secondEvent]);
    } finally {
      db.close();
    }
  });

  it('empty chunk round-trips to empty event array', async () => {
    const db = await openDB();
    try {
      const sessionId = 'e2e-test-session-003';

      await upsertSession(db, { sessionId, startedAt: 1_000_000, stoppedAt: 1_001_000, url: 'https://example.com/' });
      await writeChunk(db, sessionId, 0, new Uint8Array(0));

      const chunks = await readSessionChunks(db, sessionId);
      expect(decodeChunk(chunks[0]!)).toEqual([]);
    } finally {
      db.close();
    }
  });
});
