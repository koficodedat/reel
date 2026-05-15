import { describe, it, expect, vi } from 'vitest';
import {
  HEARTBEAT_TS, HEAD, TAIL, STOP,
  HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
  PAYLOAD_LEN_OFFSET, PAYLOAD_OFFSET,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
} from '../src/transport/sab-constants.js';
import { createSABViews, writeSlot } from '../src/transport/sab.js';
import { createSlabViews } from '../src/transport/slab.js';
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

  function makeSlab() {
    const sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
    return createSlabViews(sab2);
  }

  it('processes all pre-written slots then exits on STOP', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const processed: number[] = [];

    // data[0] = eventType in frame header; payloadLen = 1; payload[0] = 0xAB
    // After the read-loop change, processSlot receives the payload subarray (1 byte),
    // so we assert on payload[0], not the frame header byte.
    const data = new Uint8Array(SLOT_SIZE);
    const dv = new DataView(data.buffer);
    data[0] = 7;                              // eventType in frame header
    dv.setUint32(PAYLOAD_LEN_OFFSET, 1, true); // payloadLen = 1
    data[PAYLOAD_OFFSET] = 0xAB;              // payload byte 0

    const { slabHeader: sh, slabData: sd } = makeSlab();
    writeSlot(header, slots, data, CAPACITY, sh, sd, 'drop-newest');
    writeSlot(header, slots, data, CAPACITY, sh, sd, 'drop-newest');

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    await readLoop(header, slots, CAPACITY, async (buf) => {
      processed.push(buf[0] ?? 0);
    }, slabHeader, slabData);

    expect(processed.length).toBe(2);
    expect(processed[0]).toBe(0xAB); // payload byte 0, not frame header byte
  });

  it('process-then-advance: HEAD is still old value inside processSlot', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();
    const headDuringProcess: number[] = [];

    const data = new Uint8Array(SLOT_SIZE);
    const { slabHeader: sh, slabData: sd } = makeSlab();
    writeSlot(header, slots, data, CAPACITY, sh, sd, 'drop-newest');

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    await readLoop(header, slots, CAPACITY, async () => {
      headDuringProcess.push(Atomics.load(header, HEAD));
    }, slabHeader, slabData);

    expect(headDuringProcess[0]).toBe(0); // HEAD not yet advanced during processSlot
    expect(Atomics.load(header, HEAD)).toBe(1); // advanced after
  });

  it('exits cleanly when STOP is set with empty buffer', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    const processed: number[] = [];
    await readLoop(header, slots, CAPACITY, async () => { processed.push(1); }, slabHeader, slabData);

    expect(processed.length).toBe(0);
  });

  it('writes heartbeat at start of each iteration', async () => {
    const { header, slots } = makeSAB();
    const { slabHeader, slabData } = makeSlab();

    Atomics.store(header, STOP, 1);
    Atomics.notify(header, TAIL, 1);

    const before = Math.floor(performance.now());
    await readLoop(header, slots, CAPACITY, async () => {}, slabHeader, slabData);
    const ts = Atomics.load(header, HEARTBEAT_TS);
    expect(ts).toBeGreaterThanOrEqual(before);
  });
});

import { spawnWorker } from '../src/lifecycle/spawner.js';
import type { WorkerStrategy } from '../src/lifecycle/spawner.js';

// Tier 1: validate config and factory paths only.
// Real Worker construction is tested in Tier 2 Playwright tests.
describe('spawnWorker config validation', () => {
  it('throws for external strategy without url', () => {
    expect(() =>
      spawnWorker({ strategy: 'external' } as WorkerStrategy),
    ).toThrow('external strategy requires url');
  });

  it('throws for provided strategy without worker or factory', () => {
    expect(() =>
      spawnWorker({ strategy: 'provided' } as WorkerStrategy),
    ).toThrow('provided strategy requires worker or factory');
  });

  it('provided + factory: calls factory and returns canRespawn true', () => {
    const mockWorker = {} as Worker;
    const result = spawnWorker({ strategy: 'provided', factory: () => mockWorker });
    expect(result.worker).toBe(mockWorker);
    expect(result.canRespawn).toBe(true);
  });

  it('provided + bare worker: returns canRespawn false', () => {
    const mockWorker = {} as Worker;
    const result = spawnWorker({ strategy: 'provided', worker: mockWorker });
    expect(result.worker).toBe(mockWorker);
    expect(result.canRespawn).toBe(false);
  });

  it('provided + bare worker: respawn() throws', () => {
    const mockWorker = {} as Worker;
    const result = spawnWorker({ strategy: 'provided', worker: mockWorker });
    expect(() => result.respawn()).toThrow();
  });
});

import { initiateStop } from '../src/lifecycle/stop-protocol.js';

describe('initiateStop', () => {
  const CAPACITY = 8;

  function makeSAB() {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + CAPACITY * SLOT_SIZE);
    return createSABViews(sab, CAPACITY);
  }

  it('sets STOP flag to 1 and notifies TAIL', async () => {
    const { header } = makeSAB();
    const mockWorker = {
      terminate: () => {},
      onmessage: null as ((e: MessageEvent) => void) | null,
    } as unknown as Worker;

    // Simulate worker-stopped arriving quickly
    setTimeout(() => {
      (mockWorker as unknown as { onmessage: ((e: MessageEvent) => void) | null }).onmessage?.({
        data: { type: 'worker-stopped' },
      } as MessageEvent);
    }, 10);

    await initiateStop(header, mockWorker, 1000);
    expect(Atomics.load(header, STOP)).toBe(1);
  });

  it('resolves with reason clean when worker-stopped arrives before timeout', async () => {
    const { header } = makeSAB();
    const mockWorker = {
      terminate: () => {},
      onmessage: null as ((e: MessageEvent) => void) | null,
    } as unknown as Worker;

    setTimeout(() => {
      (mockWorker as unknown as { onmessage: ((e: MessageEvent) => void) | null }).onmessage?.({
        data: { type: 'worker-stopped' },
      } as MessageEvent);
    }, 10);

    const result = await initiateStop(header, mockWorker, 1000);
    expect(result.reason).toBe('clean');
  });

  it('terminates worker and resolves timeout when worker-stopped never arrives', async () => {
    const { header } = makeSAB();
    let terminated = false;
    const mockWorker = {
      terminate: () => { terminated = true; },
      onmessage: null as ((e: MessageEvent) => void) | null,
    } as unknown as Worker;

    const result = await initiateStop(header, mockWorker, 50);
    expect(terminated).toBe(true);
    expect(result.reason).toBe('timeout');
  });
});
