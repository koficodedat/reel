import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRecorder } from '../src/recorder.js';
import type { Recorder } from '../src/recorder.js';
import { encode, decodeChunk } from '../src/transport/codec.js';
import type { PointerEvent_ } from '../src/recording/events.js';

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

describe('stop() — SAB timeout path', () => {
  it('calls finalizeSession once when the stop timer fires (worker stays silent)', async () => {
    // Start with real timers so waitForReady behaves normally
    const w = makeReadyWorker();
    const recorder = await startRecorder(w, { worker: { stopTimeoutMs: 100 } });

    // Activate fake timers now; subsequent setTimeout calls (inside initiateStop) are fake
    vi.useFakeTimers();

    const idbModule = await import('../src/storage/idb.js');
    const finalizeSpy = vi.spyOn(idbModule, 'finalizeSession');

    const stopP = recorder.stop();
    // Do NOT call w.dispatchStopped() — worker stays silent so the 100 ms fake timer fires
    await vi.advanceTimersByTimeAsync(101);
    await stopP;

    expect(finalizeSpy).toHaveBeenCalledOnce();
  });
});

describe('stop() — SAB clean path', () => {
  it('does NOT call finalizeSession when worker sends worker-stopped (EventStore.close() wrote stoppedAt)', async () => {
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);

    const idbModule = await import('../src/storage/idb.js');
    const finalizeSpy = vi.spyOn(idbModule, 'finalizeSession');

    const stopP = recorder.stop();
    // initiateStop installs worker.onmessage synchronously before returning the Promise,
    // so dispatchStopped() reaches the handler immediately — no race condition.
    w.dispatchStopped();
    await stopP;

    expect(finalizeSpy).not.toHaveBeenCalled();
  });
});

describe('stop() — MC transport path', () => {
  it('does NOT call finalizeSession on MC transport (worker EventStore.close writes stoppedAt)', async () => {
    const detectModule = await import('../src/transport/detect.js');
    vi.spyOn(detectModule, 'resolveTransport').mockReturnValue('message-channel');

    const w = makeReadyWorker();
    w.postMessage = vi.fn((msg: unknown) => {
      const m = msg as { type?: string };
      if (m?.type === 'mc-init') {
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'mc-ready' } } as MessageEvent));
      }
      if (m?.type === 'stop') {
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent));
      }
    });

    const recorder = await startRecorder(w);

    const idbModule = await import('../src/storage/idb.js');
    const finalizeSpy = vi.spyOn(idbModule, 'finalizeSession');

    await recorder.stop();

    expect(finalizeSpy).not.toHaveBeenCalled();
  });
});

describe('start() — MC transport path', () => {
  it('sends mc-init to worker with sessionId, startedAt, url (no buffers)', async () => {
    const detectModule = await import('../src/transport/detect.js');
    vi.spyOn(detectModule, 'resolveTransport').mockReturnValue('message-channel');

    const w = makeReadyWorker();
    w.postMessage = vi.fn((msg: unknown) => {
      const m = msg as { type?: string };
      if (m?.type === 'mc-init') {
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'mc-ready' } } as MessageEvent));
      }
      if (m?.type === 'stop') {
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent));
      }
    });

    await startRecorder(w);

    const mcInitCall = (w.postMessage as ReturnType<typeof vi.fn>).mock.calls.find(
      (args: unknown[]) => (args[0] as { type?: string })?.type === 'mc-init',
    );
    expect(mcInitCall).toBeDefined();
    const msg = (mcInitCall as unknown[])[0] as { type: string; sessionId: string; startedAt: number; url: string; buffers?: unknown };
    expect(msg.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof msg.startedAt).toBe('number');
    expect(typeof msg.url).toBe('string');
    expect(msg.buffers).toBeUndefined(); // main thread keeps buffers — no transfer at init
  });
});

describe('start() — expiry prune', () => {
  it('calls deleteExpiredSessions once when session.expiresAfter is configured', async () => {
    const idbModule = await import('../src/storage/idb.js');
    const pruneSpy = vi.spyOn(idbModule, 'deleteExpiredSessions');

    const w = makeReadyWorker();
    await startRecorder(w, { session: { expiresAfter: 1000 } });

    expect(pruneSpy).toHaveBeenCalledOnce();
  });

  it('does NOT call deleteExpiredSessions when session.expiresAfter is null (default)', async () => {
    const idbModule = await import('../src/storage/idb.js');
    const pruneSpy = vi.spyOn(idbModule, 'deleteExpiredSessions');

    const w = makeReadyWorker();
    await startRecorder(w); // default config: expiresAfter = null

    expect(pruneSpy).not.toHaveBeenCalled();
  });
});

