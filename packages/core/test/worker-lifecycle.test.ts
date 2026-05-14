import { describe, it, expect, vi } from 'vitest';
import {
  HEARTBEAT_TS, HEAD, TAIL, STOP,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
} from '../src/transport/sab-constants.js';
import { createSABViews, writeSlot } from '../src/transport/sab.js';
import { writeHeartbeat } from '../src/worker/heartbeat.js';

describe('writeHeartbeat', () => {
  function makeHeader(): Int32Array {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + 8 * SLOT_SIZE);
    return new Int32Array(sab, 0, HEADER_INT32_COUNT);
  }

  it('writes floor(performance.now()) to HEARTBEAT_TS slot', () => {
    const header = makeHeader();
    const before = Math.floor(performance.now());
    writeHeartbeat(header);
    const after = Math.floor(performance.now());
    const ts = Atomics.load(header, HEARTBEAT_TS);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });

  it('updates HEARTBEAT_TS on repeated calls', () => {
    const header = makeHeader();
    writeHeartbeat(header);
    const first = Atomics.load(header, HEARTBEAT_TS);
    writeHeartbeat(header);
    const second = Atomics.load(header, HEARTBEAT_TS);
    expect(second).toBeGreaterThanOrEqual(first);
  });
});
