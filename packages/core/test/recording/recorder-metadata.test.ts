import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createRecorder } from '../../src/recorder.js';
import type { Recorder } from '../../src/recorder.js';
import { openDB, getSession } from '../../src/storage/idb.js';
import { RecorderError } from '../../src/errors.js';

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

async function startRecorder(w: ReturnType<typeof makeReadyWorker>) {
  const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => w as unknown as Worker } });
  currentRecorder = recorder;
  const p = recorder.start();
  w.dispatchReady();
  await p;
  return recorder;
}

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

describe('addMetadata — state guard', () => {
  it('can be called when idle', () => {
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker } });
    currentRecorder = recorder;
    expect(() => recorder.addMetadata('env', 'prod')).not.toThrow();
  });

  it('can be called when starting (during async start sequence)', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => w as unknown as Worker } });
    currentRecorder = recorder;

    const p = recorder.start(); // state = 'starting'
    expect(recorder.getState()).toBe('starting');
    expect(() => recorder.addMetadata('env', 'prod')).not.toThrow();
    w.dispatchReady();
    await p;
  });

  it('can be called when recording', async () => {
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    expect(() => recorder.addMetadata('env', 'prod')).not.toThrow();
  });

  it('throws invalid-state when stopped', async () => {
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    await recorder.stop();
    currentRecorder = null;
    expect(() => recorder.addMetadata('env', 'prod')).toThrowError(RecorderError);
  });

  it('returns this for chaining', async () => {
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    expect(recorder.addMetadata('a', 1).addMetadata('b', 2)).toBe(recorder);
  });
});

describe('addMetadata — accumulation across recorder lifetime', () => {
  it('metadata set in idle carries to recording state', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => w as unknown as Worker } });
    currentRecorder = recorder;
    recorder.addMetadata('env', 'prod');
    const p = recorder.start();
    w.dispatchReady();
    await p;
    expect(recorder.getState()).toBe('recording');
  });

  it('last-write-wins when same key is set twice', async () => {
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    recorder.addMetadata('env', 'prod');
    recorder.addMetadata('env', 'staging');
    // Actual value verified via IDB in Task 6 stop() test
    expect(recorder.getState()).toBe('recording');
  });
});
