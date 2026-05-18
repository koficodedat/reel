import { describe, it, expect, vi } from 'vitest';
import { createMCBuffer } from '../../src/transport/mc.js';

describe('createMCBuffer — writeEvent length-prefix framing', () => {
  it('prepends 4-byte little-endian payload length before payload bytes', () => {
    const onFlush = vi.fn();
    const buf = createMCBuffer({ batchSizeBytes: 1024, onFlush, onOverflow: vi.fn() });

    const payload = new Uint8Array([0xDE, 0xAD, 0xBE]);
    buf.writeEvent(payload);
    buf.flushTick();

    expect(onFlush).toHaveBeenCalledOnce();
    const [flushBuf, byteLength] = onFlush.mock.calls[0]! as [ArrayBuffer, number, number];
    expect(byteLength).toBe(7); // 4-byte length + 3-byte payload

    const dv = new DataView(flushBuf, 0, byteLength);
    expect(dv.getUint32(0, true)).toBe(3);
    expect(Array.from(new Uint8Array(flushBuf, 4, 3))).toEqual([0xDE, 0xAD, 0xBE]);
  });

  it('packs two events contiguously: [len1][p1][len2][p2]', () => {
    const onFlush = vi.fn();
    const buf = createMCBuffer({ batchSizeBytes: 1024, onFlush, onOverflow: vi.fn() });

    const p1 = new Uint8Array([0x01, 0x02]);
    const p2 = new Uint8Array([0x03, 0x04, 0x05]);
    buf.writeEvent(p1);
    buf.writeEvent(p2);
    buf.flushTick();

    const [flushBuf, byteLength] = onFlush.mock.calls[0]! as [ArrayBuffer, number, number];
    expect(byteLength).toBe(4 + 2 + 4 + 3); // 13

    const dv = new DataView(flushBuf, 0, byteLength);
    expect(dv.getUint32(0, true)).toBe(2);
    expect(Array.from(new Uint8Array(flushBuf, 4, 2))).toEqual([0x01, 0x02]);
    expect(dv.getUint32(6, true)).toBe(3);
    expect(Array.from(new Uint8Array(flushBuf, 10, 3))).toEqual([0x03, 0x04, 0x05]);
  });

  it('drops event and calls onOverflow when total (4 + payload) exceeds batchSizeBytes', () => {
    const onOverflow = vi.fn();
    const buf = createMCBuffer({ batchSizeBytes: 10, onFlush: vi.fn(), onOverflow });

    buf.writeEvent(new Uint8Array(8)); // 4+8 = 12 > 10
    expect(onOverflow).toHaveBeenCalledWith('mc-event-exceeds-buffer');
  });

  it('overflows on second event when remaining space is insufficient', () => {
    const onOverflow = vi.fn();
    // batchSizeBytes=20; first event: 4+7=11 bytes fits; second event: 4+6=10 bytes → 11+10=21 > 20
    const buf = createMCBuffer({ batchSizeBytes: 20, onFlush: vi.fn(), onOverflow });

    buf.writeEvent(new Uint8Array(7)); // 11 bytes used
    expect(onOverflow).not.toHaveBeenCalled();

    buf.writeEvent(new Uint8Array(6)); // 11+10=21 > 20 → overflow
    expect(onOverflow).toHaveBeenCalledWith('mc-event-exceeds-buffer');
  });

  it('auto-flushes when writeOffset crosses 75% threshold after write', () => {
    const onFlush = vi.fn();
    // batchSizeBytes=16; 75% = 12. One event of 4+4=8 bytes => 50% => no flush.
    // Second event of 4+4=8 bytes => 16 bytes = 100% => triggers flush.
    const buf = createMCBuffer({ batchSizeBytes: 16, onFlush, onOverflow: vi.fn() });

    buf.writeEvent(new Uint8Array(4)); // 8 bytes total → no auto-flush
    expect(onFlush).not.toHaveBeenCalled();

    buf.writeEvent(new Uint8Array(4)); // 16 bytes total → auto-flush
    expect(onFlush).toHaveBeenCalledOnce();
  });

  it('dataView refreshes after buffer switch — second batch encodes correctly', () => {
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
    const dv = new DataView(buf2, 0, len2);
    expect(dv.getUint32(0, true)).toBe(2);
    expect(Array.from(new Uint8Array(buf2, 4, 2))).toEqual([0xAA, 0xBB]);
  });
});
