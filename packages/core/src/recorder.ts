import { resolveTransport } from './transport/detect.js';
import { createSABViews, writeSlot } from './transport/sab.js';
import { createMCBuffer, MCBuffer } from './transport/mc.js';
import { spawnWorker, WorkerStrategy, SpawnResult } from './lifecycle/spawner.js';
import { initiateStop } from './lifecycle/stop-protocol.js';
import {
  createHeartbeatMonitor,
  HeartbeatMonitor,
  CrashReason,
} from './lifecycle/crash-recovery.js';
import { createDispatcher, removeDispatcher, Dispatcher } from './dispatcher.js';
import { HEADER_BYTE_SIZE, SLOT_SIZE, SLAB_HEADER_BYTE_SIZE, SLAB_CAPACITY } from './transport/sab-constants.js';
import { createSlabViews } from './transport/slab.js';

export type RecorderState = 'idle' | 'starting' | 'recording' | 'stopping' | 'stopped';

export interface WorkerConfig {
  strategy?: 'inline-blob' | 'external' | 'provided';
  url?: string;
  worker?: Worker;
  factory?: () => Worker;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  readyTimeoutMs?: number;
  stopTimeoutMs?: number;
}

export interface EventQueueConfig {
  capacity?: number;
}

export interface RecorderConfig {
  worker?: WorkerConfig;
  eventQueue?: EventQueueConfig;
}

export interface Recorder {
  start(): Promise<void>;
  stop(): Promise<void>;
  getState(): RecorderState;
  writeEvent(data: Uint8Array): boolean;
}

const DEFAULTS = {
  capacity: 8192,
  heartbeatIntervalMs: 1000,
  heartbeatTimeoutMs: 5000,
  readyTimeoutMs: 10_000,
  stopTimeoutMs: 5000,
  mcBatchSizeBytes: 256_000,
} as const;

