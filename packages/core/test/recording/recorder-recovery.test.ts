import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createRecorder } from '../../src/recorder.js';
import type { Recorder, LogEvent } from '../../src/recorder.js';
import { openDB, writeChunk, readSessionChunks, getLastChunkIndex, getSession } from '../../src/storage/idb.js';
import { encode } from '../../src/transport/codec.js';
import { PAYLOAD_OFFSET } from '../../src/transport/sab-constants.js';
import type { PointerEvent_ } from '../../src/recording/events.js';

// Force real recorder (not no-op SSR stub)
vi.mock('../../src/no-op-recorder.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/no-op-recorder.js')>();
  return { ...mod, isSSR: () => false };
});

const pointerEvent: PointerEvent_ = {
  type: 'pointer', kind: 'pointerdown', targetNodeId: 7, x: 0, y: 0, retargeted: false, ts: 200,
};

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
  // Override postMessage to auto-reply to MC protocol messages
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

// Force MC path — Node.js has SharedArrayBuffer without cross-origin isolation restrictions,
// so resolveTransport() would otherwise return 'sab' and start the heartbeat monitor. The
// heartbeat monitor times out against the mock worker (which doesn't respond to heartbeats),
// causing all tests to hang for 60–130 s. Stubbing SharedArrayBuffer to undefined makes
// resolveTransport()'s try/catch return 'message-channel' instead.
//
// Fresh IDB per test — the recorder's _dbPromise opens a persistent connection at construction
// time that is never explicitly closed. vi.unstubAllGlobals() abandons that connection on the
// per-test IDBFactory instance, so deleteDatabase on the restored global never blocks.
beforeEach(() => {
  vi.stubGlobal('SharedArrayBuffer', undefined);
  vi.stubGlobal('indexedDB', new IDBFactory());
  localStorage.clear();
});

afterEach(async () => {
  if (currentRecorder && currentRecorder.getState() === 'recording') {
    // Use discard() not stop(): stop() sends a message and waits up to stopTimeoutMs (5 s)
    // for the mock worker to signal completion — it never does on the SAB path. discard()
    // terminates the worker immediately, which is correct cleanup semantics for a test.
    await currentRecorder.discard().catch(() => {});
  }
  currentRecorder = null;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('reel');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
});

describe('recovery scan — fast path (no markers)', () => {
  it('does not call openDB when no sr-recovery markers exist', async () => {
    // createRecorder() calls openDB() synchronously for _dbPromise at construction time.
    // The spy must be installed AFTER construction so it only captures calls made during
    // start() — specifically the recovery scan and pruning paths.
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });
    currentRecorder = recorder;

    const idbModule = await import('../../src/storage/idb.js');
    const openDbSpy = vi.spyOn(idbModule, 'openDB');

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    // No markers → the scan's `if (recoveryKeys.length > 0)` block is skipped entirely.
    // openDB must not have been called by the recovery path.
    expect(openDbSpy).not.toHaveBeenCalled();
    openDbSpy.mockRestore();
  });
});

describe('recovery scan — marker present', () => {
  it('parses marker, writes chunk to IDB, removes marker from localStorage', async () => {
    // Seed a recovery marker
    const sessionId = 'recovered-session-1';
    const marker = JSON.stringify({ sessionId, startedAt: Date.now() - 5000, url: 'https://example.com', interruptedAt: Date.now(), events: [pointerEvent] });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const w = makeReadyWorker();
    await startRecorder(w);

    // Marker must be removed
    expect(localStorage.getItem(`sr-recovery-${sessionId}`)).toBeNull();

    // Chunk must be written to IDB
    const db = await openDB();
    const chunks = await readSessionChunks(db, sessionId);
    db.close();
    expect(chunks).toHaveLength(1);

    // Chunk content must be the payload slice of the re-encoded event
    const expected = encode(pointerEvent).subarray(PAYLOAD_OFFSET);
    expect(Array.from(chunks[0]!)).toEqual(Array.from(expected));
  });

  it('writes recovery chunk after existing chunks (nextIndex = lastIndex + 1)', async () => {
    const sessionId = 'recovered-session-2';

    // Pre-seed IDB with two chunks (simulating worker flush before crash)
    const db = await openDB();
    await writeChunk(db, sessionId, 0, new Uint8Array([0xaa]));
    await writeChunk(db, sessionId, 1, new Uint8Array([0xbb]));
    db.close();

    const marker = JSON.stringify({ sessionId, startedAt: Date.now() - 5000, url: 'https://example.com', interruptedAt: Date.now(), events: [pointerEvent] });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const w = makeReadyWorker();
    await startRecorder(w);

    const db2 = await openDB();
    const lastIndex = await getLastChunkIndex(db2, sessionId);
    db2.close();
    expect(lastIndex).toBe(2); // chunk 2 = recovery chunk appended after 0 and 1
  });

  it('writes a session record to IDB when startedAt and url are present in marker', async () => {
    const sessionId = 'session-with-header';
    const startedAt = Date.now() - 10000;
    const marker = JSON.stringify({ sessionId, startedAt, url: 'https://example.com', interruptedAt: Date.now(), events: [pointerEvent] });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const w = makeReadyWorker();
    await startRecorder(w);

    // Session record should be in IDB
    const db = await openDB();
    const sessions = await new Promise<unknown[]>((resolve) => {
      const tx = db.transaction('sessions', 'readonly');
      const req = tx.objectStore('sessions').getAll();
      req.onsuccess = () => resolve(req.result as unknown[]);
    });
    db.close();

    const record = (sessions as Array<{ sessionId: string; startedAt: number }>).find(s => s.sessionId === sessionId);
    expect(record).toBeDefined();
    expect(record!.startedAt).toBe(startedAt);
  });
});

