import { resolveTransport } from './transport/detect.js';
import { createSABViews, writeSlot } from './transport/sab.js';
import { createSlabViews } from './transport/slab.js';
import { createMCBuffer, type MCBuffer } from './transport/mc.js';
import { spawnWorker, type WorkerStrategy, type SpawnResult } from './lifecycle/spawner.js';
import { initiateStop } from './lifecycle/stop-protocol.js';
import { createHeartbeatMonitor, type HeartbeatMonitor, type CrashReason } from './lifecycle/crash-recovery.js';
import { createDispatcher, createMCDispatcher, removeDispatcher, type Dispatcher } from './dispatcher.js';
import {
  HEADER_BYTE_SIZE, SLOT_SIZE,
  SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY,
  PAYLOAD_OFFSET, HEARTBEAT_TS,
} from './transport/sab-constants.js';
import { RecorderError, ReelError } from './errors.js';
import { assertTransition, type RecorderState } from './state-machine.js';
import { resolveConfig } from './config/resolve.js';
import { isSSR, NoOpRecorder } from './no-op-recorder.js';
import type { SessionRecorderConfigInput, SessionRecorderConfig } from './config/types.js';
import { installRecording, uninstallRecording } from './recording/index.js';
import { installCanvas2D, uninstallCanvas2D, teardownCanvas2D, updateCanvasBlobWorker } from './recording/canvas/index.js';
import { nodeRegistry } from './recording/node-registry.js';
import { ShadowBuffer } from './recording/shadow-buffer.js';
import { UnloadHandler } from './recording/unload-handler.js';
import { MCLifecycleHandler } from './recording/mc-lifecycle.js';
import { encode } from './transport/codec.js';
import { openDB, getLastChunkIndex, writeChunk, upsertSession, deleteSession, finalizeSession, deleteExpiredSessions, getSession, readSessionChunks, setShareUrl, updateSessionMetadata } from './storage/idb.js';
import {
  assembleReelFile, uploadReelFile, UploadError,
  type UploadResult,
} from '@reel/session';
import type { RecordingEvent, CustomEvent_ } from './recording/events.js';

export type { RecorderState };

export interface RecorderStats {
  state: RecorderState;
  sessionId: string | null;
  startTs: number | null;
  startAt: number | null;
  durationMs: number;
  eventCount: number;
  eventCountByType: Record<string, number>;
  workerStatus: 'alive' | 'dead' | 'unknown';
  /**
   * Main-thread performance.now() recorded when the worker last updated its heartbeat.
   * Use `performance.now() - workerLastHeartbeatTs` to compute staleness.
   * Null if not in the recording state or no heartbeat change has been observed yet.
   */
  workerLastHeartbeatTs: number | null;
  storageQuotaUsed: number | null;
  storageQuotaTotal: number | null;
  storageQuotaCheckedAt: number | null;
}

export interface Recorder {
  start(): Promise<void>;
  stop(): Promise<void>;
  discard(): Promise<void>;
  getState(): RecorderState;
  writeEvent(data: Uint8Array): boolean;
  addMetadata(key: string, value: unknown): this;
  setLogLevel(level: 'debug' | 'info' | 'warn' | 'error'): void;
  track(name: string, data?: unknown): void;
  exportSession(sessionId: string): Promise<Uint8Array>;
  uploadSession(sessionId: string): Promise<UploadResult>;
  on(event: 'upload-error', handler: (payload: UploadErrorEvent) => void): this;
  on(event: 'stats', handler: (stats: RecorderStats) => void): this;
  on(event: 'start', handler: (payload: { id: string; startTs: number; startAt: number }) => void): this;
  on(event: 'log', handler: (entry: LogEvent) => void): this;
  on(event: string, handler: (...args: unknown[]) => void): this;
  off(event: 'stats', handler: (stats: RecorderStats) => void): this;
  off(event: 'start', handler: (payload: { id: string; startTs: number; startAt: number }) => void): this;
  off(event: 'log', handler: (entry: LogEvent) => void): this;
  off(event: string, handler: (...args: unknown[]) => void): this;
  getStats(): RecorderStats;
}

export interface UploadErrorEvent {
  code:      'upload-failed' | 'invalid-url' | 'insecure-url' | 'assembly-failed' | 'share-url-storage-failed';
  attempts?: number;
  status?:   number;
  cause?:    unknown;
}

