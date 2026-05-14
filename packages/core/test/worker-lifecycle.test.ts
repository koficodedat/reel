import { describe, it, expect, vi } from 'vitest';
import {
  HEARTBEAT_TS, HEAD, TAIL, STOP,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
} from '../src/transport/sab-constants.js';
import { createSABViews, writeSlot } from '../src/transport/sab.js';
import { writeHeartbeat } from '../src/worker/heartbeat.js';
import { readLoop } from '../src/worker/read-loop.js';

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

describe('readLoop', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  it('processes all pre-written slots then exits on STOP', async () => {
    const { header, slots } = makeSAB();
    const processed: number[] = [];

    const data = new Uint8Array(SLOT_SIZE);
    data[0] = 7;
    writeSlot(header, slots, data, CAPACITY);
    writeSlot(header, slots, data, CAPACITY);

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    await readLoop(header, slots, CAPACITY, async (buf) => {
      processed.push(buf[0] ?? 0);
    });

    expect(processed.length).toBe(2);
    expect(processed[0]).toBe(7);
  });

  it('process-then-advance: HEAD is still old value inside processSlot', async () => {
    const { header, slots } = makeSAB();
    const headDuringProcess: number[] = [];

    const data = new Uint8Array(SLOT_SIZE);
    writeSlot(header, slots, data, CAPACITY);

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    await readLoop(header, slots, CAPACITY, async () => {
      headDuringProcess.push(Atomics.load(header, HEAD));
    });

    expect(headDuringProcess[0]).toBe(0); // HEAD not yet advanced during processSlot
    expect(Atomics.load(header, HEAD)).toBe(1); // advanced after
  });

  it('exits cleanly when STOP is set with empty buffer', async () => {
    const { header, slots } = makeSAB();

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    const processed: number[] = [];
    await readLoop(header, slots, CAPACITY, async () => { processed.push(1); });

    expect(processed.length).toBe(0);
  });

  it('writes heartbeat at start of each iteration', async () => {
    const { header, slots } = makeSAB();

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    const before = Math.floor(performance.now());
    await readLoop(header, slots, CAPACITY, async () => {});
    const ts = Atomics.load(header, HEARTBEAT_TS);
    expect(ts).toBeGreaterThanOrEqual(before);
  });
});
