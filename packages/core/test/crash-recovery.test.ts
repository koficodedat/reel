import { describe, it, expect, vi } from 'vitest';
import { createHeartbeatMonitor } from '../src/lifecycle/crash-recovery.js';
import {
  HEARTBEAT_TS, HEADER_INT32_COUNT, HEADER_BYTE_SIZE, SLOT_SIZE,
} from '../src/transport/sab-constants.js';

describe('createHeartbeatMonitor', () => {
  function makeHeader(): Int32Array {
    const sab = new SharedArrayBuffer(HEADER_BYTE_SIZE + 8 * SLOT_SIZE);
    return new Int32Array(sab, 0, HEADER_INT32_COUNT);
  }

  it('does not call onCrash when heartbeat is fresh', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()));

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    await vi.advanceTimersByTimeAsync(300);
    monitor.stop();

    expect(onCrash).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('calls onCrash with heartbeat-timeout when heartbeat is stale', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    // Timestamp in the past means heartbeat is stale (> heartbeatTimeoutMs ago)
    Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()) - 1000);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    await vi.advanceTimersByTimeAsync(200);
    monitor.stop();

    expect(onCrash).toHaveBeenCalledWith('heartbeat-timeout');
    vi.useRealTimers();
  });

  it('stops monitoring after stop() is called', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()) - 1000);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    monitor.stop();
    await vi.advanceTimersByTimeAsync(500);

    expect(onCrash).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('fires onCrash only once even if heartbeat stays stale', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, Math.floor(performance.now()) - 1000);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    await vi.advanceTimersByTimeAsync(800); // multiple intervals pass
    monitor.stop();

    expect(onCrash).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
