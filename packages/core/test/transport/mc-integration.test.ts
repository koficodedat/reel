import { describe, it, expect, vi } from 'vitest';
import { createMCDispatcher, removeDispatcher } from '../../src/dispatcher.js';
import { createMCBuffer } from '../../src/transport/mc.js';
import { decodeChunk } from '../../src/transport/codec.js';
import type { PointerEvent_, KeyboardEvent_, ScrollEvent_ } from '../../src/recording/events.js';
import type { OverflowReason } from '../../src/transport/mc.js';

describe('MC full-chain integration: record → MCBuffer → decodeChunk', () => {
  const pointerEvent: PointerEvent_ = {
    type: 'pointer',
    kind: 'pointerdown',
    targetNodeId: 1,
    x: 10,
    y: 20,
    retargeted: false,
    ts: 100,
  };

  it('single event survives record → flush → decode', () => {
    const batches: Array<{ buf: ArrayBuffer; byteLength: number }> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 4096,
      onFlush: (buf, byteLength, sendIdx) => {
        batches.push({ buf: buf.slice(0, byteLength), byteLength });
        // Note: in production buf is transferred; here we copy to keep it readable
      },
      onOverflow: vi.fn(),
    });

    const d = createMCDispatcher(mc);
    d.record(pointerEvent);
    mc.flushTick();
    removeDispatcher(d);

    expect(batches).toHaveLength(1);
    const decoded = decodeChunk(new Uint8Array(batches[0]!.buf, 0, batches[0]!.byteLength));
    expect(decoded).toHaveLength(1);
    expect(decoded[0]).toEqual(pointerEvent);
  });

  it('multiple events in single flush round-trip correctly', () => {
    const batches: Array<{ buf: ArrayBuffer; byteLength: number }> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 4096,
      onFlush: (buf, byteLength, sendIdx) => {
        batches.push({ buf: buf.slice(0, byteLength), byteLength });
      },
      onOverflow: vi.fn(),
    });

    const d = createMCDispatcher(mc);

    const keyboardEvent: KeyboardEvent_ = {
      type: 'keyboard',
      kind: 'keydown',
      key: 'Enter',
      ts: 200,
    };

    const scrollEvent: ScrollEvent_ = {
      type: 'scroll',
      targetNodeId: 5,
      x: 100,
      y: 50,
      ts: 300,
    };

    d.record(pointerEvent);
    d.record(keyboardEvent);
    d.record(scrollEvent);
    mc.flushTick();
    removeDispatcher(d);

    expect(batches).toHaveLength(1);
    const decoded = decodeChunk(new Uint8Array(batches[0]!.buf, 0, batches[0]!.byteLength));
    expect(decoded).toHaveLength(3);
    expect(decoded[0]).toEqual(pointerEvent);
    expect(decoded[1]).toEqual(keyboardEvent);
    expect(decoded[2]).toEqual(scrollEvent);
  });

  it('events split across two flush cycles (returnBuffer) recover correctly', () => {
    const batches: Array<{ buf: ArrayBuffer; byteLength: number; sendIdx: number }> = [];
    const onFlushMock = vi.fn();

    const mc = createMCBuffer({
      batchSizeBytes: 4096,
      onFlush: (buf, byteLength, sendIdx) => {
        batches.push({ buf: buf.slice(0, byteLength), byteLength, sendIdx });
        onFlushMock(buf, byteLength, sendIdx);
      },
      onOverflow: vi.fn(),
    });

    const d = createMCDispatcher(mc);

    // Record and flush first batch
    d.record(pointerEvent);
    mc.flushTick();

    expect(batches).toHaveLength(1);
    const firstBatch = batches[0]!;

    // Simulate buffer return for the first batch (production workflow)
    const sendIdx = firstBatch.sendIdx;
    mc.returnBuffer(sendIdx, firstBatch.buf);

    // Record and flush second batch
    const keyboardEvent: KeyboardEvent_ = {
      type: 'keyboard',
      kind: 'keyup',
      key: 'Escape',
      ts: 400,
    };

    d.record(keyboardEvent);
    mc.flushTick();
    removeDispatcher(d);

    expect(batches).toHaveLength(2);

    // Verify first batch decodes correctly
    const decodedBatch1 = decodeChunk(
      new Uint8Array(batches[0]!.buf, 0, batches[0]!.byteLength)
    );
    expect(decodedBatch1).toHaveLength(1);
    expect(decodedBatch1[0]).toEqual(pointerEvent);

    // Verify second batch decodes correctly
    const decodedBatch2 = decodeChunk(
      new Uint8Array(batches[1]!.buf, 0, batches[1]!.byteLength)
    );
    expect(decodedBatch2).toHaveLength(1);
    expect(decodedBatch2[0]).toEqual(keyboardEvent);
  });

  it('mc-event-exceeds-buffer: calls onOverflow and does not flush when event is larger than batchSizeBytes', () => {
    const onFlush = vi.fn();
    const onOverflow = vi.fn();

    const mc = createMCBuffer({
      batchSizeBytes: 10,
      onFlush,
      onOverflow,
    });

    // Write a 20-byte payload — larger than the 10-byte buffer
    const data = new Uint8Array(20).fill(0xab);
    mc.writeEvent(data);

    expect(onOverflow).toHaveBeenCalledOnce();
    expect(onOverflow).toHaveBeenCalledWith('mc-event-exceeds-buffer' satisfies OverflowReason);
    expect(onFlush).not.toHaveBeenCalled();
  });

  it('mc-buffers-in-flight: calls onOverflow when both buffers are already in-flight', () => {
    const onFlush = vi.fn();
    const onOverflow = vi.fn();

    const mc = createMCBuffer({
      batchSizeBytes: 64,
      onFlush,
      onOverflow,
    });

    // Write some bytes and flush — buffer 0 goes in-flight (bufferAvailable[0] = false).
    const firstData = new Uint8Array(8).fill(0x01);
    mc.writeEvent(firstData);
    mc.flushTick();

    expect(onFlush).toHaveBeenCalledOnce();
    // Do NOT call returnBuffer — buffer 0 stays in-flight.

    // Write more bytes into the now-active buffer 1 and flush again.
    const secondData = new Uint8Array(8).fill(0x02);
    mc.writeEvent(secondData);
    mc.flushTick();

    // Buffer 1 was available, so this flush succeeds (buffer 1 now in-flight too).
    expect(onFlush).toHaveBeenCalledTimes(2);

    // Now both buffers are in-flight. A third flushTick should trigger the overflow.
    const thirdData = new Uint8Array(8).fill(0x03);
    mc.writeEvent(thirdData);
    mc.flushTick();

    expect(onOverflow).toHaveBeenCalledOnce();
    expect(onOverflow).toHaveBeenCalledWith('mc-buffers-in-flight' satisfies OverflowReason);
  });

  it('large batch with many events does not lose or corrupt any', () => {
    const batches: Array<{ buf: ArrayBuffer; byteLength: number }> = [];
    const mc = createMCBuffer({
      batchSizeBytes: 16384,
      onFlush: (buf, byteLength, sendIdx) => {
        batches.push({ buf: buf.slice(0, byteLength), byteLength });
      },
      onOverflow: vi.fn(),
    });

    const d = createMCDispatcher(mc);

    const events: PointerEvent_[] = [];
    for (let i = 0; i < 10; i++) {
      const ev: PointerEvent_ = {
        type: 'pointer',
        kind: i % 3 === 0 ? 'pointerdown' : i % 3 === 1 ? 'pointermove' : 'pointerup',
        targetNodeId: i,
        x: i * 10,
        y: i * 20,
        retargeted: i % 2 === 0,
        ts: 1000 + i * 100,
      };
      events.push(ev);
      d.record(ev);
    }

    mc.flushTick();
    removeDispatcher(d);

    expect(batches).toHaveLength(1);
    const decoded = decodeChunk(new Uint8Array(batches[0]!.buf, 0, batches[0]!.byteLength));
    expect(decoded).toHaveLength(10);

    for (let i = 0; i < 10; i++) {
      expect(decoded[i]).toEqual(events[i]);
    }
  });
});
