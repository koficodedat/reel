import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRecorder } from '../src/recorder.js';
import { RecorderError } from '../src/errors.js';

// Force non-SSR environment so createRecorder returns a real recorder (not NoOpRecorder).
vi.mock('../src/no-op-recorder.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/no-op-recorder.js')>();
  return { ...mod, isSSR: () => false };
});

// Mock Worker that tracks calls and lets tests control message dispatch.
function makeReadyWorker() {
  const w = {
    terminate: vi.fn(),
    onerror: null as ((e: ErrorEvent) => void) | null,
    onmessage: null as ((e: MessageEvent) => void) | null,
    postMessage: vi.fn(),
    dispatchReady() {
      this.onmessage?.({ data: { type: 'ready' } } as MessageEvent);
    },
    dispatchStopped() {
      this.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent);
    },
  };
  return w;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('recorder — hardened', () => {
  it('ready timeout: start() rejects with worker-init-timeout; worker.terminate() called', async () => {
    vi.useFakeTimers();
    const w = {
      terminate: vi.fn(),
      onerror: null as any,
      onmessage: null as any,
      postMessage: vi.fn(),
    };

    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker, readyTimeoutMs: 100 },
    });

    const startP = recorder.start();
    // Suppress unhandled-rejection warning — the timer fires synchronously
    // during advanceTimersByTimeAsync and rejects before we can await below.
    startP.catch(() => {});
    await vi.advanceTimersByTimeAsync(101);

    let err: unknown;
    try { await startP; } catch (e) { err = e; }

    expect(err).toBeInstanceOf(RecorderError);
    expect((err as RecorderError).code).toBe('worker-init-timeout');
    expect(w.terminate).toHaveBeenCalledOnce();
    expect(recorder.getState()).toBe('stopped');
  });

  it('start() concurrent calls while starting return same promise', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const p1 = recorder.start();
    const p2 = recorder.start(); // still in 'starting'
    expect(p1).toBe(p2);

    w.dispatchReady();
    await p1;
    expect(recorder.getState()).toBe('recording');
  });

  it('stop() concurrent calls return same promise', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const p1 = recorder.stop();
    const p2 = recorder.stop();
    expect(p1).toBe(p2);

    w.dispatchStopped();
    await p1;
    expect(recorder.getState()).toBe('stopped');
  });

  it('stop() during starting throws invalid-transition', async () => {
    vi.useFakeTimers();
    const w = {
      terminate: vi.fn(),
      onerror: null as any,
      onmessage: null as any,
      postMessage: vi.fn(),
    };

    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker, readyTimeoutMs: 50 },
    });

    const startP = recorder.start(); // state = 'starting'
    // Suppress unhandled-rejection warning before timer fires in cleanup below.
    startP.catch(() => {});

    let caughtErr: unknown;
    try { recorder.stop(); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('invalid-transition');

    // clean up: let ready timeout fire
    await vi.advanceTimersByTimeAsync(51);
    try { await startP; } catch { /* expected */ }
  });

  it('discard() from stopping throws invalid-transition', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop(); // state = 'stopping' synchronously

    let caughtErr: unknown;
    try { recorder.discard(); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('invalid-transition');

    w.dispatchStopped();
    await stopP;
  });

  it('discard() from recording terminates immediately and emits discarded', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const events: string[] = [];
    recorder.on('discarded', () => events.push('discarded'));

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    await recorder.discard();

    expect(w.terminate).toHaveBeenCalledOnce();
    expect(recorder.getState()).toBe('discarded');
    expect(events).toEqual(['discarded']);
  });

  it('addMetadata() throws invalid-state after stop()', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    let caughtErr: unknown;
    try { recorder.addMetadata('key', 'val'); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('invalid-state');
  });

  it('start() after stopped throws recorder-terminated', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    let caughtErr: unknown;
    try { await recorder.start(); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('recorder-terminated');
  });

  it('stop() when already stopped returns fresh Promise.resolve()', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    // Calling stop() again on a stopped recorder should resolve without throw
    await expect(recorder.stop()).resolves.toBeUndefined();
  });

  it('discard() when already discarded returns fresh Promise.resolve()', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    await recorder.discard();
    await expect(recorder.discard()).resolves.toBeUndefined();
  });

  // Gap 1: start() after discarded throws recorder-terminated
  it('start() after discarded throws recorder-terminated', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    await recorder.discard();
    expect(recorder.getState()).toBe('discarded');

    let caughtErr: unknown;
    try { await recorder.start(); } catch (e) { caughtErr = e; }

    expect(caughtErr).toBeInstanceOf(RecorderError);
    expect((caughtErr as RecorderError).code).toBe('recorder-terminated');
  });

  // Gap 2: writeEvent() returns false in non-recording states
  it('writeEvent() returns false when state is idle', () => {
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => ({} as unknown as Worker) },
    });
    expect(recorder.writeEvent(new Uint8Array(8))).toBe(false);
  });

  it('writeEvent() returns false after stop()', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    expect(recorder.writeEvent(new Uint8Array(8))).toBe(false);
  });

  // Gap 3: stop() emits error on worker-stop-timeout
  it('stop() emits error with worker-stop-timeout when worker does not respond', async () => {
    vi.useFakeTimers();
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker, stopTimeoutMs: 100 },
    });

    const errors: unknown[] = [];
    recorder.on('error', (e) => errors.push(e));

    const startP = recorder.start();
    w.dispatchReady();
    await startP;
    expect(recorder.getState()).toBe('recording');

    const stopP = recorder.stop(); // worker never dispatches 'worker-stopped'
    await vi.advanceTimersByTimeAsync(101);
    await stopP;

    expect(recorder.getState()).toBe('stopped');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(RecorderError);
    expect((errors[0] as RecorderError).code).toBe('worker-stop-timeout');
  });

  // Gap 4: maxRespawns exhaustion
  it('maxRespawns: 0 stops recorder on first crash and emits worker-crash error', async () => {
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker, maxRespawns: 0 },
    });

    const errors: unknown[] = [];
    recorder.on('error', (e) => errors.push(e));

    const startP = recorder.start();
    w.dispatchReady();
    await startP;
    expect(recorder.getState()).toBe('recording');

    // maxRespawns: 0 means the exhaustion branch fires before any await in handleCrash.
    // State changes are synchronous — no need to await.
    w.onerror?.({} as ErrorEvent);

    expect(recorder.getState()).toBe('stopped');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(RecorderError);
    expect((errors[0] as RecorderError).code).toBe('worker-crash');
  });
});

