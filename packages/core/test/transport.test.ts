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
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from '../src/transport/sab-constants.js';
import { createSABViews, writeSlot, readSlotHeader } from '../src/transport/sab.js';
import { createSlabViews } from '../src/transport/slab.js';

describe('SAB ring buffer', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  function makeSlab() {
    const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
    return createSlabViews(sab2);
  }

  it('writeSlot returns true and advances TAIL', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    data[EVENT_TYPE_OFFSET] = 1;
    const ok = writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    expect(ok).toBe(true);
    expect(Atomics.load(header, TAIL)).toBe(1);
    expect(Atomics.load(header, HEAD)).toBe(0);
  });

  it('writeSlot assigns monotonic event IDs via Atomics.add', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    // Atomics.add returns old value: slots get eventId 0, 1, 2; LAST_EVENT_ID is now 3
    expect(Atomics.load(header, LAST_EVENT_ID)).toBe(3);
  });

  it('writeSlot encodes event_id in slot bytes 4–7 (u32 little-endian)', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest'); // eventId = 0
    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest'); // eventId = 1

    // Second slot starts at byte offset SLOT_SIZE
    const dv = new DataView(slots.buffer, slots.byteOffset + SLOT_SIZE + EVENT_ID_OFFSET, 4);
    expect(dv.getUint32(0, true)).toBe(1);
  });

  it('writeSlot returns false when ring buffer is full (capacity - 1 items)', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    for (let i = 0; i < CAPACITY - 1; i++) {
      expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);
    }
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(false);
  });

  it('ring buffer wraps tail correctly after HEAD advances', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const data = new Uint8Array(SLOT_SIZE);
    for (let i = 0; i < 4; i++) writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    Atomics.store(header, HEAD, 4); // simulate reader draining 4 slots
    for (let i = 0; i < 4; i++) {
      expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);
    }
    // After HEAD=4 and writing 4 more, tail=0. Now:
    // slot 0: nextTail=(0+1)%8=1 ≠ 4 → ok
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);  // tail=1
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);  // tail=2
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(true);  // tail=3
    // Now nextTail=4 === HEAD=4 → full
    expect(writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest')).toBe(false);
  });
});

describe('readSlotHeader', () => {
  it('decodes event_type, flags, payload_len, event_id', () => {
    const CAPACITY = 4;
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    const { header, slots } = createSABViews(sab, CAPACITY);
    const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
    const { slabHeader, slabData } = createSlabViews(sab2);

    const data = new Uint8Array(SLOT_SIZE);
    data[EVENT_TYPE_OFFSET] = 42;
    data[FLAGS_OFFSET] = 0x01;
    new DataView(data.buffer, PAYLOAD_LEN_OFFSET, 4).setUint32(0, 100, true);

    writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');

    const result = readSlotHeader(slots, 0);
    expect(result.eventType).toBe(42);
    expect(result.flags).toBe(0x01);
    expect(result.payloadLen).toBe(100);
    expect(result.eventId).toBe(0); // first Atomics.add returns 0
  });
});

import { createMCBuffer } from '../src/transport/mc.js';

describe('MC double-buffer', () => {
  it('writeEvent accumulates bytes without flush below threshold', () => {
    const flushed: Array<{ byteLength: number; sendIdx: number }> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 1000,
      onFlush: (buf, byteLength, sendIdx) => flushed.push({ byteLength, sendIdx }),
      onOverflow: () => {},
    });
    mc.writeEvent(new Uint8Array([1, 2, 3, 4]));
    mc.writeEvent(new Uint8Array([5, 6, 7, 8]));
    expect(flushed.length).toBe(0);
  });

  it('flushTick sends buffer and switches active index', () => {
    const flushed: Array<{ byteLength: number; sendIdx: number }> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 1000,
      onFlush: (buf, byteLength, sendIdx) => flushed.push({ byteLength, sendIdx }),
      onOverflow: () => {},
    });
    mc.writeEvent(new Uint8Array([10, 20]));
    mc.flushTick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]!.byteLength).toBe(6); // 4-byte length prefix + 2-byte payload
    expect(flushed[0]!.sendIdx).toBe(0);
  });

  it('flushTick is no-op when nothing written', () => {
    const flushed: Array<unknown> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 1000,
      onFlush: () => flushed.push(true),
      onOverflow: () => {},
    });
    mc.flushTick();
    expect(flushed.length).toBe(0);
  });

  it('threshold flush triggers when write would exceed 75% of batch size', () => {
    const flushed: Array<unknown> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 100,
      onFlush: () => flushed.push(true),
      onOverflow: () => {},
    });
    // 4+80=84 bytes > 75% of 100 → triggers post-write threshold flush
    mc.writeEvent(new Uint8Array(80));
    expect(flushed.length).toBe(1);
  });

  it('bytesToSend is captured before buffer pointer reset', () => {
    // Guards against the V3 bug: bytesToSend must reflect data before activeIdx switches
    const captured: number[] = [];
    const mc = createMCBuffer({
      batchSizeBytes: 1000,
      onFlush: (buf, byteLength) => captured.push(byteLength),
      onOverflow: () => {},
    });
    mc.writeEvent(new Uint8Array(42));
    mc.flushTick();
    expect(captured[0]).toBe(46); // 4-byte length prefix + 42-byte payload
  });

  it('returnBuffer re-marks buffer as available for next flush', () => {
    let overflowCalled = false;
    const mc = createMCBuffer({
      batchSizeBytes: 64,
      onFlush: (buf, byteLength, sendIdx) => {
        mc.returnBuffer(sendIdx, buf);
      },
      onOverflow: () => { overflowCalled = true; },
    });
    // 4+45=49 bytes > 75% of 64 (48) → triggers threshold flush; buf 0 in-flight then returned
    mc.writeEvent(new Uint8Array(45));
    // buf 0 returned; 4+45=49 bytes > 75% of 64 (48) → triggers threshold flush using buf 1
    mc.writeEvent(new Uint8Array(45));
    expect(overflowCalled).toBe(false);
  });

  it('calls onOverflow when both buffers are in-flight', () => {
    let overflowCalled = false;
    const mc = createMCBuffer({
      batchSizeBytes: 64,
      onFlush: () => { /* do not return buffer — simulate in-flight */ },
      onOverflow: () => { overflowCalled = true; },
    });
    // 4+45=49 > 75% of 64 (48) → threshold flush; buf 0 stays in-flight
    mc.writeEvent(new Uint8Array(45));
    // 4+45=49 > 75% of 64 (48) → threshold flush; buf 1 stays in-flight
    mc.writeEvent(new Uint8Array(45));
    mc.flushTick(); // both buffers in-flight — overflow
    expect(overflowCalled).toBe(true);
  });
});
