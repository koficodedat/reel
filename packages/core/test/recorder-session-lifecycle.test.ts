import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRecorder } from '../src/recorder.js';
import type { Recorder } from '../src/recorder.js';

// In Node env, window is undefined, so isSSR() returns true and createRecorder()
// returns a NoOpRecorder. Override so tests exercise the real recorder path.
vi.mock('../src/no-op-recorder.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/no-op-recorder.js')>();
  return { ...mod, isSSR: () => false };
});

function makeReadyWorker() {
  const w = {
    terminate:   vi.fn(),
    onerror:     null as ((e: ErrorEvent) => void) | null,
    onmessage:   null as ((e: MessageEvent) => void) | null,
    postMessage: vi.fn(),
    // Fires the 'ready' message synchronously through onmessage (set by waitForReady)
    dispatchReady()   { this.onmessage?.({ data: { type: 'ready' } } as MessageEvent); },
    // Fires 'worker-stopped' synchronously through onmessage (set by initiateStop)
    dispatchStopped() { this.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent); },
  };
  return w;
}

let currentRecorder: Recorder | null = null;

async function startRecorder(
  w: ReturnType<typeof makeReadyWorker>,
  config: Parameters<typeof createRecorder>[0] = {},
) {
  // Merge config.worker into the base worker config so callers can pass
  // overrides like stopTimeoutMs without losing strategy/factory.
  const { worker: workerOverrides, ...rest } = config;
  const recorder = createRecorder({
    worker: {
      strategy: 'provided',
      factory: () => w as unknown as Worker,
      ...workerOverrides,
    },
    ...rest,
  });
  currentRecorder = recorder;
  const startP = recorder.start();
  w.dispatchReady(); // resolves waitForReady synchronously; clears its fake/real timer
  await startP;
  return recorder;
}

afterEach(async () => {
  if (currentRecorder?.getState() === 'recording') {
    await currentRecorder.discard().catch(() => {});
  }
  currentRecorder = null;
  vi.useRealTimers();     // harmless if fake timers were not used
  vi.restoreAllMocks();   // prevents spy bleed across tests
});

describe('discard()', () => {
  it('calls deleteSession with the db object and sessionId after worker terminate', async () => {
    const idbModule = await import('../src/storage/idb.js');
    const deleteSpy = vi.spyOn(idbModule, 'deleteSession');

    const w = makeReadyWorker();
    const recorder = await startRecorder(w);

    await recorder.discard();

    expect(deleteSpy).toHaveBeenCalledOnce();
    expect(deleteSpy).toHaveBeenCalledWith(expect.any(Object), expect.any(String));
  });

  it('resolves and transitions to discarded even when openDB fails', async () => {
    const idbModule = await import('../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB unavailable'));

    const w = makeReadyWorker();
    const recorder = await startRecorder(w);

    await expect(recorder.discard()).resolves.toBeUndefined();
    expect(recorder.getState()).toBe('discarded');
  });
});
