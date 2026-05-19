import { describe, it, expect, vi, afterEach } from 'vitest';
import { combineSignals, sleep } from '../src/upload.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sleep', () => {
  it('resolves after ms with no signal', async () => {
    vi.useFakeTimers();
    const p = sleep(100);
    vi.advanceTimersByTime(100);
    await expect(p).resolves.toBeUndefined();
  });

  it('rejects immediately if signal is already aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error('pre-cancelled'));
    await expect(sleep(100, ctrl.signal)).rejects.toThrow('pre-cancelled');
  });

  it('rejects before timeout when signal fires during sleep', async () => {
    vi.useFakeTimers();
    const ctrl = new AbortController();
    const p = sleep(1000, ctrl.signal);
    ctrl.abort(new Error('early-cancel'));
    await expect(p).rejects.toThrow('early-cancel');
  });
});

describe('combineSignals', () => {
  it('fires timeout when no signals abort', async () => {
    vi.useFakeTimers();
    const combined = combineSignals([], 1000);
    expect(combined.aborted).toBe(false);
    vi.advanceTimersByTime(1000);
    await Promise.resolve(); // flush microtask from setTimeout callback
    expect(combined.aborted).toBe(true);
  });

  it('returns immediately aborted signal if input signal is already aborted', () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error('pre-aborted'));
    const combined = combineSignals([ctrl.signal], 5000);
    expect(combined.aborted).toBe(true);
  });

  it('aborts with signal reason when input signal fires before timeout', async () => {
    vi.useFakeTimers();
    const ctrl = new AbortController();
    const combined = combineSignals([ctrl.signal], 5000);
    const reason = new Error('user-cancel');
    ctrl.abort(reason);
    await Promise.resolve();
    expect(combined.aborted).toBe(true);
    expect(combined.reason).toBe(reason);
  });

  it('clears timer when signal fires (no timer leak)', async () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const ctrl = new AbortController();
    combineSignals([ctrl.signal], 5000);
    ctrl.abort();
    await Promise.resolve();
    expect(clearSpy).toHaveBeenCalled();
  });

  it('handles undefined entries in signals array', async () => {
    vi.useFakeTimers();
    const combined = combineSignals([undefined, undefined], 500);
    expect(combined.aborted).toBe(false);
    vi.advanceTimersByTime(500);
    await Promise.resolve();
    expect(combined.aborted).toBe(true);
  });

  it('removes event listeners from all signals when signal fires', async () => {
    vi.useFakeTimers();
    const ctrl = new AbortController();
    const removeSpy = vi.spyOn(ctrl.signal, 'removeEventListener');
    combineSignals([ctrl.signal], 5000);
    ctrl.abort();
    await Promise.resolve();
    expect(removeSpy).toHaveBeenCalled();
  });
});
