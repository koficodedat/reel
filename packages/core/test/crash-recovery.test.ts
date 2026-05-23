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

  // -------------------------------------------------------------------------
  // Basic liveness detection — value-change semantics
  // -------------------------------------------------------------------------

  it('does not call onCrash when HEARTBEAT_TS keeps changing', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 100);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();

    // Simulate worker writing a new value every 50 ms
    for (let i = 1; i <= 6; i++) {
      await vi.advanceTimersByTimeAsync(50);
      Atomics.store(header, HEARTBEAT_TS, 100 + i * 50);
    }

    monitor.stop();
    expect(onCrash).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('calls onCrash(heartbeat-timeout) when HEARTBEAT_TS stops changing', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    // Set a fixed value — the worker stops updating (simulated crash)
    Atomics.store(header, HEARTBEAT_TS, 42);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    // checksUntilTimeout = ceil(500 / 100) = 5; after 5 intervals (500 ms) it fires
    await vi.advanceTimersByTimeAsync(500);
    monitor.stop();

    expect(onCrash).toHaveBeenCalledWith('heartbeat-timeout');
    vi.useRealTimers();
  });

  it('does NOT fire before checksUntilTimeout intervals have elapsed', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 42);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    // Only 4 out of 5 required missed checks
    await vi.advanceTimersByTimeAsync(400);
    monitor.stop();

    expect(onCrash).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('stops monitoring after stop() is called', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 42);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    monitor.stop();
    // Advance well past the timeout — no interval should be running
    await vi.advanceTimersByTimeAsync(1000);

    expect(onCrash).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('fires onCrash only once even when HEARTBEAT_TS stays stale across many intervals', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 42);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 500,
      onCrash,
    });

    monitor.start();
    await vi.advanceTimersByTimeAsync(2000); // many intervals — far past timeout
    monitor.stop();

    expect(onCrash).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('resets miss counter when HEARTBEAT_TS changes after some misses', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 42);

    const onCrash = vi.fn();
    // checksUntilTimeout = ceil(300/100) = 3
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 300,
      onCrash,
    });

    monitor.start();
    // Advance 200 ms — 2 missed checks out of 3 required
    await vi.advanceTimersByTimeAsync(200);
    expect(onCrash).not.toHaveBeenCalled();

    // Worker writes a new value — miss counter resets
    Atomics.store(header, HEARTBEAT_TS, 99);
    await vi.advanceTimersByTimeAsync(200); // 2 more misses (still < 3)

    monitor.stop();
    expect(onCrash).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // isAlive()
  // -------------------------------------------------------------------------

  it('isAlive() returns true before any misses accumulate', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 1);

    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 300,
      onCrash: vi.fn(),
    });

    monitor.start();
    // Heartbeat keeps changing — should stay alive
    Atomics.store(header, HEARTBEAT_TS, 2);
    await vi.advanceTimersByTimeAsync(100);
    expect(monitor.isAlive()).toBe(true);

    monitor.stop();
    vi.useRealTimers();
  });

  it('isAlive() returns false after timeout fires', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 42);

    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 300,
      onCrash: vi.fn(),
    });

    monitor.start();
    await vi.advanceTimersByTimeAsync(300); // 3 missed checks — fires
    expect(monitor.isAlive()).toBe(false);

    monitor.stop();
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // lastChangedAt()
  // -------------------------------------------------------------------------

  it('lastChangedAt() returns null before any change is observed', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 42);

    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 300,
      onCrash: vi.fn(),
    });

    monitor.start();
    // No change yet — first check hasn't run
    expect(monitor.lastChangedAt()).toBeNull();

    monitor.stop();
    vi.useRealTimers();
  });

  it('lastChangedAt() returns a main-thread timestamp when HEARTBEAT_TS changes', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 1);

    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 300,
      onCrash: vi.fn(),
    });

    monitor.start();

    // Worker updates HEARTBEAT_TS at t=50 ms
    await vi.advanceTimersByTimeAsync(50);
    Atomics.store(header, HEARTBEAT_TS, 2);

    // Check fires at t=100 ms — should record ~100 ms as lastChangedAt
    await vi.advanceTimersByTimeAsync(50);

    const changed = monitor.lastChangedAt();
    expect(changed).not.toBeNull();
    expect(changed!).toBeGreaterThanOrEqual(100); // at or after the 100 ms check

    monitor.stop();
    vi.useRealTimers();
  });

  it('lastChangedAt() resets to null on start()', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    Atomics.store(header, HEARTBEAT_TS, 1);

    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 300,
      onCrash: vi.fn(),
    });

    monitor.start();
    Atomics.store(header, HEARTBEAT_TS, 2);
    await vi.advanceTimersByTimeAsync(100);
    expect(monitor.lastChangedAt()).not.toBeNull();
    monitor.stop();

    // Restart — lastChangedAt should reset
    monitor.start();
    expect(monitor.lastChangedAt()).toBeNull();
    monitor.stop();

    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // Exact latency — pre-snapshot eliminates grace-period check
  // -------------------------------------------------------------------------

  it('fires at exactly checksUntilTimeout intervals with no extra grace-period delay', async () => {
    vi.useFakeTimers();
    const header = makeHeader();
    // checksUntilTimeout = ceil(300/100) = 3 → fires at exactly 300 ms
    Atomics.store(header, HEARTBEAT_TS, 99);

    const onCrash = vi.fn();
    const monitor = createHeartbeatMonitor(header, {
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 300,
      onCrash,
    });

    monitor.start();

    // At 299 ms: 2 full intervals have fired (100 ms, 200 ms) → 2 misses < 3
    await vi.advanceTimersByTimeAsync(299);
    expect(onCrash).not.toHaveBeenCalled();

    // At 300 ms: 3rd interval fires → missedChecks = 3 >= 3 → crash fires
    await vi.advanceTimersByTimeAsync(1);
    expect(onCrash).toHaveBeenCalledWith('heartbeat-timeout');

    monitor.stop();
    vi.useRealTimers();
  });
});