export interface LogEvent {
  level: 'debug' | 'info' | 'warn' | 'error';
  type: string;
  message: string;
  context?: Record<string, unknown>;
  ts: number;
}

const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 } as const;

export function createRecorder(config: SessionRecorderConfigInput = {}): Recorder {
  if (isSSR()) return new NoOpRecorder() as unknown as Recorder;

  const cfg = resolveConfig(config);

  // _dbPromise: lazily-opened IDB connection, created at construction and reused.
  // Resolves to null if openDB() fails (storage unavailable).
  const IDB_OPEN_TIMEOUT_MS = 5_000;
  const _dbPromise: Promise<IDBDatabase | null> = Promise.race([
    openDB(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('IDB open timeout')), IDB_OPEN_TIMEOUT_MS),
    ),
  ]).catch((err) => {
    if (err instanceof Error && err.message === 'IDB open timeout') {
      log('warn', 'idb-timeout', 'IDB open timed out after 5 s');
    }
    return null;
  });
  const _uploadController = new AbortController();
  const uploading = new Set<string>();        // all in-flight uploads (manual + auto)

  const transport = resolveTransport();

  let state: RecorderState = 'idle';
  let dispatcher: Dispatcher | null = null;
  let spawnResult: SpawnResult | null = null;
  let header: Int32Array | null = null;
  let slots: Uint8Array | null = null;
  let sab: SharedArrayBuffer | null = null;
  let sab2: SharedArrayBuffer | null = null;
  let slabHeader: Int32Array | null = null;
  let slabData: Uint8Array | null = null;
  let mcBuffer: MCBuffer | null = null;
  let mcFlushTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatMonitor: HeartbeatMonitor | null = null;
  let startPromise: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let discardPromise: Promise<void> | null = null;
  let shadowBuffer: ShadowBuffer | null = null;
  let unloadHandler: UnloadHandler | null = null;
  let mcLifecycleHandler: MCLifecycleHandler | null = null;
  let isRespawning = false;
  let statsTimer: ReturnType<typeof setInterval> | null = null;
  let respawnCount = 0;
  let eventCount = 0;
  let eventCountByType: Record<string, number> = {};
  let perfStartTs: number | null = null;
  let sessionId: string | null = null;
  let startedAt: number | null = null;
  let recordingUrl: string | null = null;
  let stoppedAt: number | null = null;
  let storageQuotaUsed: number | null = null;
  let storageQuotaTotal: number | null = null;
  let storageQuotaCheckedAt: number | null = null;
  let quotaTimer: ReturnType<typeof setInterval> | null = null;
  const metadata: Record<string, unknown> = {};

  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  function emit(event: string, ...args: unknown[]): void {
    listeners.get(event)?.forEach(h => h(...args));
  }

  function log(
    level: 'debug' | 'info' | 'warn' | 'error',
    type: string,
    message: string,
    context?: Record<string, unknown>,
  ): void {
    const threshold = LOG_LEVELS[cfg.logLevel] ?? LOG_LEVELS.warn;
    if (LOG_LEVELS[level] < threshold) return;
    emit('log', { level, type, message, ...(context ? { context } : {}), ts: performance.now() } satisfies LogEvent);
  }

  function buildStrategy(): WorkerStrategy {
    const s = cfg.worker.strategy;
    if (s === 'external') return { strategy: 'external', url: cfg.worker.url! };
    if (s === 'provided') {
      if (cfg.worker.factory) return { strategy: 'provided', factory: cfg.worker.factory };
      if (cfg.worker.worker) return { strategy: 'provided', worker: cfg.worker.worker };
      throw new RecorderError('invalid-config', { field: 'worker' });
    }
    return { strategy: 'inline-blob' };
  }

  function waitForReady(worker: Worker): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate();
        state = 'stopped';
        reject(new RecorderError('worker-init-timeout', { recoverable: false }));
      }, cfg.worker.readyTimeoutMs);

      const prev = worker.onmessage;
      worker.onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'ready') {
          clearTimeout(timer);
          worker.onmessage = prev;
          resolve();
        } else {
          prev?.call(worker, event);
        }
      };
    });
  }

  async function handleCrash(reason: CrashReason, crashedWorker: Worker): Promise<void> {
    if (state !== 'recording') return;
    if (isRespawning) return;

    // MC transport has no crash recovery — clean up and surface the error.
    if (transport === 'message-channel') {
      state = 'stopped';
      if (mcFlushTimer !== null) { clearInterval(mcFlushTimer); mcFlushTimer = null; }
      dispatcher && removeDispatcher(dispatcher);
      crashedWorker.terminate();
      _uploadController.abort(new RecorderError('worker-crash', { reason, respawnCount }));
      log('error', 'worker-crash', 'Worker crashed (MC transport — no recovery)', { reason, respawnCount });
      emit('error', new RecorderError('worker-crash', { reason, respawnCount }));
      return;
    }

    isRespawning = true;

    if (respawnCount >= cfg.worker.maxRespawns) {
      isRespawning = false;
      state = 'stopped';
      dispatcher && removeDispatcher(dispatcher);
      _uploadController.abort(new RecorderError('worker-crash', { reason, respawnCount }));
      log('error', 'worker-crash', 'Worker crashed; max respawns reached', { reason, respawnCount });
      emit('error', new RecorderError('worker-crash', { reason, respawnCount }));
      return;
    }
    respawnCount++;
    log('warn', 'worker-respawn', 'Respawning worker after crash', { respawnCount });
    emit('error', new RecorderError('worker-crash', { reason, respawnCount }));

    heartbeatMonitor?.stop();
    crashedWorker.terminate();

    if (!spawnResult?.canRespawn) {
      state = 'stopped';
      dispatcher && removeDispatcher(dispatcher);
      isRespawning = false;
      return;
    }

    const newWorker = spawnResult.respawn();
    spawnResult = { ...spawnResult, worker: newWorker };
    unloadHandler?.updateWorker(newWorker); // keep UnloadHandler's flush signal pointed at live worker
    newWorker.onerror = () => handleCrash('worker-error', newWorker);

    try {
      await waitForReady(newWorker);
    } catch {
      state = 'stopped';
      dispatcher && removeDispatcher(dispatcher);
      isRespawning = false;
      return;
    }

    if (transport === 'sab' && sab !== null && sab2 !== null) {
      newWorker.postMessage({ type: 'init', sab, sab2, capacity: cfg.eventQueue.capacity, sessionId: sessionId!, startedAt: startedAt!, url: recordingUrl!, heartbeatIntervalMs: cfg.worker.heartbeatIntervalMs });
    }

    if (typeof HTMLCanvasElement !== 'undefined' && cfg.canvas.enabled) {
      updateCanvasBlobWorker(newWorker);
    }

    heartbeatMonitor = createHeartbeatMonitor(header!, {
      heartbeatIntervalMs: cfg.worker.heartbeatIntervalMs,
      heartbeatTimeoutMs: cfg.worker.heartbeatTimeoutMs,
      onCrash: (r) => handleCrash(r, newWorker),
    });
    heartbeatMonitor.start();
    isRespawning = false;

    // Emit a recording-gap marker so the player can annotate the timeline and
    // consumers can detect that a gap occurred in the event stream.
    if (dispatcher) {
      dispatcher.record({ type: 'recording-gap', reason: 'worker-crash', ts: performance.now() });
    }
  }

  function start(): Promise<void> {
    if (state === 'stopped' || state === 'discarded') {
      return Promise.reject(new RecorderError('recorder-terminated', { state }));
    }
    if (state === 'starting') return startPromise!;
    assertTransition(state, 'starting');
    state = 'starting';

    startPromise = (async () => {
      const strategy = buildStrategy();
      spawnResult = spawnWorker(strategy);
      const worker = spawnResult.worker;
      worker.onerror = () => handleCrash('worker-error', worker);

      try {
        await waitForReady(worker);
      } catch (err) {
        dispatcher && removeDispatcher(dispatcher);
        startPromise = null;
        throw err;
      }

      sessionId = crypto.randomUUID();
      startedAt = Date.now();
      perfStartTs = performance.now();
      recordingUrl = (typeof location !== 'undefined' ? location.href : '') || 'unknown';

      if (transport === 'sab') {
        sab  = new SharedArrayBuffer(HEADER_BYTE_SIZE + cfg.eventQueue.capacity * SLOT_SIZE);
        sab2 = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
        const views = createSABViews(sab, cfg.eventQueue.capacity);
        header = views.header;
        slots  = views.slots;
        const slabViews = createSlabViews(sab2);
        slabHeader = slabViews.slabHeader;
        slabData   = slabViews.slabData;

        // Create dispatcher now that SAB views are ready — events flow into the ring buffer
        dispatcher = createDispatcher(
          header, slots, cfg.eventQueue.capacity,
          slabHeader, slabData,
          cfg.eventQueue.onOverflow,
          (event) => {
            eventCountByType[event.type] = (eventCountByType[event.type] ?? 0) + 1;
            eventCount++;
          },
        );

        worker.postMessage({ type: 'init', sab, sab2, capacity: cfg.eventQueue.capacity, sessionId, startedAt, url: recordingUrl, heartbeatIntervalMs: cfg.worker.heartbeatIntervalMs });

        heartbeatMonitor = createHeartbeatMonitor(header, {
          heartbeatIntervalMs: cfg.worker.heartbeatIntervalMs,
          heartbeatTimeoutMs: cfg.worker.heartbeatTimeoutMs,
          onCrash: (r) => handleCrash(r, worker),
        });
        heartbeatMonitor.start();
      } else {
        // MC path: no SharedArrayBuffer features — ShadowBuffer, UnloadHandler, and crash detection are SAB-only.
        // Main thread owns MCBuffer and keeps both buffers.
        // onFlush transfers the filled buffer to the worker; worker returns it via mc-flush-ack.
        mcBuffer = createMCBuffer({
          batchSizeBytes: cfg.mc.batchSizeBytes,
          onFlush: (buf, byteLength, sendIdx) => {
            worker.postMessage({ type: 'mc-flush', buf, byteLength, sendIdx }, [buf]);
          },
          onOverflow: () => {}, // intentional silent drop — matches SAB overflow behaviour; no recovery path on MC
        });

        // Wait for mc-ready before proceeding (worker creates EventStore).
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            worker.terminate();
            state = 'stopped';
            reject(new RecorderError('worker-init-timeout', { recoverable: false }));
          }, cfg.worker.readyTimeoutMs);

          worker.onmessage = (event: MessageEvent) => {
            if (event.data?.type === 'mc-ready') {
              clearTimeout(timer);
              resolve();
            }
          };

          // Session metadata only — main thread keeps MCBuffer buffers; no transfer at init.
          worker.postMessage({ type: 'mc-init', sessionId, startedAt, url: recordingUrl });
        });

        // Wire permanent mc-flush-ack handler: worker returns the filled buffer back.
        worker.onmessage = (event: MessageEvent) => {
          const d = event.data as { type?: string; sendIdx?: number; buf?: ArrayBuffer };
          if (d?.type === 'mc-flush-ack' && mcBuffer && d.sendIdx !== undefined && d.buf !== undefined) {
            mcBuffer.returnBuffer(d.sendIdx, d.buf);
          }
        };

        // Create MC dispatcher — DOM events flow through this.
        dispatcher = createMCDispatcher(mcBuffer, (event) => {
          eventCountByType[event.type] = (eventCountByType[event.type] ?? 0) + 1;
          eventCount++;
        });

        // Periodic flush to ensure events reach IDB even when batch stays below threshold.
        mcFlushTimer = setInterval(() => mcBuffer?.flushTick(), 100);

        if (typeof document !== 'undefined') {
          mcLifecycleHandler = new MCLifecycleHandler();
          mcLifecycleHandler.install(mcBuffer);
        }
      }

      // ── Recovery scan (runs on both SAB and MC paths) ────────────────────
      let recoveryKeys: string[];
      try {
        recoveryKeys = Object.keys(localStorage).filter(k => k.startsWith('sr-recovery-'));
      } catch {
        recoveryKeys = []; // localStorage unavailable (Safari private mode)
      }

      if (recoveryKeys.length > 0) {
        const recoveryDb = await openDB().catch(() => null);
        if (recoveryDb !== null) {
          try {
            for (const key of recoveryKeys) {
              let raw: string | null = null;
              try { raw = localStorage.getItem(key); } catch { /* unavailable */ }
              if (!raw) {
                try { localStorage.removeItem(key); } catch {}
                continue;
              }

              // Outer: parse JSON — corrupted markers are unrecoverable; remove and skip
              let recoveredSessionId: string;
              let recoveredStartedAt: number;
              let recoveredUrl: string;
              let events: RecordingEvent[];
              let recoveredMetadata: Record<string, unknown> | undefined;
              try {
                ({
                  sessionId: recoveredSessionId,
                  startedAt: recoveredStartedAt,
                  url: recoveredUrl,
                  events,
                  metadata: recoveredMetadata,
                } = JSON.parse(raw) as {
                  sessionId: string;
                  startedAt: number;
                  url: string;
                  events: RecordingEvent[];
                  metadata?: Record<string, unknown>;
                });
              } catch {
                // Corrupted JSON — marker is unrecoverable; remove it
                try { localStorage.removeItem(key); } catch {}
                continue;
              }

              // Inner: IDB writes — keep marker on failure so next start() retries
              try {
                const lastIndex = await getLastChunkIndex(recoveryDb, recoveredSessionId);
                const nextIndex = lastIndex + 1;
                const payloads = events.map(e => encode(e).subarray(PAYLOAD_OFFSET));
                const byteLength = payloads.reduce((n, p) => n + p.byteLength, 0);
                const data = new Uint8Array(byteLength);
                let offset = 0;
                for (const p of payloads) { data.set(p, offset); offset += p.byteLength; }
                await writeChunk(recoveryDb, recoveredSessionId, nextIndex, data);
                if (typeof recoveredStartedAt === 'number') {
                  // stoppedAt is set to Date.now() at recovery time — the page unloaded so
                  // the session is permanently stopped; this allows exportSession() to work.
                  await upsertSession(recoveryDb, { sessionId: recoveredSessionId, startedAt: recoveredStartedAt, url: recoveredUrl ?? '', stoppedAt: Date.now() }).catch(() => {});
                }
                if (
                  recoveredMetadata &&
                  typeof recoveredMetadata === 'object' &&
                  !Array.isArray(recoveredMetadata) &&
                  Object.keys(recoveredMetadata).length > 0
                ) {
                  await updateSessionMetadata(recoveryDb, recoveredSessionId, recoveredMetadata).catch(() => {});
                }
                log('info', 'recovery-scan', 'Recovered session from localStorage marker', { recoveredSessionId });
                try { localStorage.removeItem(key); } catch {}
              } catch {
                // IDB write failed — leave marker in localStorage for retry on next start
                log('warn', 'recovery-idb-failed', 'Recovery IDB write failed; marker retained for next start');
              }
            }
          } finally {
            recoveryDb.close();
          }
        }
        // If recoveryDb === null: markers remain for retry on next start().
      }

      if (cfg.session.expiresAfter !== null) {
        try {
          const pruneDb = await openDB();
          try {
            await deleteExpiredSessions(pruneDb, cfg.session.expiresAfter);
          } finally {
            pruneDb.close();
          }
        } catch { /* IDB unavailable — skip prune */ }
      }

      // ── ShadowBuffer + installRecording + UnloadHandler ──────────────────
      assertTransition(state, 'recording');
      state = 'recording';

      // typeof document check guards non-browser runtimes (e.g. Electron preload) where
      // isSSR() passes but document/window event targets may be unavailable.
      if (transport === 'sab' && typeof document !== 'undefined') {
        shadowBuffer = new ShadowBuffer(); // self-registers; receives and evicts snapshot
      }

      installRecording(cfg); // EventCapturer registers visibilitychange here
      if (typeof HTMLCanvasElement !== 'undefined' && cfg.canvas.enabled) {
        installCanvas2D(cfg, dispatcher!, (el) => nodeRegistry.getId(el as Node), spawnResult!.worker);
      }

      if (cfg.statsIntervalMs > 0) {
        statsTimer = setInterval(() => emit('stats', recorder.getStats()), cfg.statsIntervalMs);
      }

      if (cfg.statsIntervalMs > 0 && typeof navigator !== 'undefined' && navigator.storage?.estimate) {
        const estimate = navigator.storage.estimate.bind(navigator.storage);
        const refreshQuota = () => {
          estimate().then(({ usage, quota }) => {
            if (state !== 'recording') return;
            storageQuotaUsed = usage ?? null;
            storageQuotaTotal = quota ?? null;
            storageQuotaCheckedAt = Date.now();
          }).catch(() => {}); // silently ignore — quota fields stay null
        };
        refreshQuota();
        quotaTimer = setInterval(refreshQuota, cfg.statsIntervalMs);
      }

      if (transport === 'sab' && typeof document !== 'undefined') {
        unloadHandler = new UnloadHandler();
        unloadHandler.install(sessionId!, startedAt!, recordingUrl!, cfg, shadowBuffer!, spawnResult!.worker, metadata);
        // UnloadHandler registers visibilitychange AFTER EventCapturer → correct AT_TARGET order
      }

      try {
        emit('start', { id: sessionId!, startTs: perfStartTs!, startAt: startedAt! });
      } finally {
        startPromise = null; // always clears, even if a 'start' handler throws
      }
    })();

    return startPromise;
  }

  function stop(): Promise<void> {
    if (state === 'starting') {
      throw new RecorderError('invalid-transition', { from: 'starting', to: 'stopping' });
    }
    if (state === 'stopped') return Promise.resolve();
    if (state === 'stopping') return stopPromise!;
    assertTransition(state, 'stopping');

    if (statsTimer !== null) { clearInterval(statsTimer); statsTimer = null; }
    if (quotaTimer !== null) { clearInterval(quotaTimer); quotaTimer = null; }
    heartbeatMonitor?.stop();
    unloadHandler?.uninstall();   // synchronous; removes pagehide/visibilitychange listeners
    mcLifecycleHandler?.uninstall();
    shadowBuffer?.dispose();      // synchronous; removes from globalDispatchers
    uninstallRecording();
    void uninstallCanvas2D().catch(() => {});
    dispatcher && removeDispatcher(dispatcher);
    state = 'stopping';

    stopPromise = (async () => {
      let cleanStop = false;

      if (transport === 'sab' && header !== null && spawnResult) {
        const result = await initiateStop(header, spawnResult.worker, cfg.worker.stopTimeoutMs);
        if (result.reason === 'timeout') {
          log('warn', 'worker-stop-timeout', 'Worker did not stop within timeout');
          emit('error', new RecorderError('worker-stop-timeout'));
          if (sessionId !== null) {
            try {
              const db = await openDB();
              try {
                await finalizeSession(db, sessionId, Date.now());
              } finally {
                db.close();
              }
            } catch { /* best effort */ }
          }
        } else {
          cleanStop = true;
        }
      } else if (transport === 'message-channel' && spawnResult) {
        if (mcFlushTimer !== null) { clearInterval(mcFlushTimer); mcFlushTimer = null; }
        mcBuffer?.flushTick();
        // Yield one tick so any in-flight mc-flush-ack can return a buffer before the final flush.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        mcBuffer?.flushTick();
        const mcWorker = spawnResult.worker;
        let mcStopTimedOut = false;
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => { mcStopTimedOut = true; resolve(); }, cfg.worker.stopTimeoutMs);
          const prev = mcWorker.onmessage;
          mcWorker.onmessage = (event: MessageEvent) => {
            if (event.data?.type === 'worker-stopped') {
              clearTimeout(timer);
              cleanStop = true;
              resolve();
            } else {
              prev?.call(mcWorker, event);
            }
          };
          mcWorker.postMessage({ type: 'stop' });
        });
        if (mcStopTimedOut) {
          log('warn', 'worker-stop-timeout', 'Worker did not stop within timeout');
          emit('error', new RecorderError('worker-stop-timeout'));
        }
        mcWorker.terminate();
        // EventStore.close() in the worker writes stoppedAt — recorder does not call finalizeSession.
      } else if (spawnResult) {
        spawnResult.worker.terminate();
      }
      if (sessionId !== null && Object.keys(metadata).length > 0) {
        const db = await _dbPromise;
        if (db !== null) {
          await updateSessionMetadata(db, sessionId, metadata).catch(() => {});
        }
      }
      stoppedAt = Date.now();
      state = 'stopped';
      emit('stop');
      stopPromise = null;

      // ── Background upload (fire-and-forget) ──────────────────────────────────
      const capturedSessionId = sessionId;
      const capturedStartedAt = startedAt;
      const capturedUrl = recordingUrl;
      const uploadUrl = cfg.uploadUrl;

      if (
        cleanStop &&
        uploadUrl !== undefined &&
        capturedSessionId !== null &&
        capturedStartedAt !== null &&
        capturedUrl !== null
      ) {
        uploading.add(capturedSessionId);
        void _runAutoUpload(capturedSessionId, capturedStartedAt, capturedUrl, uploadUrl);
      }
    })();

    return stopPromise;
  }

  function discard(): Promise<void> {
    if (state === 'discarded') return Promise.resolve();
    if (state === 'discarding') return discardPromise!;
    if (state !== 'recording') {
      throw new RecorderError('invalid-transition', { from: state, to: 'discarding' });
    }

    if (statsTimer !== null) { clearInterval(statsTimer); statsTimer = null; }
    if (quotaTimer !== null) { clearInterval(quotaTimer); quotaTimer = null; }
    if (mcFlushTimer !== null) { clearInterval(mcFlushTimer); mcFlushTimer = null; }
    heartbeatMonitor?.stop();
    unloadHandler?.uninstall();   // prevents discarded events reaching localStorage on pagehide
    mcLifecycleHandler?.uninstall();
    shadowBuffer?.dispose();
    uninstallRecording();
    if (typeof HTMLCanvasElement !== 'undefined' && cfg.canvas.enabled) teardownCanvas2D();
    dispatcher && removeDispatcher(dispatcher);
    state = 'discarding';

    discardPromise = (async () => {
      spawnResult?.worker.terminate();
      if (sessionId !== null) {
        try {
          const db = await openDB();
          try {
            await deleteSession(db, sessionId);
          } finally {
            db.close();
          }
        } catch { /* IDB unavailable — best effort */ }
      }
      state = 'discarded';
      emit('discarded');
      discardPromise = null;
    })();

    return discardPromise;
  }

  function getState(): RecorderState { return state; }

  function addMetadata(key: string, value: unknown): Recorder {
    if (state !== 'idle' && state !== 'starting' && state !== 'recording') {
      throw new RecorderError('invalid-state', { state, method: 'addMetadata' });
    }
    metadata[key] = value;
    return recorder;
  }

  // Expects a pre-encoded Uint8Array (output of encode()), not a RecordingEvent object.
  function writeEvent(data: Uint8Array): boolean {
    if (state !== 'recording' || !(dispatcher?.active)) return false;
    if (transport === 'sab' && header !== null && slots !== null && slabHeader !== null && slabData !== null) {
      return writeSlot(header, slots, data, cfg.eventQueue.capacity, slabHeader, slabData, cfg.eventQueue.onOverflow);
    }
    if (transport === 'message-channel' && mcBuffer !== null) {
      mcBuffer.writeEvent(data.subarray(PAYLOAD_OFFSET));
      return true;
    }
    return false;
  }

  function setLogLevel(level: 'debug' | 'info' | 'warn' | 'error'): void {
    cfg.logLevel = level;
  }
  function track(name: string, data?: unknown): void {
    if (state !== 'recording') return;
    const event: CustomEvent_ = { type: 'custom', name, data, ts: performance.now() };
    eventCountByType['custom'] = (eventCountByType['custom'] ?? 0) + 1;
    eventCount++;
    writeEvent(encode(event));
  }

  function getStats(): RecorderStats {
    let workerStatus: 'alive' | 'dead' | 'unknown' = 'unknown';
    let workerLastHeartbeatTs: number | null = null;
    if (state === 'recording' && header !== null) {
      // lastChangedAt() is in main-thread time: consumers can do performance.now() - workerLastHeartbeatTs.
      // Direct SAB reads are not used here — the worker's performance.now() has a different time origin
      // (blob URL worker startup ≠ page navigation start), making raw SAB timestamps meaningless on the main thread.
      workerLastHeartbeatTs = heartbeatMonitor?.lastChangedAt() ?? null;
      workerStatus = (heartbeatMonitor?.isAlive() ?? true) ? 'alive' : 'dead';
    } else if (state === 'recording' && transport === 'message-channel' && spawnResult !== null) {
      workerStatus = 'alive';
    }
    return {
      state,
      sessionId,
      startTs: perfStartTs,
      startAt: startedAt,
      durationMs: perfStartTs !== null ? performance.now() - perfStartTs : 0,
      eventCount,
      eventCountByType,
      workerStatus,
      workerLastHeartbeatTs,
      storageQuotaUsed,
      storageQuotaTotal,
      storageQuotaCheckedAt,
    };
  }

  function on(event: 'upload-error', handler: (payload: UploadErrorEvent) => void): Recorder;
  function on(event: 'stats', handler: (stats: RecorderStats) => void): Recorder;
  function on(event: 'start', handler: (payload: { id: string; startTs: number; startAt: number }) => void): Recorder;
  function on(event: 'log', handler: (entry: LogEvent) => void): Recorder;
  function on(event: string, handler: (...args: unknown[]) => void): Recorder;
  function on(event: string, handler: ((payload: UploadErrorEvent) => void) | ((stats: RecorderStats) => void) | ((payload: { id: string; startTs: number; startAt: number }) => void) | ((entry: LogEvent) => void) | ((...args: unknown[]) => void)): Recorder {
    if (!listeners.has(event)) listeners.set(event, []);
    listeners.get(event)!.push(handler as (...args: unknown[]) => void);
    return recorder;
  }

  function off(event: 'stats', handler: (stats: RecorderStats) => void): Recorder;
  function off(event: 'start', handler: (payload: { id: string; startTs: number; startAt: number }) => void): Recorder;
  function off(event: 'log', handler: (entry: LogEvent) => void): Recorder;
  function off(event: string, handler: (...args: unknown[]) => void): Recorder;
  function off(event: string, handler: ((stats: RecorderStats) => void) | ((payload: { id: string; startTs: number; startAt: number }) => void) | ((entry: LogEvent) => void) | ((...args: unknown[]) => void)): Recorder {
    const handlers = listeners.get(event);
    if (!handlers) return recorder;
    const idx = handlers.indexOf(handler as (...args: unknown[]) => void);
    if (idx !== -1) handlers.splice(idx, 1);
    return recorder;
  }

  async function _runAutoUpload(
    capturedSessionId: string,
    capturedStartedAt: number,
    capturedUrl: string,
    uploadUrl: string,
  ): Promise<void> {
    try {
      let data: Uint8Array;
      try {
        const db = await _dbPromise;
        if (db === null) throw new Error('storage-unavailable');
        const hdr = await getSession(db, capturedSessionId);
        const autoStoppedAt = hdr?.stoppedAt ?? Date.now();
        const chunks = await readSessionChunks(db, capturedSessionId);
        data = assembleReelFile(
          { sessionId: capturedSessionId, startedAt: capturedStartedAt, stoppedAt: autoStoppedAt, url: capturedUrl },
          chunks,
        );
      } catch (err) {
        emit('upload-error', { code: 'assembly-failed', cause: err });
        return;
      }

      try {
        const result = await uploadReelFile(uploadUrl, data, { signal: _uploadController.signal });
        log('info', 'upload-complete', 'Session uploaded successfully', { sessionId: capturedSessionId });
        if (typeof result.shareUrl === 'string') {
          try {
            const db = await _dbPromise;
            if (db !== null) await setShareUrl(db, capturedSessionId, result.shareUrl);
          } catch (err) {
            emit('upload-error', { code: 'share-url-storage-failed', cause: err });
          }
        }
      } catch (err) {
        if (err instanceof UploadError) {
          emit('upload-error', { code: err.code as 'upload-failed' | 'invalid-url' | 'insecure-url', attempts: err.detail?.attempts, status: err.detail?.status, cause: err });
        } else {
          emit('upload-error', { code: 'upload-failed', cause: err });
        }
      }
    } finally {
      uploading.delete(capturedSessionId);
    }
  }

  async function exportSession(sessionId: string): Promise<Uint8Array> {
    const db = await _dbPromise;
    if (db === null) throw new ReelError('storage-unavailable');
    const session = await getSession(db, sessionId);
    if (!session) throw new ReelError('session-not-found');
    if (session.stoppedAt === undefined) throw new ReelError('session-not-stopped');
    const chunks = await readSessionChunks(db, sessionId);
    return assembleReelFile(
      { sessionId, startedAt: session.startedAt, stoppedAt: session.stoppedAt, url: session.url },
      chunks,
    );
  }

  async function uploadSession(sessionId: string): Promise<UploadResult> {
    if (!cfg.uploadUrl) throw new ReelError('upload-not-configured');
    if (uploading.has(sessionId)) throw new UploadError('upload-in-progress');
    uploading.add(sessionId);
    try {
      const db = await _dbPromise;
      if (db === null) throw new ReelError('storage-unavailable');
      const session = await getSession(db, sessionId);
      if (!session) throw new ReelError('session-not-found');
      if (session.stoppedAt === undefined) throw new ReelError('session-not-stopped');
      const chunks = await readSessionChunks(db, sessionId);
      const data = assembleReelFile(
        { sessionId, startedAt: session.startedAt, stoppedAt: session.stoppedAt, url: session.url },
        chunks,
      );
      const result = await uploadReelFile(cfg.uploadUrl, data);
      log('info', 'upload-complete', 'Session uploaded successfully', { sessionId });
      if (typeof result.shareUrl === 'string') {
        await setShareUrl(db, sessionId, result.shareUrl);
      }
      return result;
    } finally {
      uploading.delete(sessionId);
    }
  }

  const recorder: Recorder = { start, stop, discard, getState, writeEvent, addMetadata, setLogLevel, track, on, off, getStats, exportSession, uploadSession };
  return recorder;
}
