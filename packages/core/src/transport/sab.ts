import {
  HEAD, TAIL, LAST_EVENT_ID,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
  EVENT_TYPE_OFFSET, FLAGS_OFFSET, PAYLOAD_LEN_OFFSET,
  EVENT_ID_OFFSET, PAYLOAD_OFFSET, PAYLOAD_MAX,
} from './sab-constants.js';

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

// Returns false if the ring buffer is full (caller should apply overflow policy).
export function writeSlot(
  header: Int32Array,
  slots: Uint8Array,
  data: Uint8Array,
  capacity: number,
): boolean {
  const tail = Atomics.load(header, TAIL);
  const nextTail = (tail + 1) % capacity;
  if (nextTail === Atomics.load(header, HEAD)) return false;

  // Monotonic event ID assigned at write time; Atomics.add returns old value.
  const eventId = Atomics.add(header, LAST_EVENT_ID, 1);

  const offset = tail * SLOT_SIZE;
  slots[offset + EVENT_TYPE_OFFSET] = data[EVENT_TYPE_OFFSET] ?? 0;
  slots[offset + FLAGS_OFFSET] = data[FLAGS_OFFSET] ?? 0;
  slots[offset + PAYLOAD_LEN_OFFSET] = data[PAYLOAD_LEN_OFFSET] ?? 0;
  slots[offset + PAYLOAD_LEN_OFFSET + 1] = data[PAYLOAD_LEN_OFFSET + 1] ?? 0;

  // event_id: u32 little-endian at bytes 4–7 of slot
  const dv = new DataView(slots.buffer, slots.byteOffset + offset + EVENT_ID_OFFSET, 4);
  dv.setUint32(0, eventId >>> 0, true);

  // Copy payload bytes
  const payloadLen = (data[PAYLOAD_LEN_OFFSET] ?? 0) | ((data[PAYLOAD_LEN_OFFSET + 1] ?? 0) << 8);
  const copyLen = Math.min(payloadLen, PAYLOAD_MAX);
  if (copyLen > 0) {
    slots.set(data.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + copyLen), offset + PAYLOAD_OFFSET);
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

// Copies the payload bytes of a slot into `out`. `out` must be at least payloadLen bytes.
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
