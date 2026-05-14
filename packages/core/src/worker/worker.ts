import { createSABViews } from '../transport/sab.js';
import { readLoop } from './read-loop.js';
import { processSlot } from './serializer.js';

interface InitMessage {
  type: 'init';
  sab: SharedArrayBuffer;
  capacity: number;
}

// Signal readiness immediately on construction.
postMessage({ type: 'ready' });

self.onmessage = async (event: MessageEvent<InitMessage>) => {
  if (event.data.type !== 'init') return;
  const { sab, capacity } = event.data;
  const { header, slots } = createSABViews(sab, capacity);
  await readLoop(header, slots, capacity, processSlot);
  postMessage({ type: 'worker-stopped' });
};
