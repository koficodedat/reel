import type { SessionRecorderConfig } from './types.js';
import type { DeepPartial } from './types.js';

export const BASE_DEFAULTS: SessionRecorderConfig = {
  mode: 'standard',
  session: {
    maxDuration: 'unlimited',
    expiresAfter: null,
    expiryGracePeriodMs: 3_600_000,
    maxSizeBytes: 'unlimited',
    onMaxSize: 'stop',
    onMaxSizeAtMinMode: 'stop',
    onQuotaExhausted: 'prune-aggressive',
    snapshotFetchTimeoutMs: 3000,
    fallbackToHrefOnFetchFailure: true,
  },
  worker: {
    strategy: 'inline-blob',
    heartbeatIntervalMs: 1000,
    heartbeatTimeoutMs: 5000,
    readyTimeoutMs: 10_000,
    stopTimeoutMs: 5000,
    batchSizeMs: 1000,
    maxRespawns: 3,
  },
  canvas: {
    enabled: true, webgl: false, targetFPS: 10,
    quality: 'adaptive', mask: false, maskSelectors: [],
    maxEpochCalls: 5000, maxCheckpointPixels: 2_000_000,
  },
  replay: { animationSync: 'approximate', approximateDropThreshold: 2.0, defaultSpeed: 1, allowScrubbing: true, fastForwardCoalesce: true },
  storage: {
    type: 'local',
    local: { driver: 'indexeddb', compressionLevel: 1 },
    checkpointInterval: { domMs: 5000, webglMs: 30_000 },
  },
  eventQueue: { capacity: 8192, slotSizeBytes: 256, onOverflow: 'drop-newest' },
  mc: { bufferCount: 2, batchSizeBytes: 256_000 },
  privacy: {
    maskInputs: false,
    maskSelectors: [],
    blockSelectors: [],
    captureClipboardContent: false,
    captureDragContent: false,
    redactUrlParams: ['token', 'api_key', 'apikey', 'session', 'code', 'state', 'signin', 'auth'],
  },
  captureEventsAt: 'both',
  logLevel: 'warn',
  plugins: [],
  statsIntervalMs: 10000,
  observability: {
    enabled: true,
    captureNetwork: true,
    captureConsole: true,
    captureErrors: true,
    captureRequestBodies: false,
    captureResponseBodies: false,
    networkBodyMaxBytes: 65536,
    consoleArgMaxChars: 1024,
    ignoreConsolePatterns: [],
    ignoreNetworkUrls: [],
    errorCooldownMs: 5000,
  },
};

export const MODE_PRESETS: Record<SessionRecorderConfig['mode'], DeepPartial<SessionRecorderConfig>> = {
  lightweight: { canvas: { enabled: false, webgl: false }, observability: { enabled: false } },
  standard:    { canvas: { enabled: true,  webgl: false } },
  full:        { canvas: { enabled: true,  webgl: true  } },
  debug:       { canvas: { enabled: true,  webgl: true  }, logLevel: 'debug' },
};
