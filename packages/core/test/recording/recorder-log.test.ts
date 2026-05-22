import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createRecorder } from '../../src/recorder.js';
import type { Recorder, LogEvent } from '../../src/recorder.js';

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

async function startRecorder(w: ReturnType<typeof makeReadyWorker>, opts: Parameters<typeof createRecorder>[0] = {}) {
  const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => w as unknown as Worker }, ...opts });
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

describe('on("log") — event shape', () => {
  it('on("log") receives events emitted by the recorder', async () => {
    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB open timeout'));

    const logs: LogEvent[] = [];
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker } });
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;

    await new Promise(resolve => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0]).toMatchObject({ level: expect.any(String), type: expect.any(String), message: expect.any(String), ts: expect.any(Number) });
  });

  it('log payload has level, type, message, ts fields', async () => {
    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB open timeout'));

    const logs: LogEvent[] = [];
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker } });
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;

    // Wait for the rejected _dbPromise catch to fire
    await new Promise(resolve => setTimeout(resolve, 0));
    await Promise.resolve();

    const entry = logs.find(l => l.type === 'idb-timeout');
    expect(entry).toBeDefined();
    expect(entry!.level).toBe('warn');
    expect(typeof entry!.message).toBe('string');
    expect(typeof entry!.ts).toBe('number');
  });
});

describe('setLogLevel — level gate', () => {
  it('debug level: all log levels pass through', async () => {
    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB open timeout'));

    const logs: LogEvent[] = [];
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker }, logLevel: 'debug' });
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;
    await new Promise(resolve => setTimeout(resolve, 0));
    await Promise.resolve();

    // idb-timeout is a 'warn' — passes through at 'debug' threshold
    expect(logs.some(l => l.level === 'warn')).toBe(true);
  });

  it('error level: warn entries are suppressed', async () => {
    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB open timeout'));

    const logs: LogEvent[] = [];
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker }, logLevel: 'error' });
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;
    await new Promise(resolve => setTimeout(resolve, 0));
    await Promise.resolve();

    // idb-timeout is 'warn' — suppressed at 'error' threshold
    expect(logs.some(l => l.type === 'idb-timeout')).toBe(false);
  });

  it('invalid setLogLevel value falls back to warn threshold', async () => {
    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB open timeout'));

    const logs: LogEvent[] = [];
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker } });
    // Cast to bypass TypeScript — tests JS-caller path
    (recorder.setLogLevel as (l: string) => void)('nonsense');
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;
    await new Promise(resolve => setTimeout(resolve, 0));
    await Promise.resolve();

    // 'warn' fallback means idb-timeout (warn) still fires
    expect(logs.some(l => l.type === 'idb-timeout')).toBe(true);
  });
});

describe('idb-timeout log', () => {
  it('emits idb-timeout when _dbPromise rejects with IDB open timeout error', async () => {
    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB open timeout'));

    const logs: LogEvent[] = [];
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker } });
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;

    await new Promise(resolve => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(logs.find(l => l.type === 'idb-timeout')).toMatchObject({
      level: 'warn',
      type: 'idb-timeout',
    });
  });

  it('does NOT emit idb-timeout for non-timeout IDB errors', async () => {
    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('some other error'));

    const logs: LogEvent[] = [];
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker } });
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;

    await new Promise(resolve => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(logs.some(l => l.type === 'idb-timeout')).toBe(false);
  });
});

describe('worker-crash log', () => {
  it('emits worker-crash log (error level) on MC transport crash', async () => {
    const w = makeReadyWorker();
    const logs: LogEvent[] = [];
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      logLevel: 'debug',
    });
    currentRecorder = recorder;
    recorder.on('log', e => logs.push(e));

    const p = recorder.start();
    w.dispatchReady();
    await p;

    // Simulate worker crash on MC path (onerror)
    w.onerror?.(new ErrorEvent('error'));
    await Promise.resolve();
    await Promise.resolve();

    const entry = logs.find(l => l.type === 'worker-crash');
    expect(entry).toMatchObject({ level: 'error', type: 'worker-crash' });
    expect((entry!.context as Record<string, unknown>)?.respawnCount).toBeDefined();
    currentRecorder = null; // recorder is stopped after crash
  });
});

describe('worker-stop-timeout log', () => {
  it('emits worker-stop-timeout log and error event when worker does not respond to stop', async () => {
    // Create a worker that never responds to 'stop'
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
      // Reply to mc-init but NOT to 'stop' — simulates a hung worker
      if (m?.type === 'mc-init') {
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'mc-ready' } } as MessageEvent));
      }
    });

    const logs: LogEvent[] = [];
    const errors: unknown[] = [];
    const recorder = createRecorder({
      worker: {
        strategy: 'provided',
        factory: () => w as unknown as Worker,
        stopTimeoutMs: 50, // short timeout so test doesn't hang
      },
    });
    currentRecorder = recorder;
    recorder.on('log', e => logs.push(e));
    recorder.on('error', e => errors.push(e));

    const p = recorder.start();
    w.dispatchReady();
    await p;

    await recorder.stop();
    currentRecorder = null;

    expect(logs.find(l => l.type === 'worker-stop-timeout')).toMatchObject({
      level: 'warn',
      type: 'worker-stop-timeout',
    });
    expect(errors).toHaveLength(1);
    expect((errors[0] as { code?: string })?.code).toBe('worker-stop-timeout');
  });
});

// worker-respawn log fires only on the SAB transport path (requires SharedArrayBuffer +
// HeartbeatMonitor). Tests run in jsdom with SharedArrayBuffer stubbed to undefined
// (forcing MC transport), so this call site is excluded from the jsdom suite.
//
// upload-complete log is tested in recorder-upload-log.test.ts, which uses vi.mock to
// intercept @reel/session ESM static imports — not possible with vi.spyOn in this file.