describe('setLogLevel()', () => {
  it('mutates cfg.logLevel without throwing in any state', async () => {
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    expect(() => recorder.setLogLevel('debug')).not.toThrow();
    expect(() => recorder.setLogLevel('error')).not.toThrow();
  });
});

describe('track()', () => {
  it('is a no-op when state is not recording', () => {
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker } });
    expect(() => recorder.track('myEvent', { foo: 'bar' })).not.toThrow();
  });

  it('does not throw with circular-reference data', async () => {
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    const obj: Record<string, unknown> = {};
    obj['self'] = obj;
    expect(() => recorder.track('cycle-test', obj)).not.toThrow();
  });

  it('increments eventCountByType["custom"] when recording', async () => {
    const w = makeReadyWorker();
    const recorder = await startRecorder(w);
    recorder.track('my-event');
    expect(recorder.getStats().eventCountByType['custom']).toBe(1);
  });
});

describe('on("stats")', () => {
  it('fires the stats handler after each statsIntervalMs interval', async () => {
    vi.useFakeTimers();
    const w = makeReadyWorker();
    const recorder = await startRecorder(w, { statsIntervalMs: 1000 });
    const handler = vi.fn();
    recorder.on('stats', handler);

    vi.advanceTimersByTime(1000);
    expect(handler).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(1000);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('does NOT fire immediately on start (only after first full interval)', async () => {
    vi.useFakeTimers();
    const w = makeReadyWorker();
    const recorder = await startRecorder(w, { statsIntervalMs: 1000 });
    const handler = vi.fn();
    recorder.on('stats', handler);

    vi.advanceTimersByTime(999);
    expect(handler).not.toHaveBeenCalled();
  });

  it('stops firing after stop()', async () => {
    vi.useFakeTimers();
    const w = makeReadyWorker();
    const recorder = await startRecorder(w, { statsIntervalMs: 1000 });
    const handler = vi.fn();
    recorder.on('stats', handler);

    // stop() installs worker.onmessage synchronously inside initiateStop;
    // dispatchStopped() must come after stop() is called so the handler is in place.
    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;
    vi.advanceTimersByTime(5000);
    expect(handler).not.toHaveBeenCalled();
  });

  it('stops firing after discard()', async () => {
    vi.useFakeTimers();
    const w = makeReadyWorker();
    const recorder = await startRecorder(w, { statsIntervalMs: 1000 });
    const handler = vi.fn();
    recorder.on('stats', handler);

    await recorder.discard();
    vi.advanceTimersByTime(5000);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('getStats()', () => {
  it('returns full shape with null fields before start', () => {
    const recorder = createRecorder({ worker: { strategy: 'provided', factory: () => makeReadyWorker() as unknown as Worker } });
    const stats = recorder.getStats();
    expect(stats.state).toBe('idle');
    expect(stats.sessionId).toBeNull();
    expect(stats.startTs).toBeNull();
    expect(stats.durationMs).toBe(0);
    expect(stats.eventCount).toBe(0);
    expect(stats.workerStatus).toBe('unknown');
  });
});

describe('start() — MC transport timeout', () => {
  it('rejects with worker-init-timeout and sets state to stopped when mc-ready is never sent', async () => {
    const detectModule = await import('../src/transport/detect.js');
    vi.spyOn(detectModule, 'resolveTransport').mockReturnValue('message-channel');

    // This worker handles 'ready' (so waitForReady resolves) but never replies with 'mc-ready'
    // to the 'mc-init' message — the inner MC timeout should fire.
    const w = makeReadyWorker();
    w.postMessage = vi.fn((msg: unknown) => {
      // Intentionally do nothing for 'mc-init' — no 'mc-ready' reply ever comes.
    });

    const recorder = createRecorder({
      worker: {
        strategy: 'provided',
        factory: () => w as unknown as Worker,
        readyTimeoutMs: 50,
      },
    });
    currentRecorder = recorder;

    const startP = recorder.start();
    // Resolve the outer waitForReady so the MC path proceeds to await mc-ready.
    w.dispatchReady();

    await expect(startP).rejects.toMatchObject({ code: 'worker-init-timeout' });
    expect(recorder.getState()).toBe('stopped');

    // Mark as stopped so afterEach doesn't try to discard
    currentRecorder = null;
  });
});

describe('worker crash — MC transport path', () => {
  it('transitions to stopped and emits error when worker.onerror fires on MC path', async () => {
    const detectModule = await import('../src/transport/detect.js');
    vi.spyOn(detectModule, 'resolveTransport').mockReturnValue('message-channel');

    const w = makeReadyWorker();
    w.postMessage = vi.fn((msg: unknown) => {
      const m = msg as { type?: string };
      if (m?.type === 'mc-init') {
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'mc-ready' } } as MessageEvent));
      }
    });

    const recorder = await startRecorder(w);
    expect(recorder.getState()).toBe('recording');

    const errors: unknown[] = [];
    recorder.on('error', (err) => errors.push(err));

    // Simulate a worker crash by firing onerror (ErrorEvent is not available in Node, use a cast)
    w.onerror?.({ type: 'error' } as ErrorEvent);

    expect(recorder.getState()).toBe('stopped');
    expect(errors).toHaveLength(1);
    const err = errors[0];
    expect(err).toBeInstanceOf(Error);
    expect((err as { code?: string }).code).toBe('worker-crash');

    // Mark as stopped so afterEach doesn't try to discard
    currentRecorder = null;
  });
});

describe('stop() — MC drain sequence', () => {
  it('events written before stop() are present in the mc-flush payloads the worker received', async () => {
    const detectModule = await import('../src/transport/detect.js');
    vi.spyOn(detectModule, 'resolveTransport').mockReturnValue('message-channel');

    // Capture every mc-flush message the worker receives
    const flushMessages: Array<{ buf: ArrayBuffer; byteLength: number; sendIdx: number }> = [];

    const w = makeReadyWorker();
    w.postMessage = vi.fn((msg: unknown, _transfer?: unknown) => {
      const m = msg as { type?: string; buf?: ArrayBuffer; byteLength?: number; sendIdx?: number };
      if (m?.type === 'mc-init') {
        // Reply mc-ready asynchronously so start() can resolve
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'mc-ready' } } as MessageEvent));
      }
      if (m?.type === 'mc-flush' && m.buf !== undefined && m.byteLength !== undefined && m.sendIdx !== undefined) {
        // Record a copy of the payload (buf is "transferred" — copy before it becomes detached)
        flushMessages.push({
          buf: m.buf.slice(0),
          byteLength: m.byteLength,
          sendIdx: m.sendIdx,
        });
        // Reply mc-flush-ack so the permanent onmessage handler can return the buffer.
        // This runs as a microtask — during the setTimeout(0) yield in stop()'s drain sequence
        // the ack can arrive in time for the second flushTick to reuse the buffer.
        const sendIdx = m.sendIdx;
        const returnedBuf = m.buf;
        Promise.resolve().then(() =>
          w.onmessage?.({ data: { type: 'mc-flush-ack', sendIdx, buf: returnedBuf } } as MessageEvent),
        );
      }
      if (m?.type === 'stop') {
        // Reply worker-stopped so stop() can resolve
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent));
      }
    });

    const recorder = await startRecorder(w);

    // Write two events before stop — they batch in mcBuffer without triggering an auto-flush
    const ev1: PointerEvent_ = { type: 'pointer', kind: 'pointerdown', targetNodeId: 1, x: 10, y: 20, retargeted: false, ts: 100 };
    const ev2: PointerEvent_ = { type: 'pointer', kind: 'pointerup',   targetNodeId: 2, x: 30, y: 40, retargeted: false, ts: 200 };
    recorder.writeEvent(encode(ev1));
    recorder.writeEvent(encode(ev2));

    // stop() runs the drain: flushTick → yield → flushTick → send 'stop' → await worker-stopped
    await recorder.stop();

    // At least one mc-flush must have been sent (the first drain flush)
    expect(flushMessages.length).toBeGreaterThanOrEqual(1);

    // Concatenate all flushed payloads and decode — every event written before stop must appear
    const totalBytes = flushMessages.reduce((sum, f) => sum + f.byteLength, 0);
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const f of flushMessages) {
      combined.set(new Uint8Array(f.buf, 0, f.byteLength), offset);
      offset += f.byteLength;
    }

    const decoded = decodeChunk(combined);
    expect(decoded).toHaveLength(2);
    expect(decoded[0]).toEqual(ev1);
    expect(decoded[1]).toEqual(ev2);

    // Recorder should have transitioned to stopped
    expect(recorder.getState()).toBe('stopped');
    // Mark as stopped so afterEach doesn't try to discard
    currentRecorder = null;
  });

  it('sends TWO mc-flush messages when the first buffer was in-flight at stop time', async () => {
    const detectModule = await import('../src/transport/detect.js');
    vi.spyOn(detectModule, 'resolveTransport').mockReturnValue('message-channel');

    const flushMessages: Array<{ buf: ArrayBuffer; byteLength: number; sendIdx: number }> = [];

    const w = makeReadyWorker();
    w.postMessage = vi.fn((msg: unknown, _transfer?: unknown) => {
      const m = msg as { type?: string; buf?: ArrayBuffer; byteLength?: number; sendIdx?: number };
      if (m?.type === 'mc-init') {
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'mc-ready' } } as MessageEvent));
      }
      if (m?.type === 'mc-flush' && m.buf !== undefined && m.byteLength !== undefined && m.sendIdx !== undefined) {
        flushMessages.push({ buf: m.buf.slice(0), byteLength: m.byteLength, sendIdx: m.sendIdx });
        // Return the buffer via mc-flush-ack so the permanent onmessage handler can reclaim it.
        // The ack is delivered as a microtask — it will be processed during the setTimeout(0)
        // yield inside stop()'s drain sequence, returning the buffer before the second flushTick.
        const sendIdx = m.sendIdx;
        const returnedBuf = m.buf;
        Promise.resolve().then(() =>
          w.onmessage?.({ data: { type: 'mc-flush-ack', sendIdx, buf: returnedBuf } } as MessageEvent),
        );
      }
      if (m?.type === 'stop') {
        Promise.resolve().then(() => w.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent));
      }
    });

    // Use fake timers from the start so that the mcFlushTimer (setInterval at 100 ms inside
    // start()) is captured by Vitest's timer mock and can be advanced on demand.
    vi.useFakeTimers();

    const recorder = await startRecorder(w);

    const ev1: PointerEvent_ = { type: 'pointer', kind: 'pointerdown', targetNodeId: 1, x: 10, y: 20, retargeted: false, ts: 100 };
    const ev2: PointerEvent_ = { type: 'pointer', kind: 'pointerup',   targetNodeId: 2, x: 30, y: 40, retargeted: false, ts: 200 };

    // Write ev1 to buffer 0 — no auto-flush yet (23 bytes << 75% of 256 000-byte default buffer).
    recorder.writeEvent(encode(ev1));

    // Advance 100 ms: the periodic mcFlushTimer fires, sending buffer 0 in-flight (flush #1).
    await vi.advanceTimersByTimeAsync(100);

    // Write ev2 — buffer 0 is in-flight (no ack yet), so ev2 lands in buffer 1.
    recorder.writeEvent(encode(ev2));

    // stop() drain:
    //   1. flushTick() — flushes buffer 1 → flush #2
    //   2. await setTimeout(0) — yields; the mc-flush-ack microtask runs and returns buffer 0
    //   3. flushTick() — buffer 1 is now empty → no-op
    // We advance timers to let the setTimeout(0) inside stop() resolve.
    const stopP = recorder.stop();
    await vi.advanceTimersByTimeAsync(0);   // resolves the setTimeout(0) drain yield
    await stopP;

    // Two mc-flush messages: one from the periodic flush (#1) and one from the stop drain (#2).
    expect(flushMessages.length).toBeGreaterThanOrEqual(2);

    // All events must survive across both flushes.
    const totalBytes = flushMessages.reduce((sum, f) => sum + f.byteLength, 0);
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const f of flushMessages) {
      combined.set(new Uint8Array(f.buf, 0, f.byteLength), offset);
      offset += f.byteLength;
    }

    const decoded = decodeChunk(combined);
    expect(decoded).toHaveLength(2);
    expect(decoded[0]).toEqual(ev1);
    expect(decoded[1]).toEqual(ev2);

    expect(recorder.getState()).toBe('stopped');
    currentRecorder = null;
  });
});
