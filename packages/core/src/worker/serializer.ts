import { PAYLOAD_OFFSET, SLOT_SIZE } from '../transport/sab-constants.js';

export type SlotProcessResult = 'ok' | 'skip';

// Prototype stub. Phase 1 replaces this with compression + IndexedDB/OPFS/remote write.
export async function processSlot(_buf: Uint8Array): Promise<SlotProcessResult> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  return 'ok';
}

// Encodes a minimal SLOT_SIZE-byte event frame for writeSlot.
// Bytes 4–7 (event_id) are left zero — writeSlot fills them via Atomics.add.
export function encodeEvent(
  eventType: number,
  flags: number,
  payload: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(SLOT_SIZE);
  out[0] = eventType & 0xff;
  out[1] = flags & 0xff;
  const len = Math.min(payload.byteLength, SLOT_SIZE - PAYLOAD_OFFSET);
  out[2] = len & 0xff;
  out[3] = (len >> 8) & 0xff;
  out.set(payload.subarray(0, len), PAYLOAD_OFFSET);
  return out;
}
