import { HEAD, TAIL, STOP, SLOT_SIZE } from '../transport/sab-constants.js';
import { writeHeartbeat } from './heartbeat.js';

export type SlotProcessor = (buf: Uint8Array) => Promise<unknown>;

// Single pre-allocated buffer — no per-slot slice() allocation.
const processingBuffer = new Uint8Array(SLOT_SIZE);

export async function readLoop(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
): Promise<void> {
  writeHeartbeat(header);

  while (Atomics.load(header, STOP) === 0) {
    writeHeartbeat(header);

    const head = Atomics.load(header, HEAD);
    if (head === Atomics.load(header, TAIL)) {
      if (Atomics.load(header, STOP) === 1) break;
      await Atomics.waitAsync(header, TAIL, head).value;
      continue;
    }

    // Copy slot into reusable buffer; process FIRST, then advance HEAD (at-least-once delivery)
    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));
    await processSlot(processingBuffer);
    Atomics.store(header, HEAD, (head + 1) % capacity);
    writeHeartbeat(header);
  }

  await drainRemainingSlots(header, slots, capacity, processSlot);
}

async function drainRemainingSlots(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
): Promise<void> {
  while (true) {
    const head = Atomics.load(header, HEAD);
    if (head === Atomics.load(header, TAIL)) break;
    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));
    await processSlot(processingBuffer);
    Atomics.store(header, HEAD, (head + 1) % capacity);
    writeHeartbeat(header);
  }
}
