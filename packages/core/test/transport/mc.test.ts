import { describe, it, expect, vi } from 'vitest';
import { createMCBuffer } from '../../src/transport/mc.js';

describe('createMCBuffer — writeEvent raw framing', () => {
  it('writes raw payload bytes with no length prefix', () => {
    const onFlush = vi.fn();
    const buf = createMCBuffer({ batchSizeBytes: 1024, onFlush, onOverflow: vi.fn() });

    const payload = new Uint8Array([0xDE, 0xAD, 0xBE]);
    buf.writeEvent(payload);
    buf.flushTick();

    expect(onFlush).toHaveBeenCalledOnce();
    const [flushBuf, byteLength] = onFlush.mock.calls[0]! as [ArrayBuffer, number, number];
    expect(byteLength).toBe(3); // raw payload bytes only

    expect(Array.from(new Uint8Array(flushBuf, 0, 3))).toEqual([0xDE, 0xAD, 0xBE]);
  });

  it('packs two events contiguously: [p1][p2]', () => {
    const onFlush = vi.fn();
    const buf = createMCBuffer({ batchSizeBytes: 1024, onFlush, onOverflow: vi.fn() });

    const p1 = new Uint8Array([0x01, 0x02]);
    const p2 = new Uint8Array([0x03, 0x04, 0x05]);
    buf.writeEvent(p1);
    buf.writeEvent(p2);
    buf.flushTick();

    const [flushBuf, byteLength] = onFlush.mock.calls[0]! as [ArrayBuffer, number, number];
    expect(byteLength).toBe(2 + 3); // 5

    expect(Array.from(new Uint8Array(flushBuf, 0, 2))).toEqual([0x01, 0x02]);
    expect(Array.from(new Uint8Array(flushBuf, 2, 3))).toEqual([0x03, 0x04, 0x05]);
  });

  it('drops event and calls onOverflow when payload exceeds batchSizeBytes', () => {
    const onOverflow = vi.fn();
    const buf = createMCBuffer({ batchSizeBytes: 10, onFlush: vi.fn(), onOverflow });

    buf.writeEvent(new Uint8Array(11)); // 11 > 10
    expect(onOverflow).toHaveBeenCalledWith('mc-event-exceeds-buffer');
  });

  it('overflows on second event when remaining space is insufficient', () => {
    const onOverflow = vi.fn();
    // batchSizeBytes=13; first event: 7 bytes fits; second event: 6 bytes → 7+6=13 fits exactly,
    // use batchSizeBytes=12 so 7+6=13 > 12
    const buf = createMCBuffer({ batchSizeBytes: 12, onFlush: vi.fn(), onOverflow });

    buf.writeEvent(new Uint8Array(7)); // 7 bytes used
    expect(onOverflow).not.toHaveBeenCalled();

    buf.writeEvent(new Uint8Array(6)); // 7+6=13 > 12 → overflow
    expect(onOverflow).toHaveBeenCalledWith('mc-event-exceeds-buffer');
  });

  it('auto-flushes when writeOffset crosses 75% threshold after write', () => {
    const onFlush = vi.fn();
    // batchSizeBytes=16; 75% = 12. One event of 6 bytes => 37.5% => no flush.
    // Second event of 7 bytes => 13 bytes > 12 => triggers flush.
    const buf = createMCBuffer({ batchSizeBytes: 16, onFlush, onOverflow: vi.fn() });

    buf.writeEvent(new Uint8Array(6)); // 6 bytes total → no auto-flush
    expect(onFlush).not.toHaveBeenCalled();

    buf.writeEvent(new Uint8Array(7)); // 13 bytes total → auto-flush
    expect(onFlush).toHaveBeenCalledOnce();
  });

  it('second batch writes correctly after buffer switch', () => {
    const onFlush = vi.fn();
    const buf = createMCBuffer({ batchSizeBytes: 64, onFlush, onOverflow: vi.fn() });

    buf.writeEvent(new Uint8Array([0x01]));
    buf.flushTick();

    const [flushedBuf, , sendIdx] = onFlush.mock.calls[0]! as [ArrayBuffer, number, number];
    buf.returnBuffer(sendIdx, flushedBuf);

    const payload = new Uint8Array([0xAA, 0xBB]);
    buf.writeEvent(payload);
    buf.flushTick();

    expect(onFlush).toHaveBeenCalledTimes(2);
    const [buf2, len2] = onFlush.mock.calls[1]! as [ArrayBuffer, number, number];
    expect(len2).toBe(2);
    expect(Array.from(new Uint8Array(buf2, 0, 2))).toEqual([0xAA, 0xBB]);
  });
});
