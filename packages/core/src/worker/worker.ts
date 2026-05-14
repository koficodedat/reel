import { createSABViews } from '../transport/sab.js';
import { createSlabViews } from '../transport/slab.js';
import { readLoop } from './read-loop.js';
import { processSlot } from './serializer.js';

interface InitMessage {
  type: 'init';
  sab: SharedArrayBuffer;
  slabSab: SharedArrayBuffer;
  capacity: number;
}

// Signal readiness immediately on construction.
postMessage({ type: 'ready' });

self.onmessage = async (event: MessageEvent<InitMessage>) => {
  if (event.data.type !== 'init') return;
  const { sab, slabSab, capacity } = event.data;
  const { header, slots } = createSABViews(sab, capacity);
  const { slabHeader, slabData } = createSlabViews(slabSab);
  await readLoop(header, slots, capacity, processSlot, slabHeader, slabData);
  postMessage({ type: 'worker-stopped' });
};
