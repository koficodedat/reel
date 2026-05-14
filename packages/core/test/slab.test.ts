// test/slab.test.ts
import { describe, it, expect } from 'vitest';
import {
  createSlabViews, allocSlab, freeSlab,
} from '../src/transport/slab.js';
import {
  SLAB_WRITE_PTR, SLAB_READ_PTR,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from '../src/transport/sab-constants.js';
import { createSABViews, writeSlot, readSlotHeader } from '../src/transport/sab.js';
import {
  HEADER_BYTE_SIZE, SLOT_SIZE,
  FLAG_IS_SLAB_PTR, FLAGS_OFFSET, PAYLOAD_OFFSET,
} from '../src/transport/sab-constants.js';

function makeSlab() {
  const sab = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
  return createSlabViews(sab);
}

describe('createSlabViews', () => {
  it('returns Int32Array header and Uint8Array data with correct sizes', () => {
    const { slabHeader, slabData } = makeSlab();
    expect(slabHeader).toBeInstanceOf(Int32Array);
    expect(slabData).toBeInstanceOf(Uint8Array);
    expect(slabData.byteLength).toBe(SLAB_CAPACITY);
  });
});

describe('allocSlab', () => {
  it('returns 0 on first alloc', () => {
    const { slabHeader } = makeSlab();
    expect(allocSlab(slabHeader, 16)).toBe(0);
  });

  it('returns sequential offsets for sequential allocs', () => {
    const { slabHeader } = makeSlab();
    const a = allocSlab(slabHeader, 100);
    const b = allocSlab(slabHeader, 200);
    expect(a).toBe(0);
    expect(b).toBe(100);
  });

  it('returns null when slab is full', () => {
    const { slabHeader } = makeSlab();
    allocSlab(slabHeader, SLAB_CAPACITY);
    expect(allocSlab(slabHeader, 1)).toBeNull();
  });

  it('returns null on wrap-around guard (offset + size > SLAB_CAPACITY)', () => {
    // alloc near end: write ptr at SLAB_CAPACITY - 4
    const { slabHeader } = makeSlab();
    allocSlab(slabHeader, SLAB_CAPACITY - 4);
    // next alloc: offset = (SLAB_CAPACITY - 4) % SLAB_CAPACITY = SLAB_CAPACITY - 4
    // size = 8: SLAB_CAPACITY - 4 + 8 > SLAB_CAPACITY → wrap-around guard fires
    expect(allocSlab(slabHeader, 8)).toBeNull();
  });
});

describe('freeSlab', () => {
  it('advances SLAB_READ_PTR by the freed size', () => {
    const { slabHeader } = makeSlab();
    allocSlab(slabHeader, 64);
    freeSlab(slabHeader, 64);
    expect(Atomics.load(slabHeader, SLAB_READ_PTR)).toBe(64);
  });

  it('space is reusable after freeSlab: write - read < SLAB_CAPACITY', () => {
    const { slabHeader } = makeSlab();
    allocSlab(slabHeader, SLAB_CAPACITY - 100);
    freeSlab(slabHeader, SLAB_CAPACITY - 100);
    // write ptr = SLAB_CAPACITY - 100, read ptr = SLAB_CAPACITY - 100
    // write - read = 0, so SLAB_CAPACITY more bytes available
    const offset = allocSlab(slabHeader, 100);
    expect(offset).not.toBeNull();
  });
});

describe('writeSlot slab overflow round-trip', () => {
  const CAPACITY = 8;

  function makeRing() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  it('oversized payload sets FLAG_IS_SLAB_PTR and stores pointer in slot', () => {
    const { header, slots } = makeRing();
    const { slabHeader, slabData } = makeSlab();

    // encodeEvent-like: payload_len set to 249 (> PAYLOAD_MAX=248)
    // data buffer must be PAYLOAD_OFFSET + 249 bytes to hold the full oversized payload
    const data = new Uint8Array(PAYLOAD_OFFSET + 249);
    data[0] = 7; // event type
    data[2] = 249 & 0xff; // payload_len LE low byte
    data[3] = 0;          // payload_len LE high byte
    // fill payload area with known bytes
    for (let i = 0; i < 249; i++) data[PAYLOAD_OFFSET + i] = i & 0xff;

    const ok = writeSlot(header, slots, data, CAPACITY, slabHeader, slabData, 'drop-newest');
    expect(ok).toBe(true);

    // Slot must have FLAG_IS_SLAB_PTR set
    expect((slots[FLAGS_OFFSET] ?? 0) & FLAG_IS_SLAB_PTR).toBe(FLAG_IS_SLAB_PTR);

    // Slab must contain the payload bytes
    expect(slabData[0]).toBe(0); // first payload byte
    expect(slabData[248]).toBe(248 & 0xff); // last byte

    // Verify pointer payload in slot: slabOffset (u32 LE) at PAYLOAD_OFFSET, payloadLen (u32 LE) at PAYLOAD_OFFSET+4
    const dvSlot = new DataView(slots.buffer, slots.byteOffset + PAYLOAD_OFFSET, 8);
    expect(dvSlot.getUint32(0, true)).toBe(0);   // slabOffset = 0 (first alloc)
    expect(dvSlot.getUint32(4, true)).toBe(249); // payloadLen stored in pointer

    // Verify payload_len field in the slot header = 8
    expect(readSlotHeader(slots, 0).payloadLen).toBe(8);
  });
});
