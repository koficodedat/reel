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
  /** True if the worker has sent at least one heartbeat and hasn't missed any recently. */
  isAlive(): boolean;
}

/**
 * Monitors worker liveness by detecting when HEARTBEAT_TS stops changing.
 *
 * Design note: the monitor compares HEARTBEAT_TS values between consecutive
 * checks rather than comparing against performance.now(). This is necessary
 * because dedicated workers created from blob URLs have their own time origin
 * (worker startup time), which is different from the main thread's time origin
 * (page navigation start). A direct timestamp comparison of
 *   main.performance.now() - worker.performance.now()
 * always yields a large positive value (the page age at worker creation) that
 * immediately exceeds heartbeatTimeoutMs, triggering spurious crash detection.
 *
 * The value-change approach is time-domain agnostic: as long as the worker
 * keeps updating HEARTBEAT_TS at its own cadence, the monitor stays quiet.
 * If the worker stops updating (crash, hang), the monitor fires after
 * Math.ceil(heartbeatTimeoutMs / heartbeatIntervalMs) consecutive identical
 * readings.
 */
export function createHeartbeatMonitor(
  header: Int32Array,
  opts: HeartbeatMonitorOptions,
): HeartbeatMonitor {
  const { heartbeatIntervalMs, heartbeatTimeoutMs, onCrash } = opts;
  const checksUntilTimeout = Math.ceil(heartbeatTimeoutMs / heartbeatIntervalMs);
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let fired = false;
  let missedChecks = 0;
  let lastSeenHB: number | null = null;

  function check(): void {
    if (fired) return;
    const currentHB = Atomics.load(header, HEARTBEAT_TS);

    if (lastSeenHB === null) {
      // First check after start(): snapshot the current value without counting it as a miss.
      // This gives the worker one full heartbeatIntervalMs to write its first heartbeat after
      // receiving 'init' before we start counting misses.
      lastSeenHB = currentHB;
      return;
    }

    if (currentHB !== lastSeenHB) {
      lastSeenHB = currentHB;
      missedChecks = 0;
    } else {
      missedChecks++;
      if (missedChecks >= checksUntilTimeout) {
        fired = true;
        onCrash('heartbeat-timeout');
      }
    }
  }

  return {
    start(): void {
      fired = false;
      missedChecks = 0;
      lastSeenHB = null;
      intervalId = setInterval(check, heartbeatIntervalMs);
    },
    stop(): void {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    },
    isAlive(): boolean {
      // Not yet initialized (no checks have run) — optimistically report alive.
      if (lastSeenHB === null) return true;
      return missedChecks < checksUntilTimeout;
    },
  };
}