describe('recovery scan — corrupted marker', () => {
  it('removes corrupted JSON marker and skips it without throwing', async () => {
    localStorage.setItem('sr-recovery-bad-sess', 'not-valid-json{{');

    const w = makeReadyWorker();
    await expect(startRecorder(w)).resolves.toMatchObject({ start: expect.any(Function) });

    expect(localStorage.getItem('sr-recovery-bad-sess')).toBeNull();
  });
});

describe('recovery scan — openDB failure', () => {
  it('leaves marker in localStorage when openDB fails (retry on next start)', async () => {
    const sessionId = 'retry-session';
    const marker = JSON.stringify({ sessionId, startedAt: Date.now() - 5000, url: 'https://example.com', interruptedAt: Date.now(), events: [pointerEvent] });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    // createRecorder() calls openDB() synchronously for _dbPromise. The mock must be installed
    // AFTER construction so mockRejectedValueOnce targets the recovery scan's openDB() call
    // inside start(), not the _dbPromise initialization.
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });
    currentRecorder = recorder;

    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB unavailable'));

    const startP = recorder.start();
    w.dispatchReady();
    await startP;

    // Marker must still be present — openDB failed so the recovery block exited early
    expect(localStorage.getItem(`sr-recovery-${sessionId}`)).toBe(marker);
  });
});

describe('recovery scan — multiple markers', () => {
  it('processes multiple markers independently, each written to their own sessionId', async () => {
    const sessA = 'multi-session-a';
    const sessB = 'multi-session-b';
    localStorage.setItem(`sr-recovery-${sessA}`, JSON.stringify({ sessionId: sessA, startedAt: Date.now() - 5000, url: 'https://example.com', interruptedAt: Date.now(), events: [pointerEvent] }));
    localStorage.setItem(`sr-recovery-${sessB}`, JSON.stringify({ sessionId: sessB, startedAt: Date.now() - 5000, url: 'https://example.com', interruptedAt: Date.now(), events: [pointerEvent] }));

    const w = makeReadyWorker();
    await startRecorder(w);

    expect(localStorage.getItem(`sr-recovery-${sessA}`)).toBeNull();
    expect(localStorage.getItem(`sr-recovery-${sessB}`)).toBeNull();

    const db = await openDB();
    const chunksA = await readSessionChunks(db, sessA);
    const chunksB = await readSessionChunks(db, sessB);
    db.close();

    expect(chunksA).toHaveLength(1);
    expect(chunksB).toHaveLength(1);
  });
});

describe('recovery scan — transport path independence', () => {
  it('runs on MC transport (message-channel) path', async () => {
    // MC path is already forced by the beforeEach SharedArrayBuffer stub. This spy makes
    // the intent explicit and documents that the recovery scan is path-independent.
    const detectModule = await import('../../src/transport/detect.js');
    const transportSpy = vi.spyOn(detectModule, 'resolveTransport').mockReturnValue('message-channel');

    const sessionId = 'mc-transport-session';
    const marker = JSON.stringify({ sessionId, startedAt: Date.now() - 5000, url: 'https://example.com', interruptedAt: Date.now(), events: [pointerEvent] });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const w = makeReadyWorker();
    await startRecorder(w);

    // Marker removed and chunk written — scan ran on MC path
    expect(localStorage.getItem(`sr-recovery-${sessionId}`)).toBeNull();
    const db = await openDB();
    const chunks = await readSessionChunks(db, sessionId);
    db.close();
    expect(chunks).toHaveLength(1);

    transportSpy.mockRestore();
  });
  // The recovery scan runs after transport selection in recorder.ts, so it executes on
  // both paths. The SAB path is not exercised here because the heartbeat monitor would
  // time out against the mock worker — that path requires a full worker implementation.
});

