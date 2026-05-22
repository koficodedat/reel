import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createRecorder } from '../../src/recorder.js';
import type { Recorder, LogEvent } from '../../src/recorder.js';
import { openDB, upsertSession } from '../../src/storage/idb.js';

// vi.mock is hoisted before imports by Vitest — the only way to intercept ESM named exports
// that recorder.ts binds at module load time (vi.spyOn cannot intercept static bindings).
vi.mock('@reel/session', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@reel/session')>();
  return {
    ...mod,
    assembleReelFile: () => new Uint8Array([1, 2, 3]),
    uploadReelFile: async () => ({}),
  };
});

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

describe('upload-complete log — auto-upload (_runAutoUpload)', () => {
  it('emits upload-complete log after successful auto-upload', async () => {
    const logs: LogEvent[] = [];
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      uploadUrl: 'https://api.example.com/upload',
      logLevel: 'info',
    });
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;

    const p = recorder.start();
    w.dispatchReady();
    await p;

    await recorder.stop();
    currentRecorder = null;

    // _runAutoUpload is fire-and-forget; IDB reads inside it take multiple event-loop
    // ticks even with fake-indexeddb — a short fixed wait is the pragmatic solution here.
    await new Promise<void>(resolve => setTimeout(resolve, 50));

    expect(logs.find(l => l.type === 'upload-complete')).toMatchObject({
      level: 'info',
      type: 'upload-complete',
      context: { sessionId: expect.any(String) },
    });
  });
});

describe('upload-complete log — manual uploadSession()', () => {
  it('emits upload-complete log when uploadSession() succeeds', async () => {
    const logs: LogEvent[] = [];
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker },
      uploadUrl: 'https://api.example.com/upload',
      logLevel: 'info',
    });
    recorder.on('log', e => logs.push(e));
    currentRecorder = recorder;

    // Seed a stopped session so uploadSession() can find it
    const sessionId = 'manual-upload-sess';
    const db = await openDB();
    await upsertSession(db, { sessionId, startedAt: Date.now() - 5000, url: 'https://example.com', stoppedAt: Date.now() });
    db.close();

    await recorder.uploadSession(sessionId);

    expect(logs.find(l => l.type === 'upload-complete')).toMatchObject({
      level: 'info',
      type: 'upload-complete',
      context: { sessionId },
    });

    currentRecorder = null;
  });
});
