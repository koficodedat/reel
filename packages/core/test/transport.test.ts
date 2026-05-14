import { describe, it, expect } from 'vitest';
import { resolveTransport } from '../src/transport/detect.js';

describe('resolveTransport', () => {
  it('returns sab when SharedArrayBuffer is available', () => {
    // Node.js always has SAB available (no COOP/COEP required in Node)
    expect(resolveTransport()).toBe('sab');
  });
});

import {
  HEAD, TAIL, LAST_EVENT_ID,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
  EVENT_TYPE_OFFSET, FLAGS_OFFSET, PAYLOAD_LEN_OFFSET,
  EVENT_ID_OFFSET, PAYLOAD_OFFSET,
} from '../src/transport/sab-constants.js';
import { createSABViews, writeSlot, readSlotHeader } from '../src/transport/sab.js';

describe('SAB ring buffer', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  it('writeSlot returns true and advances TAIL', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    data[EVENT_TYPE_OFFSET] = 1;
    const ok = writeSlot(header, slots, data, CAPACITY);
    expect(ok).toBe(true);
    expect(Atomics.load(header, TAIL)).toBe(1);
    expect(Atomics.load(header, HEAD)).toBe(0);
  });

  it('writeSlot assigns monotonic event IDs via Atomics.add', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY);
    writeSlot(header, slots, data, CAPACITY);
    writeSlot(header, slots, data, CAPACITY);
    // Atomics.add returns old value: slots get eventId 0, 1, 2; LAST_EVENT_ID is now 3
    expect(Atomics.load(header, LAST_EVENT_ID)).toBe(3);
  });

  it('writeSlot encodes event_id in slot bytes 4–7 (u32 little-endian)', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY); // eventId = 0
    writeSlot(header, slots, data, CAPACITY); // eventId = 1

    // Second slot starts at byte offset SLOT_SIZE
    const dv = new DataView(slots.buffer, slots.byteOffset + SLOT_SIZE + EVENT_ID_OFFSET, 4);
    expect(dv.getUint32(0, true)).toBe(1);
  });

  it('writeSlot returns false when ring buffer is full (capacity - 1 items)', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    for (let i = 0; i < CAPACITY - 1; i++) {
      expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);
    }
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(false);
  });

  it('ring buffer wraps tail correctly after HEAD advances', () => {
    const { header, slots } = makeSAB();
    const data = new Uint8Array(SLOT_SIZE);
    for (let i = 0; i < 4; i++) writeSlot(header, slots, data, CAPACITY);
    Atomics.store(header, HEAD, 4); // simulate reader draining 4 slots
    for (let i = 0; i < 4; i++) {
      expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);
    }
    // After HEAD=4 and writing 4 more, tail=0. Now:
    // slot 0: nextTail=(0+1)%8=1 ≠ 4 → ok
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);  // tail=1
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);  // tail=2
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(true);  // tail=3
    // Now nextTail=4 === HEAD=4 → full
    expect(writeSlot(header, slots, data, CAPACITY)).toBe(false);
  });
});

describe('readSlotHeader', () => {
  it('decodes event_type, flags, payload_len, event_id', () => {
    const CAPACITY = 4;
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    const { header, slots } = createSABViews(sab, CAPACITY);

    const data = new Uint8Array(SLOT_SIZE);
    data[EVENT_TYPE_OFFSET] = 42;
    data[FLAGS_OFFSET] = 0x01;
    data[PAYLOAD_LEN_OFFSET] = 100;
    data[PAYLOAD_LEN_OFFSET + 1] = 0;

    writeSlot(header, slots, data, CAPACITY);

    const result = readSlotHeader(slots, 0);
    expect(result.eventType).toBe(42);
    expect(result.flags).toBe(0x01);
    expect(result.payloadLen).toBe(100);
    expect(result.eventId).toBe(0); // first Atomics.add returns 0
  });
});
