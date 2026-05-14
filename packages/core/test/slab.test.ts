// test/slab.test.ts
import { describe, it, expect } from 'vitest';
import {
  createSlabViews, allocSlab, freeSlab,
} from '../src/transport/slab.js';
import {
  SLAB_WRITE_PTR, SLAB_READ_PTR,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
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
