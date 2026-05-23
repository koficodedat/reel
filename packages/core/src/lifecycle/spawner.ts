export type WorkerStrategy =
  | { strategy: 'inline-blob' }
  | { strategy: 'external'; url: string }
  | { strategy: 'provided'; worker: Worker }
  | { strategy: 'provided'; factory: () => Worker };

export interface SpawnResult {
  worker: Worker;
  canRespawn: boolean;
  respawn: () => Worker;
}

let cachedBlobUrl: string | null = null;

// Inline Worker source that integrates with SAB stop protocol.
// Replaced by the full worker.ts bundle in a production Vite build.
function getInlineBlobUrl(): string {
  if (cachedBlobUrl) return cachedBlobUrl;
  const src = `
    postMessage({ type: 'ready' });
    self.onmessage = function(e) {
      if (!e.data || e.data.type !== 'init') return;
      var header = new Int32Array(e.data.sab, 0, 16);
      var STOP = 2, TAIL = 1, HEARTBEAT_TS = 3;
      // heartbeatIntervalMs is used as the Atomics.waitAsync timeout so the worker
      // wakes up periodically to write a heartbeat even when no events arrive.
      // Without this, an idle recorder (no events) stops updating HEARTBEAT_TS and
      // the HeartbeatMonitor incorrectly detects a crash.
      var heartbeatIntervalMs = e.data.heartbeatIntervalMs || 500;
      Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));
      function poll() {
        Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));
        if (Atomics.load(header, STOP) === 1) {
          postMessage({ type: 'worker-stopped' });
          return;
        }
        Atomics.waitAsync(header, TAIL, Atomics.load(header, TAIL), heartbeatIntervalMs).value.then(poll);
      }
      poll();
    };
  `;
  const blob = new Blob([src], { type: 'application/javascript' });
  cachedBlobUrl = URL.createObjectURL(blob);
  return cachedBlobUrl;
}

export function spawnWorker(config: WorkerStrategy): SpawnResult {
  if (config.strategy === 'external') {
    if (!('url' in config) || !config.url) throw new Error('external strategy requires url');
    const url = config.url;
    return {
      worker: new Worker(url, { type: 'module' }),
      canRespawn: true,
      respawn: () => new Worker(url, { type: 'module' }),
    };
  }

  if (config.strategy === 'provided') {
    if ('factory' in config && config.factory) {
      const factory = config.factory;
      return { worker: factory(), canRespawn: true, respawn: factory };
    }
    if ('worker' in config && config.worker) {
      return {
        worker: config.worker,
        canRespawn: false,
        respawn: () => {
          throw new Error(
            "provided strategy with bare 'worker': no respawn available. " +
            "Use 'factory' option for crash recovery support.",
          );
        },
      };
    }
    throw new Error('provided strategy requires worker or factory');
  }

  // inline-blob (default)
  const url = getInlineBlobUrl();
  return {
    worker: new Worker(url),
    canRespawn: true,
    respawn: () => new Worker(url),
  };
}
