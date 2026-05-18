import { createSABViews } from '../transport/sab.js';
import { createSlabViews } from '../transport/slab.js';
import { readLoop } from './read-loop.js';
import { decode } from '../transport/codec.js';
import { openDB } from '../storage/idb.js';
import { EventStore } from './event-store.js';
import { createMCBuffer } from '../transport/mc.js';
import type { MCBuffer } from '../transport/mc.js';
import type { RecordingEvent } from '../recording/events.js';
import type { SlotProcessor } from './read-loop.js';

interface InitMessage {
  type:      'init';
  sab:       SharedArrayBuffer;
  sab2:      SharedArrayBuffer;
  capacity:  number;
  sessionId: string;
  startedAt: number;
  url:       string;
}

type MCInitMessage = { type: 'mc-init'; buffers: [ArrayBuffer, ArrayBuffer] };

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

// Exported for testability — creates a message handler for the MC transport path.
// The handler returns { mcBuffer } after mc-init so tests can interact with the MCBuffer.
export function createMCHandler(
  store: Pick<EventStore, 'appendRaw' | 'close'>,
  post: (msg: object, transfer?: ArrayBuffer[]) => void,
): (msg: MessageEvent) => Promise<{ mcBuffer: MCBuffer } | undefined> {
  let mcBuffer: MCBuffer | null = null;

  return async (msg: MessageEvent): Promise<{ mcBuffer: MCBuffer } | undefined> => {
    const data = msg.data as { type: string; buffers?: [ArrayBuffer, ArrayBuffer]; sendIdx?: number; buf?: ArrayBuffer };
    if (!data) return undefined;

    if (data.type === 'mc-init') {
      const [buf0, buf1] = data.buffers!;
      mcBuffer = createMCBuffer({
        batchSizeBytes: 65536,
        buffers: [buf0, buf1],
        onFlush(buf: ArrayBuffer, byteLength: number, sendIdx: number) {
          store.appendRaw(new Uint8Array(buf, 0, byteLength));
          post({ type: 'mc-flush', buf, sendIdx }, [buf]);
        },
        onOverflow() {
          // no-op — MCBuffer silently drops on overflow
        },
      });
      post({ type: 'mc-ready' });
      return { mcBuffer };
    }

    if (data.type === 'mc-flush-ack') {
      mcBuffer?.returnBuffer(data.sendIdx!, data.buf!);
      return undefined;
    }

    if (data.type === 'stop') {
      mcBuffer?.flushTick();
      await store.close();
      return undefined;
    }

    return undefined;
  };
}

// Guard: only run worker bootstrap when executing inside a real Worker context.
// Importing this module in tests (Node/jsdom) must not call postMessage / access self.
declare var WorkerGlobalScope: { new(): object; prototype: object } | undefined;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  postMessage({ type: 'ready' });

  self.onmessage = async (event: MessageEvent<InitMessage>) => {
    if (event.data.type !== 'init') return;

    const { sab, sab2, capacity, sessionId, startedAt, url } = event.data;
    const { header, slots } = createSABViews(sab, capacity);
    const { slabHeader, slabData } = createSlabViews(sab2);
    const db = await openDB().catch(() => null);
    const store = new EventStore(db, { sessionId, startedAt, url });

    // Replace handler so post-init messages reach store via closure.
    // Init-handler's async frame continues below (readLoop → close → worker-stopped).
    self.onmessage = createFlushHandler(store);

    const processSlot = createProcessSlot(store, (_event: RecordingEvent): void => {});
    await readLoop(header, slots, capacity, processSlot, slabHeader, slabData);
    await store.close();
    postMessage({ type: 'worker-stopped' });
  };
}