export function createRecorder(config: RecorderConfig = {}): Recorder {
  const wCfg = config.worker ?? {};
  const capacity = config.eventQueue?.capacity ?? DEFAULTS.capacity;
  const heartbeatIntervalMs = wCfg.heartbeatIntervalMs ?? DEFAULTS.heartbeatIntervalMs;
  const heartbeatTimeoutMs = wCfg.heartbeatTimeoutMs ?? DEFAULTS.heartbeatTimeoutMs;
  const readyTimeoutMs = wCfg.readyTimeoutMs ?? DEFAULTS.readyTimeoutMs;
  const stopTimeoutMs = wCfg.stopTimeoutMs ?? DEFAULTS.stopTimeoutMs;

  const transport = resolveTransport();

  let state: RecorderState = 'idle';
  let dispatcher: Dispatcher | null = null;
  let spawnResult: SpawnResult | null = null;
  let header: Int32Array | null = null;
  let slots: Uint8Array | null = null;
  let sab: SharedArrayBuffer | null = null;
  let slabHeader: Int32Array | null = null;
  let slabData: Uint8Array | null = null;
  let mcBuffer: MCBuffer | null = null;
  let heartbeatMonitor: HeartbeatMonitor | null = null;
  let stopPromise: Promise<void> | null = null;

  function buildStrategy(): WorkerStrategy {
    const s = wCfg.strategy ?? 'inline-blob';
    if (s === 'external') return { strategy: 'external', url: wCfg.url! };
    if (s === 'provided') {
      if (wCfg.factory) return { strategy: 'provided', factory: wCfg.factory };
      if (wCfg.worker) return { strategy: 'provided', worker: wCfg.worker };
      throw new Error('provided strategy requires worker or factory');
    }
    return { strategy: 'inline-blob' };
  }

  function waitForReady(worker: Worker): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate();
        reject(new Error('worker-init-timeout'));
      }, readyTimeoutMs);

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
    heartbeatMonitor?.stop();
    crashedWorker.terminate();

    if (!spawnResult?.canRespawn) {
      state = 'stopped';
      dispatcher && removeDispatcher(dispatcher);
      return;
    }

    const newWorker = spawnResult.respawn();
    spawnResult = { ...spawnResult, worker: newWorker };
    newWorker.onerror = () => handleCrash('worker-error', newWorker);

    try {
      await waitForReady(newWorker);
    } catch {
      state = 'stopped';
      dispatcher && removeDispatcher(dispatcher);
      return;
    }

    if (transport === 'sab' && sab !== null && header !== null && slabHeader !== null && slabData !== null) {
      const slabSab = slabData.buffer as SharedArrayBuffer;
      newWorker.postMessage({ type: 'init', sab, slabSab, capacity });
    }

    heartbeatMonitor = createHeartbeatMonitor(header!, {
      heartbeatIntervalMs,
      heartbeatTimeoutMs,
      onCrash: (r) => handleCrash(r, newWorker),
    });
    heartbeatMonitor.start();
  }

  async function start(): Promise<void> {
    if (state !== 'idle') throw new Error(`cannot start in state: ${state}`);
    state = 'starting';
    dispatcher = createDispatcher();

    const strategy = buildStrategy();
    spawnResult = spawnWorker(strategy);
    const worker = spawnResult.worker;
    worker.onerror = () => handleCrash('worker-error', worker);

    await waitForReady(worker);

    if (transport === 'sab') {
      sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + capacity * SLOT_SIZE);
      const views = createSABViews(sab, capacity);
      header = views.header;
      slots = views.slots;

      const slabSab = new SharedArrayBuffer(SLAB_HEADER_BYTE_SIZE + SLAB_CAPACITY);
      const slabViews = createSlabViews(slabSab);
      slabHeader = slabViews.slabHeader;
      slabData = slabViews.slabData;

      worker.postMessage({ type: 'init', sab, slabSab, capacity });

      heartbeatMonitor = createHeartbeatMonitor(header, {
        heartbeatIntervalMs,
        heartbeatTimeoutMs,
        onCrash: (r) => handleCrash(r, worker),
      });
      heartbeatMonitor.start();
    } else {
      mcBuffer = createMCBuffer({
        batchSizeBytes: DEFAULTS.mcBatchSizeBytes,
        onFlush: (buf, byteLength, sendIdx) => {
          worker.postMessage({ type: 'batch', buf, byteLength, sendIdx }, [buf]);
        },
        onOverflow: () => {},
      });

      worker.onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'buffer-returned' && mcBuffer) {
          mcBuffer.returnBuffer(event.data.sendIdx as number, event.data.buf as ArrayBuffer);
        }
      };
    }

    state = 'recording';
  }

  async function stop(): Promise<void> {
    if (state === 'stopped') return;
    if (state === 'stopping' && stopPromise) return stopPromise;
    if (state !== 'recording') throw new Error(`cannot stop in state: ${state}`);

    state = 'stopping';
    heartbeatMonitor?.stop();
    dispatcher && removeDispatcher(dispatcher);

    stopPromise = (async () => {
      if (transport === 'sab' && header !== null && spawnResult) {
        await initiateStop(header, spawnResult.worker, stopTimeoutMs);
      } else if (spawnResult) {
        spawnResult.worker.terminate();
      }
      state = 'stopped';
    })();

    return stopPromise;
  }

  function getState(): RecorderState {
    return state;
  }

  function writeEvent(data: Uint8Array): boolean {
    if (state !== 'recording' || !(dispatcher?.active)) return false;

    if (transport === 'sab' && header !== null && slots !== null && slabHeader !== null && slabData !== null) {
      return writeSlot(header, slots, data, capacity, slabHeader, slabData, 'drop-newest');
    }
    if (transport === 'message-channel' && mcBuffer !== null) {
      mcBuffer.writeEvent(data);
      return true;
    }
    return false;
  }

  return { start, stop, getState, writeEvent };
}
