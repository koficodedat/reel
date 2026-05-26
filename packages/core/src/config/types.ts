// Arrays replaced wholesale. RegExp, Worker, functions not recursed into.
export type DeepPartial<T> = T extends Array<any>
  ? T
  : T extends RegExp | Worker | ((...args: any[]) => any)
  ? T
  : T extends object
  ? { [K in keyof T]?: DeepPartial<T[K]> }
  : T;

// Public type — all fields optional, durations are plain number (no branded import needed).
export interface SessionRecorderConfigInput {
  mode?: 'lightweight' | 'standard' | 'full' | 'debug';
  session?: {
    maxDuration?: number | 'unlimited';
    expiresAfter?: number | null;
    expiryGracePeriodMs?: number;
    maxSizeBytes?: number | 'unlimited';
    onMaxSize?: 'stop' | 'drop-oldest-chunks' | 'downgrade-mode' | 'warn-and-continue';
    onMaxSizeAtMinMode?: 'stop' | 'warn-and-continue';
    onQuotaExhausted?: 'prune-aggressive' | 'fallback-remote' | 'stop';
    snapshotFetchTimeoutMs?: number;
    fallbackToHrefOnFetchFailure?: boolean;
  };
  worker?: {
    strategy?: 'inline-blob' | 'external' | 'provided';
    url?: string;
    worker?: Worker;
    factory?: () => Worker;
    heartbeatIntervalMs?: number;
    heartbeatTimeoutMs?: number;
    readyTimeoutMs?: number;
    stopTimeoutMs?: number;
    batchSizeMs?: number;
    maxRespawns?: number;
  };
  canvas?: {
    enabled?: boolean;
    webgl?: boolean;
    targetFPS?: number;
    quality?: 'exact' | 'adaptive';
    mask?: boolean;
    maskSelectors?: string[];
    maxEpochCalls?: number;
    maxCheckpointPixels?: number;
  };
  replay?: {
    animationSync?: 'frame-perfect' | 'approximate';
    approximateDropThreshold?: number;
    defaultSpeed?: number;
    allowScrubbing?: boolean;
    fastForwardCoalesce?: boolean;
  };
  storage?: {
    type?: 'local' | 'remote' | 'both';
    local?: { driver?: 'indexeddb' | 'opfs'; compressionLevel?: 0 | 1 | 2; };
    remote?: {
      endpoint?: string;
      protocol?: 'websocket' | 'http-batch';
      batchIntervalMs?: number;
      retryAttempts?: number;
      retryBackoffMs?: number;
      onRetryExhausted?: 'drop' | 'emit-error' | 'fallback-local';
    };
    checkpointInterval?: { domMs?: number; webglMs?: number; };
  };
  eventQueue?: {
    capacity?: number;
    slotSizeBytes?: number;
    onOverflow?: 'drop-newest' | 'drop-oldest' | 'warn-and-continue';
  };
  mc?: { bufferCount?: number; batchSizeBytes?: number; };
  privacy?: {
    maskInputs?: boolean;
    maskSelectors?: string[];
    blockSelectors?: string[];
    captureClipboardContent?: boolean;
    captureDragContent?: boolean;
    redactUrlParams?: string[];
    redactUrlParamsPattern?: RegExp;
  };
  captureEventsAt?: 'document' | 'window' | 'both';
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
  plugins?: unknown[];
  statsIntervalMs?: number;
  uploadUrl?: string; // POST endpoint for auto-upload on stop(); undefined = no upload
  observability?: {
    enabled?: boolean;
    captureNetwork?: boolean;
    captureConsole?: boolean;
    captureErrors?: boolean;
    captureRequestBodies?: boolean;
    captureResponseBodies?: boolean;
    networkBodyMaxBytes?: number;
    consoleArgMaxChars?: number;
    ignoreConsolePatterns?: RegExp[];
    ignoreNetworkUrls?: RegExp[];
    errorCooldownMs?: number;
  };
}

// Internal resolved type — every field present; internal code uses this exclusively.
export interface SessionRecorderConfig {
  mode: 'lightweight' | 'standard' | 'full' | 'debug';
  session: {
    maxDuration: number | 'unlimited';
    expiresAfter: number | null;
    expiryGracePeriodMs: number;
    maxSizeBytes: number | 'unlimited';
    onMaxSize: 'stop' | 'drop-oldest-chunks' | 'downgrade-mode' | 'warn-and-continue';
    onMaxSizeAtMinMode: 'stop' | 'warn-and-continue';
    onQuotaExhausted: 'prune-aggressive' | 'fallback-remote' | 'stop';
    snapshotFetchTimeoutMs: number;
    fallbackToHrefOnFetchFailure: boolean;
  };
  worker: {
    strategy: 'inline-blob' | 'external' | 'provided';
    url?: string;
    worker?: Worker;
    factory?: () => Worker;
    heartbeatIntervalMs: number;
    heartbeatTimeoutMs: number;
    readyTimeoutMs: number;
    stopTimeoutMs: number;
    batchSizeMs: number;
    maxRespawns: number;
  };
  canvas: { enabled: boolean; webgl: boolean; targetFPS: number; quality: 'exact' | 'adaptive'; mask: boolean; maskSelectors: string[]; maxEpochCalls: number; maxCheckpointPixels: number; };
  replay: { animationSync: 'frame-perfect' | 'approximate'; approximateDropThreshold: number; defaultSpeed: number; allowScrubbing: boolean; fastForwardCoalesce: boolean; };
  storage: {
    type: 'local' | 'remote' | 'both';
    local?: { driver: 'indexeddb' | 'opfs'; compressionLevel: 0 | 1 | 2; };
    remote?: { endpoint: string; protocol: 'websocket' | 'http-batch'; batchIntervalMs: number; retryAttempts: number; retryBackoffMs: number; onRetryExhausted: 'drop' | 'emit-error' | 'fallback-local'; };
    checkpointInterval: { domMs: number; webglMs: number; };
  };
  eventQueue: { capacity: number; slotSizeBytes: number; onOverflow: 'drop-newest' | 'drop-oldest' | 'warn-and-continue'; };
  mc: { bufferCount: number; batchSizeBytes: number; };
  privacy: { maskInputs: boolean; maskSelectors: string[]; blockSelectors: string[]; captureClipboardContent: boolean; captureDragContent: boolean; redactUrlParams: string[]; redactUrlParamsPattern?: RegExp; };
  captureEventsAt: 'document' | 'window' | 'both';
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  plugins: unknown[];
  statsIntervalMs: number;
  uploadUrl?: string;
  observability: {
    enabled: boolean;
    captureNetwork: boolean;
    captureConsole: boolean;
    captureErrors: boolean;
    captureRequestBodies: boolean;
    captureResponseBodies: boolean;
    networkBodyMaxBytes: number;
    consoleArgMaxChars: number;
    ignoreConsolePatterns: RegExp[];
    ignoreNetworkUrls: RegExp[];
    errorCooldownMs: number;
  };
}
