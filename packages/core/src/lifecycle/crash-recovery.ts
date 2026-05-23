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
  /**
   * True while fewer than checksUntilTimeout consecutive identical HEARTBEAT_TS readings
   * have accumulated. Returns true optimistically from the moment start() is called until
   * the monitor has seen enough missed checks to declare the worker dead.
   */
  isAlive(): boolean;
  /**
   * Main-thread performance.now() recorded the last time HEARTBEAT_TS changed.
   * Use `performance.now() - heartbeatMonitor.lastChangedAt()` to compute staleness.
   * Returns null if no change has been observed since the last start() call.
   */
  lastChangedAt(): number | null;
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
 *
 * Latency guarantee: start() snapshots HEARTBEAT_TS immediately, so the first
 * interval counts as a real check. Actual timeout = exactly
 * Math.ceil(heartbeatTimeoutMs / heartbeatIntervalMs) * heartbeatIntervalMs.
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
  let lastSeenHB = 0;
  let hbChangedAt: number | null = null;

  function check(): void {
    if (fired) return;
    const currentHB = Atomics.load(header, HEARTBEAT_TS);

    if (currentHB !== lastSeenHB) {
      lastSeenHB = currentHB;
      hbChangedAt = performance.now();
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
      hbChangedAt = null;
      // Snapshot the current HEARTBEAT_TS immediately so the first interval fires
      // a real comparison — no grace-period skip. This makes the actual timeout
      // exactly checksUntilTimeout * heartbeatIntervalMs.
      lastSeenHB = Atomics.load(header, HEARTBEAT_TS);
      intervalId = setInterval(check, heartbeatIntervalMs);
    },
    stop(): void {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    },
    isAlive(): boolean {
      return missedChecks < checksUntilTimeout;
    },
    lastChangedAt(): number | null {
      return hbChangedAt;
    },
  };
}