describe('recorder — sessionId threading', () => {
  it('start() includes a non-empty sessionId in the SAB init message', async () => {
    const workers: ReturnType<typeof makeReadyWorker>[] = [];
    const recorder = createRecorder({
      worker: {
        strategy: 'provided',
        factory: () => {
          const w = makeReadyWorker();
          workers.push(w);
          return w as unknown as Worker;
        },
      },
    });

    const startP = recorder.start();
    workers[0]!.dispatchReady();
    await startP;

    const initCall = workers[0]!.postMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'init',
    );
    expect(initCall).toBeDefined();
    const msg = initCall![0] as { sessionId?: string };
    expect(typeof msg.sessionId).toBe('string');
    expect(msg.sessionId!.length).toBeGreaterThan(0);

    const stopP = recorder.stop();
    workers[0]!.dispatchStopped();
    await stopP;
  });

  it('respawned worker receives the same sessionId as the original', async () => {
    const workers: ReturnType<typeof makeReadyWorker>[] = [];
    const recorder = createRecorder({
      worker: {
        strategy: 'provided',
        factory: () => {
          const w = makeReadyWorker();
          workers.push(w);
          return w as unknown as Worker;
        },
        maxRespawns: 1,
      },
    });

    const startP = recorder.start();
    workers[0]!.dispatchReady();
    await startP;

    const firstInit = workers[0]!.postMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'init',
    )![0] as { sessionId: string };

    // Simulate worker crash → respawn
    workers[0]!.onerror?.({} as ErrorEvent);
    await Promise.resolve();
    workers[1]!.dispatchReady();
    await Promise.resolve();

    const secondInit = workers[1]!.postMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'init',
    )![0] as { sessionId: string };

    expect(secondInit.sessionId).toBe(firstInit.sessionId);

    const stopP = recorder.stop();
    workers[1]!.dispatchStopped();
    await stopP;
  });

  it('start() includes startedAt as a number in the SAB init message', async () => {
    const workers: ReturnType<typeof makeReadyWorker>[] = [];
    const recorder = createRecorder({
      worker: {
        strategy: 'provided',
        factory: () => {
          const w = makeReadyWorker();
          workers.push(w);
          return w as unknown as Worker;
        },
      },
    });

    const startP = recorder.start();
    workers[0]!.dispatchReady();
    await startP;

    const initCall = workers[0]!.postMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'init',
    );
    const msg = initCall![0] as { startedAt?: unknown; url?: unknown };
    expect(typeof msg.startedAt).toBe('number');
    expect((msg.startedAt as number)).toBeGreaterThan(0);
    expect(typeof msg.url).toBe('string');

    const stopP = recorder.stop();
    workers[0]!.dispatchStopped();
    await stopP;
  });

  it('respawned worker receives the same startedAt and url as the original', async () => {
    const workers: ReturnType<typeof makeReadyWorker>[] = [];
    const recorder = createRecorder({
      worker: {
        strategy: 'provided',
        factory: () => {
          const w = makeReadyWorker();
          workers.push(w);
          return w as unknown as Worker;
        },
        maxRespawns: 1,
      },
    });

    const startP = recorder.start();
    workers[0]!.dispatchReady();
    await startP;

    const firstInit = workers[0]!.postMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'init',
    )![0] as { startedAt: number; url: string };

    workers[0]!.onerror?.({} as ErrorEvent);
    await Promise.resolve();
    workers[1]!.dispatchReady();
    await Promise.resolve();

    const secondInit = workers[1]!.postMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'init',
    )![0] as { startedAt: number; url: string };

    expect(secondInit.startedAt).toBe(firstInit.startedAt);
    expect(secondInit.url).toBe(firstInit.url);

    const stopP = recorder.stop();
    workers[1]!.dispatchStopped();
    await stopP;
  });
});
