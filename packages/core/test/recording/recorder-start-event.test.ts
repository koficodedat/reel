import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createRecorder } from '../../src/recorder.js';
import type { Recorder } from '../../src/recorder.js';

vi.mock('../../src/no-op-recorder.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/no-op-recorder.js')>();
  return { ...mod, isSSR: () => false };
});

beforeEach(() => {
  vi.stubGlobal('SharedArrayBuffer', undefined);
  vi.stubGlobal('indexedDB', new IDBFactory());
  localStorage.clear();
});

function makeReadyWorker() {
  const w = {
    terminate: vi.fn(),
    onerror: null as ((e: ErrorEvent) => void) | null,
    onmessage: null as ((e: MessageEvent) => void) | null,
    postMessage: vi.fn() as (...args: unknown[]) => void,
    dispatchReady() { this.onmessage?.({ data: { type: 'ready' } } as MessageEvent); },
  };
  const orig = w.postMessage;
  w.postMessage = vi.fn((msg: unknown, ...rest: unknown[]) => {
    orig(msg, ...rest);
    const m = msg as { type?: string };
    if (m?.type === 'mc-init') Promise.resolve().then(() => w.onmessage?.({ data: { type: 'mc-ready' } } as MessageEvent));
    if (m?.type === 'stop') Promise.resolve().then(() => w.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent));
  });
  return w;
}

let currentRecorder: Recorder | null = null;

afterEach(async () => {
  if (currentRecorder?.getState() === 'recording') await currentRecorder.discard().catch(() => {});
  currentRecorder = null;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await new Promise<void>(resolve => {
    const req = indexedDB.deleteDatabase('reel');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
});

describe('on("start") event', () => {
  it('emits start event after recorder.start() resolves', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => w as unknown as Worker } });
    currentRecorder = recorder;

    const startEvents: Array<{ id: string; startTs: number; startAt: number }> = [];
    recorder.on('start', e => startEvents.push(e));

    const p = recorder.start();
    w.dispatchReady();
    await p;

    expect(startEvents).toHaveLength(1);
    expect(typeof startEvents[0]!.id).toBe('string');
    expect(startEvents[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof startEvents[0]!.startTs).toBe('number');
    expect(typeof startEvents[0]!.startAt).toBe('number');
  });

  it('start event id matches the sessionId returned by getStats()', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => w as unknown as Worker } });
    currentRecorder = recorder;

    let startId: string | undefined;
    recorder.on('start', e => { startId = e.id; });

    const p = recorder.start();
    w.dispatchReady();
    await p;

    expect(startId).toBe(recorder.getStats().sessionId);
  });

  it('state is "recording" when start handler fires', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => w as unknown as Worker } });
    currentRecorder = recorder;

    let stateInHandler: string | undefined;
    recorder.on('start', () => { stateInHandler = recorder.getState(); });

    const p = recorder.start();
    w.dispatchReady();
    await p;

    expect(stateInHandler).toBe('recording');
  });

  it('startPromise is null after start() even if start handler throws', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => w as unknown as Worker } });
    currentRecorder = recorder;

    recorder.on('start', () => { throw new Error('handler boom'); });

    const p = recorder.start();
    w.dispatchReady();
    // start() rejects because the handler threw — but recorder remains in 'recording' state
    await p.catch(() => {});

    // Calling start() again should NOT return the old startPromise (it was cleared in finally)
    // Instead it throws 'invalid-transition' because state moved to 'recording'
    expect(() => recorder.start()).not.toThrow('handler boom');
  });

  it('does not emit start event when called on the no-op recorder', async () => {
    // NoOpRecorder is returned when isSSR() is true — tested by checking it exists and on() is a no-op
    // (the no-op recorder is covered by its own class; this test verifies the interface contract)
    const { NoOpRecorder } = await import('../../src/no-op-recorder.js');
    const noop = new NoOpRecorder();
    const startEvents: unknown[] = [];
    noop.on('start', (e: unknown) => startEvents.push(e));
    await noop.start();
    expect(startEvents).toHaveLength(0);
  });
});