describe('recovery scan — locked-down removeItem', () => {
  it('start() resolves even when localStorage.removeItem throws', async () => {
    localStorage.setItem('sr-recovery-locked-sess', JSON.stringify({
      sessionId: 'locked-sess', startedAt: Date.now() - 1000, url: 'https://example.com',
      interruptedAt: Date.now(), events: [pointerEvent],
    }));

    vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => {
      throw new DOMException('SecurityError');
    });

    const w = makeReadyWorker();
    await expect(startRecorder(w)).resolves.toMatchObject({ start: expect.any(Function) });
  });
});

describe('recovery scan — metadata written to IDB', () => {
  it('writes recoveredMetadata to IDB session record when present in marker', async () => {
    const sessionId = 'meta-recovery-sess';
    const marker = JSON.stringify({
      sessionId, startedAt: Date.now() - 5000, url: 'https://example.com',
      interruptedAt: Date.now(), events: [pointerEvent],
      metadata: { env: 'prod', build: '1.2.3' },
    });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const w = makeReadyWorker();
    await startRecorder(w);

    const db = await openDB();
    const session = await (await import('../../src/storage/idb.js')).getSession(db, sessionId);
    db.close();

    expect(session?.metadata).toEqual({ env: 'prod', build: '1.2.3' });
    expect(localStorage.getItem(`sr-recovery-${sessionId}`)).toBeNull();
  });

  it('does not call updateSessionMetadata when metadata field is absent from marker', async () => {
    const sessionId = 'no-meta-recovery-sess';
    const marker = JSON.stringify({
      sessionId, startedAt: Date.now() - 5000, url: 'https://example.com',
      interruptedAt: Date.now(), events: [pointerEvent],
    });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const idbModule = await import('../../src/storage/idb.js');
    const updateSpy = vi.spyOn(idbModule, 'updateSessionMetadata');

    const w = makeReadyWorker();
    await startRecorder(w);

    expect(updateSpy).not.toHaveBeenCalled();
    updateSpy.mockRestore();
  });

  it('does not call updateSessionMetadata when metadata is an empty object', async () => {
    const sessionId = 'empty-meta-sess';
    const marker = JSON.stringify({
      sessionId, startedAt: Date.now() - 5000, url: 'https://example.com',
      interruptedAt: Date.now(), events: [pointerEvent],
      metadata: {},
    });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const idbModule = await import('../../src/storage/idb.js');
    const updateSpy = vi.spyOn(idbModule, 'updateSessionMetadata');

    const w = makeReadyWorker();
    await startRecorder(w);

    expect(updateSpy).not.toHaveBeenCalled();
    updateSpy.mockRestore();
  });
});

describe('recovery scan — nested try-catch + log sites', () => {
  it('emits recovery-scan log on successful recovery', async () => {
    const sessionId = 'log-recovery-sess';
    const marker = JSON.stringify({
      sessionId, startedAt: Date.now() - 5000, url: 'https://example.com',
      interruptedAt: Date.now(), events: [pointerEvent],
    });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const logs: LogEvent[] = [];
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      logLevel: 'debug',
    });
    currentRecorder = recorder;
    recorder.on('log', e => logs.push(e));
    const p = recorder.start();
    w.dispatchReady();
    await p;

    expect(logs.find(l => l.type === 'recovery-scan')).toMatchObject({
      level: 'info',
      type: 'recovery-scan',
      context: { recoveredSessionId: sessionId },
    });
  });

  it('leaves marker in localStorage and emits recovery-idb-failed when IDB write fails', async () => {
    const sessionId = 'idb-fail-recovery-sess';
    const marker = JSON.stringify({
      sessionId, startedAt: Date.now() - 5000, url: 'https://example.com',
      interruptedAt: Date.now(), events: [pointerEvent],
    });
    localStorage.setItem(`sr-recovery-${sessionId}`, marker);

    const idbModule = await import('../../src/storage/idb.js');
    vi.spyOn(idbModule, 'writeChunk').mockRejectedValueOnce(new Error('IDB write failed'));

    const logs: LogEvent[] = [];
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });
    currentRecorder = recorder;
    recorder.on('log', e => logs.push(e));
    const p = recorder.start();
    w.dispatchReady();
    await p;

    // Marker must still be present — IDB failed so it retries on next start
    expect(localStorage.getItem(`sr-recovery-${sessionId}`)).toBe(marker);
    expect(logs.find(l => l.type === 'recovery-idb-failed')).toMatchObject({
      level: 'warn',
      type: 'recovery-idb-failed',
    });
  });

  it('removes corrupted JSON marker silently (no recovery-idb-failed log)', async () => {
    localStorage.setItem('sr-recovery-corrupt', 'not-valid-json{{');

    const logs: LogEvent[] = [];
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    });
    currentRecorder = recorder;
    recorder.on('log', e => logs.push(e));
    const p = recorder.start();
    w.dispatchReady();
    await p;

    expect(localStorage.getItem('sr-recovery-corrupt')).toBeNull();
    expect(logs.find(l => l.type === 'recovery-idb-failed')).toBeUndefined();
  });
});
