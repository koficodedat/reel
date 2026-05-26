import { createSABViews } from '../transport/sab.js';
import { createSlabViews } from '../transport/slab.js';
import { readLoop } from './read-loop.js';
import { decode } from '../transport/codec.js';
import { openDB, writeCanvasBlob } from '../storage/idb.js';
import { EventStore } from './event-store.js';
import type { RecordingEvent } from '../recording/events.js';
import type { SlotProcessor } from './read-loop.js';

const MAX_PENDING_BLOB_WRITES = 500;

interface InitMessage {
  type:      'init';
  sab:       SharedArrayBuffer;
  sab2:      SharedArrayBuffer;
  capacity:  number;
  sessionId: string;
  startedAt: number;
  url:       string;
}

type MCInitMessage = {
  type: 'mc-init';
  sessionId: string;
  startedAt: number;
  url: string;
};

export function createProcessSlot(
  store: Pick<EventStore, 'append'>,
  onEvent: (event: RecordingEvent) => void,
): SlotProcessor {
  return async (payload: Uint8Array) => {
    try {
      const event = decode(payload);
      onEvent(event);
      store.append(payload);
      return 'ok';
    } catch {
      return 'skip';
    }
  };
}

// Exported for testability — the WorkerGlobalScope guard prevents testing the bootstrap directly.
export function createFlushHandler(
  store: Pick<EventStore, 'flush'>,
): (msg: MessageEvent) => Promise<void> {
  return async (msg: MessageEvent) => {
    if (msg.data?.type === 'flush') await store.flush();
  };
}

type MCFlushMessage = { type: 'mc-flush'; buf: ArrayBuffer; byteLength: number; sendIdx: number };
type MCFlushAckMessage = { type: 'mc-flush-ack'; sendIdx: number; buf: ArrayBuffer };

// MC transport message protocol (main → worker unless noted):
//   mc-init  { sessionId, startedAt, url }             → worker replies mc-ready
//   mc-flush { buf, byteLength, sendIdx }               → worker appends raw bytes, replies mc-flush-ack { sendIdx, buf } (transfer)
//   stop     {}                                          → worker closes store, replies worker-stopped

// Exported for testability — creates a message handler for the MC transport path.
export function createMCHandler(
  store: Pick<EventStore, 'appendRaw' | 'close'>,
  post: (msg: object, transfer?: ArrayBuffer[]) => void,
): (msg: MessageEvent) => Promise<void> {
  return async (msg: MessageEvent): Promise<void> => {
    const data = msg.data as MCInitMessage | MCFlushMessage | MCFlushAckMessage | { type: string };
    if (!data) return;

    if (data.type === 'mc-init') {
      post({ type: 'mc-ready' });
      return;
    }

    if (data.type === 'mc-flush') {
      const { buf, byteLength, sendIdx } = data as MCFlushMessage;
      store.appendRaw(new Uint8Array(buf, 0, byteLength));
      post({ type: 'mc-flush-ack', sendIdx, buf }, [buf]);
      return;
    }

    if (data.type === 'stop') {
      await store.close();
      post({ type: 'worker-stopped' });
      return;
    }
  };
}

interface CanvasBlobMessage {
  type: 'canvas-blob';
  hashHi: number; hashLo: number;
  width: number; height: number;
  data: ArrayBuffer;
}

// Exported for unit-testability only. The live SAB/MC worker bootstrap uses inline equivalents
// that share the same pendingBlobWrites array with the flush handler — the exported form
// cannot share that array, so the two implementations intentionally diverge.
export function createCanvasBlobHandler(
  sessionId: string,
  writeFn: typeof writeCanvasBlob,
  pendingBlobHashes: Set<string>,
  pendingEvents: RecordingEvent[],
  flushPending: (availableHashes: Set<string>) => void,
): (msg: CanvasBlobMessage) => Promise<void> {
  return async (msg: CanvasBlobMessage) => {
    const db = await openDB();
    await writeFn(db, sessionId, {
      hashHi: msg.hashHi, hashLo: msg.hashLo,
      width: msg.width, height: msg.height,
      data: new Uint8Array(msg.data),
    });
    pendingBlobHashes.delete(`${msg.hashHi}:${msg.hashLo}`);
    flushPending(pendingBlobHashes);
  };
}

