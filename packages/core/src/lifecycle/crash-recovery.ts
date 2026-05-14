import { HEARTBEAT_TS } from '../transport/sab-constants.js';

export type CrashReason = 'heartbeat-timeout' | 'worker-error';

export interface HeartbeatMonitorOptions {
  heartbeatIntervalMs: number;
  heartbeatTimeoutMs: number;
  onCrash: (reason: CrashReason) => void;
}

export interface HeartbeatMonitor {
  start(): void;
  stop(): void;
}

export function createHeartbeatMonitor(
  header: Int32Array,
  opts: HeartbeatMonitorOptions,
): HeartbeatMonitor {
  const { heartbeatIntervalMs, heartbeatTimeoutMs, onCrash } = opts;
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let fired = false;

  function check(): void {
    if (fired) return;
    const lastHB = Atomics.load(header, HEARTBEAT_TS);
    if (performance.now() - lastHB > heartbeatTimeoutMs) {
      fired = true;
      onCrash('heartbeat-timeout');
    }
  }

  return {
    start(): void {
      fired = false;
      intervalId = setInterval(check, heartbeatIntervalMs);
    },
    stop(): void {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    },
  };
}
