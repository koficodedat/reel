import { HEAD, TAIL, STOP, SLOT_SIZE, FLAGS_OFFSET, PAYLOAD_LEN_OFFSET, PAYLOAD_OFFSET, FLAG_IS_SLAB_PTR } from '../transport/sab-constants.js';
import { freeSlab } from '../transport/slab.js';
import { writeHeartbeat } from './heartbeat.js';

export type SlotProcessor = (buf: Uint8Array) => Promise<'ok' | 'skip' | void>;

export async function readLoop(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
  slabHeader: Int32Array,
  slabData: Uint8Array,
): Promise<void> {
  const processingBuffer = new Uint8Array(SLOT_SIZE);
  writeHeartbeat(header);

  while (Atomics.load(header, STOP) === 0) {
    writeHeartbeat(header);

    const head = Atomics.load(header, HEAD);
    if (head === Atomics.load(header, TAIL)) {
      if (Atomics.load(header, STOP) === 1) break;
      await Atomics.waitAsync(header, TAIL, head).value;
      continue;
    }

    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));
    await dereferenceAndProcess(processingBuffer, slabHeader, slabData, processSlot);
    Atomics.store(header, HEAD, (head + 1) % capacity);
    writeHeartbeat(header);
  }

  await drainRemainingSlots(header, slots, capacity, processSlot, slabHeader, slabData, processingBuffer);
}

async function dereferenceAndProcess(
  slotBuf: Uint8Array,
  slabHeader: Int32Array,
  slabData: Uint8Array,
  processSlot: SlotProcessor,
): Promise<void> {
  if ((slotBuf[FLAGS_OFFSET] ?? 0) & FLAG_IS_SLAB_PTR) {
    const dv = new DataView(slotBuf.buffer, slotBuf.byteOffset + PAYLOAD_OFFSET, 8);
    const offset = dv.getUint32(0, true);
    const size   = dv.getUint32(4, true);
    // slice() allocates an owned copy — must NOT use subarray() here.
    // subarray returns a view; freeSlab before processSlot completes could corrupt it.
    const payload = slabData.slice(offset, offset + size);
    freeSlab(slabHeader, size);
    await processSlot(payload);
  } else {
    const payloadLen = new DataView(slotBuf.buffer, slotBuf.byteOffset)
      .getUint16(PAYLOAD_LEN_OFFSET, true);
    await processSlot(slotBuf.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + payloadLen));
  }
}

async function drainRemainingSlots(
  header: Int32Array,
  slots: Uint8Array,
  capacity: number,
  processSlot: SlotProcessor,
  slabHeader: Int32Array,
  slabData: Uint8Array,
  processingBuffer: Uint8Array,
): Promise<void> {
  while (true) {
    const head = Atomics.load(header, HEAD);
    if (head === Atomics.load(header, TAIL)) break;
    processingBuffer.set(slots.subarray(head * SLOT_SIZE, (head + 1) * SLOT_SIZE));
    await dereferenceAndProcess(processingBuffer, slabHeader, slabData, processSlot);
    Atomics.store(header, HEAD, (head + 1) % capacity);
    writeHeartbeat(header);
  }
}