// Exported for unit-testability only. The live SAB/MC worker bootstrap uses inline equivalents
// that share the same pendingBlobWrites array with the flush handler — the exported form
// cannot share that array, so the two implementations intentionally diverge.
export function createCanvasFlushHandler(
  post: (msg: object) => void,
  drain: () => Promise<void>,
): (msg: { type: string }) => Promise<void> {
  return async (msg: { type: string }) => {
    if (msg.type !== 'canvas-flush') return;
    await drain();
    post({ type: 'canvas-flush-ack' });
  };
}

// Guard: only run worker bootstrap when executing inside a real Worker context.
// Importing this module in tests (Node/jsdom) must not call postMessage / access self.
declare var WorkerGlobalScope: { new(): object; prototype: object } | undefined;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  postMessage({ type: 'ready' });

  self.onmessage = async (event: MessageEvent<InitMessage | MCInitMessage | CanvasBlobMessage | { type: 'canvas-flush' }>) => {
    if (event.data.type === 'mc-init') {
      const { sessionId, startedAt, url } = event.data;
      const db = await openDB().catch(() => null);
      const store = new EventStore(db, { sessionId, startedAt, url });
      const mcHandler = createMCHandler(
        store,
        (msg, transfer) => postMessage(msg, { transfer: transfer ?? [] }),
      );

      const mcPendingBlobWrites: Promise<void>[] = [];

      self.onmessage = async (msg: MessageEvent) => {
        const type = (msg.data as { type?: string })?.type;

        if (type === 'canvas-blob') {
          const m = msg.data as CanvasBlobMessage;
          const p = openDB()
            .then(db => writeCanvasBlob(db, sessionId, {
              hashHi: m.hashHi, hashLo: m.hashLo,
              width: m.width, height: m.height,
              data: new Uint8Array(m.data),
            }))
            .catch(() => {});
          mcPendingBlobWrites.push(p);
          if (mcPendingBlobWrites.length > MAX_PENDING_BLOB_WRITES) mcPendingBlobWrites.splice(0, mcPendingBlobWrites.length - MAX_PENDING_BLOB_WRITES);
          return;
        }

        if (type === 'canvas-flush') {
          await Promise.all(mcPendingBlobWrites.splice(0));
          postMessage({ type: 'canvas-flush-ack' });
          return;
        }

        await mcHandler(msg);
      };

      await mcHandler(event);
      return;
    }

    if (event.data.type !== 'init') return;

    const { sab, sab2, capacity, sessionId, startedAt, url } = event.data;
    const { header, slots } = createSABViews(sab, capacity);
    const { slabHeader, slabData } = createSlabViews(sab2);
    const db = await openDB().catch(() => null);
    const store = new EventStore(db, { sessionId, startedAt, url });

    // Replace handler so post-init messages reach store via closure.
    // Init-handler's async frame continues below (readLoop → close → worker-stopped).
    const pendingBlobWrites: Promise<void>[] = [];

    self.onmessage = async (event: MessageEvent) => {
      const type = (event.data as { type?: string })?.type;

      if (type === 'canvas-blob') {
        const msg = event.data as CanvasBlobMessage;
        const p = openDB()
          .then(db => writeCanvasBlob(db, sessionId, {
            hashHi: msg.hashHi, hashLo: msg.hashLo,
            width: msg.width, height: msg.height,
            data: new Uint8Array(msg.data),
          }))
          .catch(() => {});
        pendingBlobWrites.push(p);
        if (pendingBlobWrites.length > MAX_PENDING_BLOB_WRITES) pendingBlobWrites.splice(0, pendingBlobWrites.length - MAX_PENDING_BLOB_WRITES);
        return;
      }

      if (type === 'canvas-flush') {
        await Promise.all(pendingBlobWrites.splice(0));
        self.postMessage({ type: 'canvas-flush-ack' });
        return;
      }

      if (type === 'flush') {
        await store.flush();
      }
    };

    const processSlot = createProcessSlot(store, (_event: RecordingEvent): void => {});
    await readLoop(header, slots, capacity, processSlot, slabHeader, slabData);
    await store.close();
    postMessage({ type: 'worker-stopped' });
  };
}
