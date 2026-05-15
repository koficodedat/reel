import { createSABViews } from '../transport/sab.js';
import { createSlabViews } from '../transport/slab.js';
import { readLoop } from './read-loop.js';
import { decode } from '../transport/codec.js';
import type { RecordingEvent } from '../recording/events.js';
import type { SlotProcessor } from './read-loop.js';

interface InitMessage {
  type: 'init';
  sab: SharedArrayBuffer;
  sab2: SharedArrayBuffer;
  capacity: number;
}

export function createProcessSlot(
  onEvent: (event: RecordingEvent) => void,
): SlotProcessor {
  return async (payload: Uint8Array) => {
    try {
      const event = decode(payload);
      onEvent(event);
      return 'ok';
    } catch {
      return 'skip';
    }
  };
}

// Guard: only run worker bootstrap when executing inside a real Worker context.
// Importing this module in tests (Node/jsdom) must not call postMessage / access self.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  postMessage({ type: 'ready' });

  self.onmessage = async (event: MessageEvent<InitMessage>) => {
    if (event.data.type !== 'init') return;
    const { sab, sab2, capacity } = event.data;
    const { header, slots } = createSABViews(sab, capacity);
    const { slabHeader, slabData } = createSlabViews(sab2);
    const processSlot = createProcessSlot(
      (_event: RecordingEvent): void => { /* Phase 1.6: IndexedDB write */ },
    );
    await readLoop(header, slots, capacity, processSlot, slabHeader, slabData);
    postMessage({ type: 'worker-stopped' });
  };
}
