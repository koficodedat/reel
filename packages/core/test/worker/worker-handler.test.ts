import { describe, it, expect, vi } from 'vitest';
import { createProcessSlot } from '../../src/worker/worker.js';
import { encode } from '../../src/transport/codec.js';
import { readLoop } from '../../src/worker/read-loop.js';
import { createSABViews, writeSlot } from '../../src/transport/sab.js';
import { createSlabViews } from '../../src/transport/slab.js';
import {
  HEAD, TAIL, STOP,
  HEADER_BYTE_SIZE, SLOT_SIZE,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
  PAYLOAD_OFFSET,
} from '../../src/transport/sab-constants.js';
import type { PointerEvent_, FullSnapshotEvent, RecordingEvent } from '../../src/recording/events.js';

const CAPACITY = 8;

function makeSAB() {
  const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
  return createSABViews(sab, CAPACITY);
}

function makeSlab() {
  const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
  return createSlabViews(sab2);
}

function mockStore() {
  return { append: vi.fn(), flush: vi.fn(), close: vi.fn() } as any;
}

const pointerEvent: PointerEvent_ = {
  type: 'pointer', kind: 'pointerdown', targetNodeId: 42, retargeted: false, ts: 100,
};

describe('createProcessSlot: direct invocation', () => {
  it('returns "ok" and calls onEvent with the decoded event', async () => {
    const onEvent = vi.fn();
    const processor = createProcessSlot(mockStore(), onEvent);
    const payload = encode(pointerEvent).subarray(PAYLOAD_OFFSET);
    const result = await processor(payload);
    expect(result).toBe('ok');
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'pointer', targetNodeId: 42 }),
    );
  });

  it('returns "skip" for corrupt payload bytes; no crash', async () => {
    const onEvent = vi.fn();
    const processor = createProcessSlot(mockStore(), onEvent);
    const corrupt = new Uint8Array(32);
    const result = await processor(corrupt);
    expect(result).toBe('skip');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('no-op onEvent stub produces no error', async () => {
    const processor = createProcessSlot(mockStore(), (_event: RecordingEvent): void => {});
    const payload = encode(pointerEvent).subarray(PAYLOAD_OFFSET);
    await expect(processor(payload)).resolves.toBe('ok');
  });
});

describe('createProcessSlot: store interaction', () => {
  it('calls store.append with the raw payload bytes when decode succeeds', async () => {
    const store = mockStore();
    const processor = createProcessSlot(store, vi.fn());
    const payload = encode(pointerEvent).subarray(PAYLOAD_OFFSET);
    await processor(payload);
    expect(store.append).toHaveBeenCalledTimes(1);
    expect(store.append).toHaveBeenCalledWith(payload);
  });

  it('does not call store.append when decode throws (corrupt payload)', async () => {
    const store = mockStore();
    const processor = createProcessSlot(store, vi.fn());
    const corrupt = new Uint8Array(32);
    await processor(corrupt);
    expect(store.append).not.toHaveBeenCalled();
  });
});

describe('readLoop integration: inline path', () => {
  it('delivers decoded event to onEvent after processing inline slot', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();

    writeSlot(header, slots, encode(pointerEvent), CAPACITY, slabHeader, slabData, 'drop-newest');
    Atomics.store(header, STOP, 1);

    const onEvent = vi.fn();
    await readLoop(header, slots, CAPACITY, createProcessSlot(mockStore(), onEvent), slabHeader, slabData);

    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'pointer', targetNodeId: 42 }),
    );
  });
});

describe('readLoop integration: slab path', () => {
  it('delivers decoded full-snapshot to onEvent after processing slab-backed slot', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();

    const snapshot: FullSnapshotEvent = {
      type: 'full-snapshot',
      scrollX: 0, scrollY: 0, viewportWidth: 1280, viewportHeight: 800,
      adoptedSheets: [],
      node: {
        nodeType: 1, nodeId: 1, tagName: 'html',
        childNodes: [{ nodeType: 3, nodeId: 2, textContent: 'a'.repeat(200) }],
      },
    };
    writeSlot(header, slots, encode(snapshot), CAPACITY, slabHeader, slabData, 'drop-newest');
    Atomics.store(header, STOP, 1);

    const onEvent = vi.fn();
    await readLoop(header, slots, CAPACITY, createProcessSlot(mockStore(), onEvent), slabHeader, slabData);

    expect(onEvent).toHaveBeenCalledTimes(1);
    const received = onEvent.mock.calls[0]?.[0] as FullSnapshotEvent | undefined;
    expect(received?.type).toBe('full-snapshot');
    expect(received?.node.childNodes?.[0]?.textContent).toBe('a'.repeat(200));
  });
});
