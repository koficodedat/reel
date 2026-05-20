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

describe('quota polling', () => {
  it('getStats() returns null quota fields when navigator.storage is unavailable', async () => {
    vi.stubGlobal('navigator', { storage: undefined });
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      statsIntervalMs: 100,
    });
    currentRecorder = recorder;
    const p = recorder.start();
    w.dispatchReady();
    await p;

    const stats = recorder.getStats();
    expect(stats.storageQuotaUsed).toBeNull();
    expect(stats.storageQuotaTotal).toBeNull();
    expect(stats.storageQuotaCheckedAt).toBeNull();
  });

  it('getStats() returns null quota fields when statsIntervalMs is 0', async () => {
    const estimate = vi.fn().mockResolvedValue({ usage: 1000, quota: 5000 });
    vi.stubGlobal('navigator', { storage: { estimate } });

    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      statsIntervalMs: 0,
    });
    currentRecorder = recorder;
    const p = recorder.start();
    w.dispatchReady();
    await p;
    await Promise.resolve();

    // estimate should NOT have been called (quota disabled when statsIntervalMs=0)
    expect(estimate).not.toHaveBeenCalled();
    expect(recorder.getStats().storageQuotaUsed).toBeNull();
  });

  it('getStats() populates quota fields after estimate() resolves', async () => {
    const estimate = vi.fn().mockResolvedValue({ usage: 1_000_000, quota: 10_000_000 });
    vi.stubGlobal('navigator', { storage: { estimate } });

    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      statsIntervalMs: 100,
    });
    currentRecorder = recorder;
    const p = recorder.start();
    w.dispatchReady();
    await p;

    // Wait for the immediate refreshQuota().then() to settle
    await Promise.resolve();
    await Promise.resolve();

    const stats = recorder.getStats();
    expect(stats.storageQuotaUsed).toBe(1_000_000);
    expect(stats.storageQuotaTotal).toBe(10_000_000);
    expect(typeof stats.storageQuotaCheckedAt).toBe('number');
    expect(stats.storageQuotaCheckedAt).toBeGreaterThan(0);
  });

  it('quota fields stay null when estimate() rejects', async () => {
    const estimate = vi.fn().mockRejectedValue(new Error('permission denied'));
    vi.stubGlobal('navigator', { storage: { estimate } });

    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      statsIntervalMs: 100,
    });
    currentRecorder = recorder;
    const p = recorder.start();
    w.dispatchReady();
    await p;
    await Promise.resolve();
    await Promise.resolve();

    expect(recorder.getStats().storageQuotaUsed).toBeNull();
  });

  it('quota callback does not write after recorder stops', async () => {
    let resolveFn!: (v: { usage: number; quota: number }) => void;
    const slowEstimate = vi.fn(() => new Promise<{ usage: number; quota: number }>(r => { resolveFn = r; }));
    vi.stubGlobal('navigator', { storage: { estimate: slowEstimate } });

    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      statsIntervalMs: 100,
    });
    currentRecorder = recorder;
    const p = recorder.start();
    w.dispatchReady();
    await p;

    // stop() while estimate() is still in flight
    await recorder.stop();
    currentRecorder = null;

    // Now resolve the in-flight estimate
    resolveFn({ usage: 999, quota: 9999 });
    await Promise.resolve();
    await Promise.resolve();

    // Quota must NOT have been written (state guard prevented it)
    expect(recorder.getStats().storageQuotaUsed).toBeNull();
  });
});
