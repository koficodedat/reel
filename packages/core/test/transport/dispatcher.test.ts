import { describe, it, expect, vi } from 'vitest';
import { createDispatcher, removeDispatcher, globalDispatchers } from '../../src/dispatcher.js';
import { createSABViews, readSlotHeader } from '../../src/transport/sab.js';
import { createSlabViews } from '../../src/transport/slab.js';
import { decode } from '../../src/transport/codec.js';
import {
  TAIL,
  HEADER_BYTE_SIZE, SLOT_SIZE,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
  PAYLOAD_OFFSET, FLAG_IS_SLAB_PTR,
} from '../../src/transport/sab-constants.js';
import type { PointerEvent_, FullSnapshotEvent } from '../../src/recording/events.js';

const CAPACITY = 8;

function makeSAB() {
  const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
  return createSABViews(sab, CAPACITY);
}

function makeSlab() {
  const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
  return createSlabViews(sab2);
}

const pointer: PointerEvent_ = {
  type: 'pointer', kind: 'pointerdown', targetNodeId: 42, x: 0, y: 0, retargeted: false, ts: 100,
};

describe('createDispatcher: record() writes to SAB', () => {
  it('TAIL advances by 1 after record()', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const d = createDispatcher(header, slots, CAPACITY, slabHeader, slabData, 'drop-newest');
    expect(Atomics.load(header, TAIL)).toBe(0);
    d.record(pointer);
    expect(Atomics.load(header, TAIL)).toBe(1);
    removeDispatcher(d);
  });

  it('slot bytes decode to the original event', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const d = createDispatcher(header, slots, CAPACITY, slabHeader, slabData, 'drop-newest');
    d.record(pointer);

    const slotHeader = readSlotHeader(slots, 0);
    expect(slotHeader.flags & FLAG_IS_SLAB_PTR).toBe(0); // inline path
    const payloadLen = slotHeader.payloadLen;
    const payload = slots.subarray(PAYLOAD_OFFSET, PAYLOAD_OFFSET + payloadLen);
    expect(decode(payload)).toEqual(pointer);
    removeDispatcher(d);
  });

  it('two events decode correctly from consecutive slots', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const d = createDispatcher(header, slots, CAPACITY, slabHeader, slabData, 'drop-newest');
    const second: PointerEvent_ = { type: 'pointer', kind: 'pointerup', targetNodeId: 99, x: 0, y: 0, retargeted: true, ts: 200 };
    d.record(pointer);
    d.record(second);

    const events = [pointer, second];
    for (let i = 0; i < 2; i++) {
      const slotHeader = readSlotHeader(slots, i);
      const payloadLen = slotHeader.payloadLen;
      const base = i * SLOT_SIZE + PAYLOAD_OFFSET;
      const payload = slots.subarray(base, base + payloadLen);
      const decoded = decode(payload);
      const expected = events[i]!;
      if (decoded.type !== 'pointer') throw new Error('wrong type');
      if (expected.type !== 'pointer') throw new Error('expected not pointer');
      expect(decoded.targetNodeId).toBe(expected.targetNodeId);
    }
    removeDispatcher(d);
  });
});

describe('createDispatcher: active gate', () => {
  it('TAIL unchanged when active === false', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const d = createDispatcher(header, slots, CAPACITY, slabHeader, slabData, 'drop-newest');
    d.active = false;
    d.record(pointer);
    expect(Atomics.load(header, TAIL)).toBe(0);
    removeDispatcher(d);
  });
});

describe('createDispatcher: SAB ring overflow', () => {
  it('event dropped silently when ring is full; TAIL unchanged', () => {
    // capacity=4 holds 3 events (ring full when nextTail === HEAD)
    const CAP = 4;
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAP * SLOT_SIZE);
    const { header, slots } = createSABViews(sab, CAP);
    const { slabHeader, slabData } = makeSlab();
    const d = createDispatcher(header, slots, CAP, slabHeader, slabData, 'drop-newest');
    d.record(pointer); d.record(pointer); d.record(pointer); // fill ring (TAIL = 3)
    const tailBefore = Atomics.load(header, TAIL);
    d.record(pointer); // overflow — silent drop, TAIL unchanged
    expect(Atomics.load(header, TAIL)).toBe(tailBefore);
    removeDispatcher(d);
  });
});

