import {
  HEAD, TAIL, LAST_EVENT_ID,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
  EVENT_TYPE_OFFSET, FLAGS_OFFSET, PAYLOAD_LEN_OFFSET,
  EVENT_ID_OFFSET, PAYLOAD_OFFSET, PAYLOAD_MAX,
  FLAG_IS_SLAB_PTR,
} from './sab-constants.js';
import { allocSlab } from './slab.js';
import type { SessionRecorderConfig } from '../config/types.js';

export interface SABViews {
  header: Int32Array;
  slots: Uint8Array;
}

export interface SlotHeader {
  eventType: number;
  flags: number;
  payloadLen: number;
  eventId: number;
}

export function createSABViews(sab: SharedArrayBuffer, capacity: number): SABViews {
  return {
    header: new Int32Array(sab, 0, HEADER_INT32_COUNT),
    slots: new Uint8Array(sab, HEADER_BYTE_SIZE, capacity * SLOT_SIZE),
  };
}

export function writeSlot(
  header: Int32Array,
  slots: Uint8Array,
  data: Uint8Array,
  capacity: number,
  slabHeader: Int32Array,
  slabData: Uint8Array,
  onOverflow: SessionRecorderConfig['eventQueue']['onOverflow'],
): boolean {
  const tail = Atomics.load(header, TAIL);
  const nextTail = (tail + 1) % capacity;
  if (nextTail === Atomics.load(header, HEAD)) return false;

  const payloadLen = (data[PAYLOAD_LEN_OFFSET] ?? 0) | ((data[PAYLOAD_LEN_OFFSET + 1] ?? 0) << 8);
  const offset = tail * SLOT_SIZE;

  if (payloadLen > PAYLOAD_MAX) {
    // Oversized payload — spill to slab.
    // Phase 1.1: all onOverflow policies act as drop-newest (slab full → drop).
    if (data.byteLength < PAYLOAD_OFFSET + payloadLen) return false;
    const slabOffset = allocSlab(slabHeader, payloadLen);
    if (slabOffset === null) return false; // slab full, drop event

    // Copy payload bytes into slab.
    slabData.set(data.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + payloadLen), slabOffset);

    // Write slab-backed slot into ring buffer.
    const eventId = Atomics.add(header, LAST_EVENT_ID, 1);
    slots[offset + EVENT_TYPE_OFFSET] = data[EVENT_TYPE_OFFSET] ?? 0;
    slots[offset + FLAGS_OFFSET] = (data[FLAGS_OFFSET] ?? 0) | FLAG_IS_SLAB_PTR;

    // payload_len field stores 8 (pointer occupies 8 bytes: 4 offset + 4 size)
    slots[offset + PAYLOAD_LEN_OFFSET]     = 8 & 0xff;
    slots[offset + PAYLOAD_LEN_OFFSET + 1] = 0;

    const dvId = new DataView(slots.buffer, slots.byteOffset + offset + EVENT_ID_OFFSET, 4);
    dvId.setUint32(0, eventId >>> 0, true);

    // Pointer payload: slabOffset (u32 LE) + payloadLen (u32 LE)
    const dvPtr = new DataView(slots.buffer, slots.byteOffset + offset + PAYLOAD_OFFSET, 8);
    dvPtr.setUint32(0, slabOffset >>> 0, true);
    dvPtr.setUint32(4, payloadLen >>> 0, true);
  } else {
    // Inline path — identical to prototype.
    const eventId = Atomics.add(header, LAST_EVENT_ID, 1);
    slots[offset + EVENT_TYPE_OFFSET] = data[EVENT_TYPE_OFFSET] ?? 0;
    slots[offset + FLAGS_OFFSET] = data[FLAGS_OFFSET] ?? 0;
    slots[offset + PAYLOAD_LEN_OFFSET]     = data[PAYLOAD_LEN_OFFSET] ?? 0;
    slots[offset + PAYLOAD_LEN_OFFSET + 1] = data[PAYLOAD_LEN_OFFSET + 1] ?? 0;

    const dv = new DataView(slots.buffer, slots.byteOffset + offset + EVENT_ID_OFFSET, 4);
    dv.setUint32(0, eventId >>> 0, true);

    const copyLen = Math.min(payloadLen, PAYLOAD_MAX);
    if (copyLen > 0) {
      slots.set(data.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + copyLen), offset + PAYLOAD_OFFSET);
    }
  }

  Atomics.store(header, TAIL, nextTail);
  Atomics.notify(header, TAIL, 1);
  return true;
}

export function readSlotHeader(slots: Uint8Array, slotIndex: number): SlotHeader {
  const offset = slotIndex * SLOT_SIZE;
  const dv = new DataView(slots.buffer, slots.byteOffset + offset);
  return {
    eventType: dv.getUint8(EVENT_TYPE_OFFSET),
    flags: dv.getUint8(FLAGS_OFFSET),
    payloadLen: dv.getUint16(PAYLOAD_LEN_OFFSET, true),
    eventId: dv.getUint32(EVENT_ID_OFFSET, true),
  };
}

export function copySlotPayload(
  slots: Uint8Array,
  slotIndex: number,
  payloadLen: number,
  out: Uint8Array,
): void {
  const srcOffset = slotIndex * SLOT_SIZE + PAYLOAD_OFFSET;
  const copyLen = Math.min(payloadLen, PAYLOAD_MAX, out.byteLength);
  out.set(slots.subarray(srcOffset, srcOffset + copyLen));
}
