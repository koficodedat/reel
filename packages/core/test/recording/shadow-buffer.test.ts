import { describe, it, expect, vi, afterEach } from 'vitest';
import { ShadowBuffer } from '../../src/recording/shadow-buffer.js';
import { globalDispatchers } from '../../src/dispatcher.js';
import type { PointerEvent_ } from '../../src/recording/events.js';

const pointerEvent: PointerEvent_ = {
  type: 'pointer', kind: 'pointerdown', targetNodeId: 1, x: 0, y: 0, retargeted: false, ts: 100,
};

afterEach(() => {
  globalDispatchers.clear();
});

describe('ShadowBuffer — registration', () => {
  it('self-registers with globalDispatchers on construction', () => {
    const buf = new ShadowBuffer();
    expect(globalDispatchers.has(buf)).toBe(true);
    buf.dispose();
  });

  it('dispose() sets active = false and removes from globalDispatchers', () => {
    const buf = new ShadowBuffer();
    buf.dispose();
    expect(buf.active).toBe(false);
    expect(globalDispatchers.has(buf)).toBe(false);
  });
});

describe('ShadowBuffer — record() and drain()', () => {
  it('drain() returns all buffered events and resets byteEstimate to zero', () => {
    const buf = new ShadowBuffer(65536);
    buf.record(pointerEvent);
    buf.record(pointerEvent);
    const events = buf.drain();
    expect(events).toHaveLength(2);
    expect(events[0]).toBe(pointerEvent);

    // After drain, record() and drain() again starts fresh
    buf.record(pointerEvent);
    const events2 = buf.drain();
    expect(events2).toHaveLength(1);
    buf.dispose();
  });

  it('drain() on an empty buffer returns an empty array', () => {
    const buf = new ShadowBuffer();
    expect(buf.drain()).toEqual([]);
    buf.dispose();
  });
});

describe('ShadowBuffer — eviction', () => {
  it('evicts oldest entries when byteEstimate exceeds maxBytes', () => {
    // Each event is small; set maxBytes so only 1 fits.
    const eventSize = JSON.stringify(pointerEvent).length;
    const buf = new ShadowBuffer(eventSize); // capacity for exactly 1 event
    buf.record(pointerEvent);
    buf.record(pointerEvent); // second record evicts first (byteEstimate > maxBytes after push)
    const events = buf.drain();
    // After eviction the buf holds only what fits; the first event was evicted
    expect(events.length).toBe(1);
    buf.dispose();
  });

  it('oversized single event (> maxBytes) drains entire buffer including itself, leaving buffer empty', () => {
    const buf = new ShadowBuffer(1); // maxBytes = 1, every event is oversized
    buf.record(pointerEvent);
    const events = buf.drain();
    expect(events).toHaveLength(0); // oversized event was evicted by its own insertion
    buf.dispose();
  });

  it('eviction reuses cached entry size (no double JSON.stringify)', () => {
    const spy = vi.spyOn(JSON, 'stringify');
    const eventSize = JSON.stringify(pointerEvent).length; // counted in spy, but pre-test
    spy.mockClear();

    const buf = new ShadowBuffer(eventSize);
    buf.record(pointerEvent); // one stringify call
    buf.record(pointerEvent); // one stringify call; eviction reuses cached size, no extra call

    // Exactly 2 calls: one per record(), not 4 (which would indicate re-stringify on eviction)
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
    buf.dispose();
  });

  it('evicts in FIFO order: oldest events removed first', () => {
    const eventA = { type: 'pointer' as const, kind: 'pointerdown' as const, targetNodeId: 1, x: 0, y: 0, retargeted: false, ts: 1 };
    const eventB = { type: 'pointer' as const, kind: 'pointerdown' as const, targetNodeId: 2, x: 0, y: 0, retargeted: false, ts: 2 };
    const eventC = { type: 'pointer' as const, kind: 'pointerdown' as const, targetNodeId: 3, x: 0, y: 0, retargeted: false, ts: 3 };

    // Set maxBytes to hold exactly 2 events
    const singleSize = JSON.stringify(eventA).length;
    const buf = new ShadowBuffer(singleSize * 2);

    buf.record(eventA); // [A]
    buf.record(eventB); // [A, B]
    buf.record(eventC); // [A, B, C] → byteEstimate = 3*singleSize > 2*singleSize → evict A → [B, C]

    const events = buf.drain();
    expect(events).toHaveLength(2);
    expect(events[0]).toBe(eventB); // A was evicted (oldest)
    expect(events[1]).toBe(eventC);
    buf.dispose();
  });
});
