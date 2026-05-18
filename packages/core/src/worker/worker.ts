import { createSABViews } from '../transport/sab.js';
import { createSlabViews } from '../transport/slab.js';
import { readLoop } from './read-loop.js';
import { decode } from '../transport/codec.js';
import { openDB } from '../storage/idb.js';
import { EventStore } from './event-store.js';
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
