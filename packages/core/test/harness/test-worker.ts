// Minimal Reel-compatible worker for external strategy testing.
// Implements the same SAB protocol as the inline-blob worker in spawner.ts.
// Served by Vite dev server at /test/harness/test-worker.ts
postMessage({ type: 'ready' });

self.onmessage = function (e: MessageEvent) {
  if (!e.data || e.data.type !== 'init') return;
  const header = new Int32Array(e.data.sab, 0, 16);
  const STOP = 2, TAIL = 1, HEARTBEAT_TS = 3;
  const heartbeatIntervalMs: number = e.data.heartbeatIntervalMs ?? 500;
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
