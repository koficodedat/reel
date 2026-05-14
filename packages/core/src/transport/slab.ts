import {
  SLAB_WRITE_PTR, SLAB_READ_PTR,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from './sab-constants.js';

export interface SlabViews {
  slabHeader: Int32Array;
  slabData: Uint8Array;
}

export function createSlabViews(sab: SharedArrayBuffer): SlabViews {
  return {
    slabHeader: new Int32Array(sab, 0, SLAB_HEADER_BYTE_SIZE / 4),
    slabData:   new Uint8Array(sab, SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY),
  };
}

// Main thread — returns byte offset into slabData, or null if full or wrap-around.
export function allocSlab(slabHeader: Int32Array, size: number): number | null {
  while (true) {
    const writePtr = Atomics.load(slabHeader, SLAB_WRITE_PTR);
    const readPtr  = Atomics.load(slabHeader, SLAB_READ_PTR);
    if (writePtr - readPtr + size > SLAB_CAPACITY) return null;
    const offset = writePtr % SLAB_CAPACITY;
    // Guard: reject allocs that would cross the circular buffer boundary.
    if (offset + size > SLAB_CAPACITY) return null;
    if (Atomics.compareExchange(slabHeader, SLAB_WRITE_PTR, writePtr, writePtr + size) === writePtr) {
      return offset;
    }
  }
}

// Worker — advance read pointer after consuming a slab-backed slot.
export function freeSlab(slabHeader: Int32Array, size: number): void {
  Atomics.add(slabHeader, SLAB_READ_PTR, size);
}
