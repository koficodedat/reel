import { createSABViews } from '../transport/sab.js';
import { createSlabViews } from '../transport/slab.js';
import { readLoop } from './read-loop.js';
import { processSlot } from './serializer.js';

interface InitMessage {
  type: 'init';
  sab: SharedArrayBuffer;
  sab2: SharedArrayBuffer;
  capacity: number;
}

postMessage({ type: 'ready' });

self.onmessage = async (event: MessageEvent<InitMessage>) => {
  if (event.data.type !== 'init') return;
  const { sab, sab2, capacity } = event.data;
  const { header, slots } = createSABViews(sab, capacity);
  const { slabHeader, slabData } = createSlabViews(sab2);
  await readLoop(header, slots, capacity, processSlot, slabHeader, slabData);
  postMessage({ type: 'worker-stopped' });
};
