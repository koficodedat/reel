import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createRecorder } from '../../src/recorder.js';
import type { Recorder } from '../../src/recorder.js';
import { MCLifecycleHandler } from '../../src/recording/mc-lifecycle.js';
import type { MCBuffer } from '../../src/transport/mc.js';

// Force real recorder (not no-op SSR stub)
vi.mock('../../src/no-op-recorder.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/no-op-recorder.js')>();
  return { ...mod, isSSR: () => false };
});

// Force MC path — SharedArrayBuffer is available in Node/jsdom but we want to test MC lifecycle.
// Stubbing it to undefined causes resolveTransport()'s try/catch to return 'message-channel'.
//
// Each test also gets a fresh IDBFactory so the recorder's persistent _dbPromise connection
// lives on a test-isolated IDB instance. vi.unstubAllGlobals() in afterEach abandons that
// instance, letting deleteDatabase run on the restored global fake-indexeddb without blocking.
beforeEach(() => {
  vi.stubGlobal('SharedArrayBuffer', undefined);
  vi.stubGlobal('indexedDB', new IDBFactory());
  localStorage.clear();
});

function captureBuffer(setup: (buf: MCBuffer) => void): void {
  const orig = MCLifecycleHandler.prototype.install;
  vi.spyOn(MCLifecycleHandler.prototype, 'install').mockImplementation(function(
    this: MCLifecycleHandler, buf: MCBuffer,
  ) {
    setup(buf);
    orig.call(this, buf);
  });
}

function dispatchPagehide(persisted: boolean): void {
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }));
}

function dispatchPageshow(persisted: boolean): void {
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
}

function makeReadyWorker() {
  const w = {
    terminate: vi.fn(),
    onerror: null as ((e: ErrorEvent) => void) | null,
    onmessage: null as ((e: MessageEvent) => void) | null,
    postMessage: vi.fn() as (...args: unknown[]) => void,
    dispatchReady() {
      this.onmessage?.({ data: { type: 'ready' } } as MessageEvent);
    },
  };
  const origPostMessage = w.postMessage;
  w.postMessage = vi.fn((msg: unknown, ...rest: unknown[]) => {
    origPostMessage(msg, ...rest);
    const m = msg as { type?: string };
    if (m?.type === 'mc-init') {
      Promise.resolve().then(() => w.onmessage?.({ data: { type: 'mc-ready' } } as MessageEvent));
    }
    if (m?.type === 'stop') {
      Promise.resolve().then(() => w.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent));
    }
  });
  return w;
}

let currentRecorder: Recorder | null = null;

async function startRecorder(w: ReturnType<typeof makeReadyWorker>) {
  const recorder = createRecorder({
    worker: { strategy: 'provided', factory: () => w as unknown as Worker },
  });
  currentRecorder = recorder;
  const startP = recorder.start();
  w.dispatchReady();
  await startP;
  return recorder;
}

afterEach(async () => {
  if (currentRecorder && currentRecorder.getState() === 'recording') {
    await currentRecorder.discard().catch(() => {});
  }
  currentRecorder = null;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // Reset document.hidden in case a test set it to true
  if (typeof document !== 'undefined') {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  }
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('reel');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
});

describe('MCLifecycleHandler — recorder integration', () => {

  it('installs MCLifecycleHandler with an MCBuffer when recorder starts on MC path', async () => {
    const installSpy = vi.spyOn(MCLifecycleHandler.prototype, 'install');
    const w = makeReadyWorker();
    await startRecorder(w);

    expect(installSpy).toHaveBeenCalledOnce();
    const buf = installSpy.mock.calls[0]![0] as MCBuffer;
    expect(typeof buf.flushTick).toBe('function');
  });

  it('visibilitychange (hidden) calls flushTick on the MC buffer while recording', async () => {
    let buf: MCBuffer | null = null;
    captureBuffer(b => { buf = b; });
    const w = makeReadyWorker();
    await startRecorder(w);
    expect(buf).not.toBeNull();

    const flushSpy = vi.spyOn(buf!, 'flushTick');
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(flushSpy).toHaveBeenCalledOnce();
  });

  it('pagehide (non-persisted) calls flushTick on the MC buffer while recording', async () => {
    let buf: MCBuffer | null = null;
    captureBuffer(b => { buf = b; });
    const w = makeReadyWorker();
    await startRecorder(w);
    expect(buf).not.toBeNull();

    const flushSpy = vi.spyOn(buf!, 'flushTick');
    dispatchPagehide(false);
    expect(flushSpy).toHaveBeenCalledOnce();
  });

  it('pagehide (persisted / bfcache freeze) does NOT call flushTick while recording', async () => {
    let buf: MCBuffer | null = null;
    captureBuffer(b => { buf = b; });
    const w = makeReadyWorker();
    await startRecorder(w);
    expect(buf).not.toBeNull();

    const flushSpy = vi.spyOn(buf!, 'flushTick');
    dispatchPagehide(true);
    expect(flushSpy).not.toHaveBeenCalled();
  });

  it('pageshow (persisted / bfcache restore) calls flushTick on the MC buffer while recording', async () => {
    let buf: MCBuffer | null = null;
    captureBuffer(b => { buf = b; });
    const w = makeReadyWorker();
    await startRecorder(w);
    expect(buf).not.toBeNull();

    const flushSpy = vi.spyOn(buf!, 'flushTick');
    dispatchPageshow(true);
    expect(flushSpy).toHaveBeenCalledOnce();
  });

  it('visibilitychange does NOT call flushTick after recorder.stop()', async () => {
    let buf: MCBuffer | null = null;
    captureBuffer(b => { buf = b; });
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    await recorder.stop();
    currentRecorder = null;

    // Spy installed AFTER stop — the stop flush has already fired; this checks post-stop silence
    const flushSpy = vi.spyOn(buf!, 'flushTick');
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(flushSpy).not.toHaveBeenCalled();
  });

  it('visibilitychange does NOT call flushTick after recorder.discard()', async () => {
    let buf: MCBuffer | null = null;
    captureBuffer(b => { buf = b; });
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    await recorder.discard();
    currentRecorder = null;

    const flushSpy = vi.spyOn(buf!, 'flushTick');
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(flushSpy).not.toHaveBeenCalled();
  });

  it('does NOT install MCLifecycleHandler when document is undefined (Node env guard)', async () => {
    const installSpy = vi.spyOn(MCLifecycleHandler.prototype, 'install');
    // Simulate Node / Electron preload environment where document is unavailable.
    // installRecording() has its own typeof guard and returns early safely.
    vi.stubGlobal('document', undefined);

    const w = makeReadyWorker();
    await startRecorder(w);

    expect(installSpy).not.toHaveBeenCalled();
  });
});
