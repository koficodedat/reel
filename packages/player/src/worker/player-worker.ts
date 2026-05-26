import { openDB, getSession, getLastChunkIndex, readChunk, decodeChunk, readCanvasBlobsByHashes } from '@reel/core';
import { hasTs } from '../scheduler.js';
import type { RecordingEvent } from '@reel/core';

// ── Message types ─────────────────────────────────────────────────────────────

interface InitMsg    { type: 'init';     sessionId: string; prefetchChunks: number }
interface ConsumedMsg{ type: 'consumed'; chunkIndex: number }
interface SeekMsg    { type: 'seek' }
interface PrefetchMsg{ type: 'prefetch'; fromMs: number; toMs: number }
interface DestroyMsg { type: 'destroy' }
type InMsg = InitMsg | ConsumedMsg | SeekMsg | PrefetchMsg | DestroyMsg;

// ── Exported helpers (tested via player.test.ts mock) ────────────────────────

export function computeCoveredUntilMs(events: RecordingEvent[]): number {
  let max = 0;
  for (const e of events) {
    if (hasTs(e) && e.ts > 0 && e.ts > max) max = e.ts;
  }
  return max;
}

export function collectBlobHashes(events: RecordingEvent[]): Array<[number, number]> {
  const hashes: Array<[number, number]> = [];
  const seen = new Set<string>();
  for (const ev of events) {
    if (ev.type === 'canvas-2d-call') {
      for (const arg of ev.args) {
        if (arg.k === 'bitmap' || arg.k === 'video' || arg.k === 'idata') {
          const key = `${arg.hashHi}:${arg.hashLo}`;
          if (!seen.has(key)) { seen.add(key); hashes.push([arg.hashHi, arg.hashLo]); }
        }
      }
    } else if (ev.type === 'canvas-epoch' && ev.checkpoint) {
      const key = `${ev.checkpoint.hashHi}:${ev.checkpoint.hashLo}`;
      if (!seen.has(key)) { seen.add(key); hashes.push([ev.checkpoint.hashHi, ev.checkpoint.hashLo]); }
    }
  }
  return hashes;
}

// ── Worker bootstrap ─────────────────────────────────────────────────────────

// @ts-ignore WorkerGlobalScope is only available in worker context
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let db: IDBDatabase | null = null;
  let sessionId = '';
  let prefetchChunks = 2;
  let lastPostedChunkIndex = -1;
  let lastConsumedChunkIndex = -1;
  let lastChunkIndex = -1;
  let seekPending = false;

  postMessage({ type: 'ready' });

  async function decodeAndPost(idx: number): Promise<void> {
    const chunk = await readChunk(db!, sessionId, idx);
    if (!chunk) { postMessage({ type: 'exhausted' }); return; }
    try {
      const events = decodeChunk(chunk);
      const coveredUntilMs = computeCoveredUntilMs(events);
      const blobHashes = collectBlobHashes(events);
      let blobs: Array<{ hashHi: number; hashLo: number; width: number; height: number; data: ArrayBuffer }> | undefined;
      if (blobHashes.length > 0) {
        const fetched = await readCanvasBlobsByHashes(db!, sessionId, blobHashes);
        if (fetched.length > 0) blobs = fetched;
      }
      const transferables: Transferable[] = blobs?.map(b => b.data) ?? [];
      (self as unknown as { postMessage(data: unknown, options: { transfer: Transferable[] }): void }).postMessage(
        { type: 'events', events, chunkIndex: idx, coveredUntilMs, blobs },
        { transfer: transferables }
      );
      lastPostedChunkIndex = idx;
    } catch (err) {
      postMessage({ type: 'error', message: String(err) });
    }
  }

  async function pumpChunks(depthOverride?: number): Promise<void> {
    const depth = depthOverride ?? prefetchChunks;
    while (true) {
      if (seekPending) return;
      const pending = lastPostedChunkIndex - lastConsumedChunkIndex;
      if (pending >= depth) return; // wait for 'consumed'
      const next = lastPostedChunkIndex + 1;
      if (next > lastChunkIndex) { postMessage({ type: 'exhausted' }); return; }
      await decodeAndPost(next);
    }
  }

  self.onmessage = async (e: MessageEvent<InMsg>) => {
    const msg = e.data;
    if (msg.type === 'init') {
      sessionId = msg.sessionId;
      prefetchChunks = msg.prefetchChunks;
      db = await openDB().catch(() => null);
      if (!db) { postMessage({ type: 'error', message: 'IDB unavailable' }); return; }
      const session = await getSession(db, sessionId);
      if (!session) { postMessage({ type: 'error', message: 'session not found' }); return; }
      lastChunkIndex = await getLastChunkIndex(db, sessionId);
      postMessage({
        type: 'session-meta',
        lastChunkIndex,
        startedAt: session.startedAt,
        stoppedAt: session.stoppedAt,
        url: session.url,
      });
      if (lastChunkIndex === -1) { postMessage({ type: 'exhausted' }); return; }
      await pumpChunks();
    } else if (msg.type === 'consumed') {
      lastConsumedChunkIndex = msg.chunkIndex;
      await pumpChunks();
    } else if (msg.type === 'seek') {
      seekPending = true;
      lastPostedChunkIndex = -1;
      lastConsumedChunkIndex = -1;
      seekPending = false;
      await pumpChunks();
    } else if (msg.type === 'prefetch') {
      // Eagerly burst 3 additional chunks beyond normal backpressure window.
      // fromMs/toMs are advisory — time→chunk mapping requires an IDB index
      // that will be added in Phase 1.11 (proactive range prefetch).
      await pumpChunks(prefetchChunks + 3);
    } else if (msg.type === 'destroy') {
      db?.close();
    }
  };
}