describe('createDispatcher: oversized event uses slab', () => {
  it('full-snapshot stored in slab; slot has FLAG_IS_SLAB_PTR; slab payload decodes correctly', () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const d = createDispatcher(header, slots, CAPACITY, slabHeader, slabData, 'drop-newest');

    const snapshot: FullSnapshotEvent = {
      type: 'full-snapshot',
      scrollX: 0, scrollY: 0, viewportWidth: 1280, viewportHeight: 800,
      adoptedSheets: [],
      node: {
        nodeType: 1, nodeId: 1, tagName: 'html',
        childNodes: [{ nodeType: 3, nodeId: 2, textContent: 'a'.repeat(200) }],
      },
    };
    d.record(snapshot);

    // Verify slab flag is set in the slot
    const slotHeader = readSlotHeader(slots, 0);
    expect(slotHeader.flags & FLAG_IS_SLAB_PTR).toBe(FLAG_IS_SLAB_PTR);

    // Read slab pointer from slot payload
    const ptrView = new DataView(slots.buffer, slots.byteOffset + PAYLOAD_OFFSET, 8);
    const slabOffset = ptrView.getUint32(0, true);
    const slabPayloadLen = ptrView.getUint32(4, true);

    // Decode directly from slab bytes
    const slabPayload = slabData.slice(slabOffset, slabOffset + slabPayloadLen);
    expect(decode(slabPayload)).toEqual(snapshot);

    removeDispatcher(d);
  });
});

import { createMCDispatcher } from '../../src/dispatcher.js';
import { EVENT_TYPE } from '../../src/transport/codec.js';
import type { MCBuffer } from '../../src/transport/mc.js';

function makeMockBuffer(): { writeEvent: ReturnType<typeof vi.fn>; flushTick: ReturnType<typeof vi.fn>; returnBuffer: ReturnType<typeof vi.fn> } & MCBuffer {
  return { writeEvent: vi.fn(), flushTick: vi.fn(), returnBuffer: vi.fn() };
}

describe('createMCDispatcher: record() writes payload-only bytes to MCBuffer', () => {
  it('calls buffer.writeEvent with payload starting at eventTypeId (PAYLOAD_OFFSET stripped)', () => {
    const buf = makeMockBuffer();
    const d = createMCDispatcher(buf);

    d.record(pointer);

    expect(buf.writeEvent).toHaveBeenCalledOnce();
    const written = buf.writeEvent.mock.calls[0]![0] as Uint8Array;
    expect(written[0]).toBe(EVENT_TYPE.POINTER);
    removeDispatcher(d);
  });

  it('calls onRecord callback with the original event', () => {
    const buf = makeMockBuffer();
    const onRecord = vi.fn();
    const d = createMCDispatcher(buf, onRecord);

    d.record(pointer);

    expect(onRecord).toHaveBeenCalledOnce();
    expect(onRecord).toHaveBeenCalledWith(pointer);
    removeDispatcher(d);
  });

  it('does NOT write when active is false', () => {
    const buf = makeMockBuffer();
    const d = createMCDispatcher(buf);
    d.active = false;

    d.record(pointer);

    expect(buf.writeEvent).not.toHaveBeenCalled();
    removeDispatcher(d);
  });

  it('removeDispatcher deactivates the MC dispatcher', () => {
    const buf = makeMockBuffer();
    const d = createMCDispatcher(buf);

    removeDispatcher(d);
    expect(d.active).toBe(false);

    d.record(pointer);
    expect(buf.writeEvent).not.toHaveBeenCalled();
  });

  it('adds dispatcher to globalDispatchers; removeDispatcher removes it', async () => {
    const buf = makeMockBuffer();
    const { globalDispatchers } = await import('../../src/dispatcher.js');
    const sizeBefore = globalDispatchers.size;
    const d = createMCDispatcher(buf);
    expect(globalDispatchers.size).toBe(sizeBefore + 1);
    removeDispatcher(d);
    expect(globalDispatchers.size).toBe(sizeBefore);
  });
});
