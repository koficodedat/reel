import { describe, it, expect, vi } from 'vitest';
import { Scheduler, hasTs, type SchedulerOptions } from '../../src/scheduler.js';
import type { RecordingEvent } from '@reel/core';

function makeScheduler(overrides?: Partial<SchedulerOptions>) {
  const onEvent = vi.fn<[RecordingEvent], void>();
  const onBuffering = vi.fn();
  const onBufferingResolved = vi.fn();
  const onEnded = vi.fn();
  const s = new Scheduler({ onEvent, onBuffering, onBufferingResolved, onEnded, ...overrides });
  return { s, onEvent, onBuffering, onBufferingResolved, onEnded };
}

const scrollAt = (ts: number, id = 1): RecordingEvent =>
  ({ type: 'scroll', targetNodeId: id, x: 0, y: 0, ts });

describe('hasTs', () => {
  it('returns true for timestamped events', () => {
    expect(hasTs({ type: 'scroll', targetNodeId: 1, x: 0, y: 0, ts: 100 })).toBe(true);
  });
  it('returns false for structural events without ts', () => {
    expect(hasTs({ type: 'node-removed', nodeId: 1 })).toBe(false);
    expect(hasTs({ type: 'node-added', nodeId: 1, parentId: 0, nextSiblingId: null, serialized: { nodeType: 1, nodeId: 1, tagName: 'div' } })).toBe(false);
  });
});

describe('Scheduler.tick', () => {
  it('dispatches events with sessionTime <= currentTime', () => {
    const { s, onEvent } = makeScheduler();
    s.push([scrollAt(1000), scrollAt(2000)], 2000);
    s.tick(500); // sessionTime of first = 0, second = 1000
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent.mock.calls[0]?.[0]).toMatchObject({ ts: 1000 });
  });

  it('dispatches structural events (no ts) immediately regardless of clock', () => {
    const { s, onEvent } = makeScheduler();
    const structural: RecordingEvent = { type: 'node-removed', nodeId: 5 };
    s.push([structural], 0);
    s.tick(0); // even at t=0, structural event fires
    expect(onEvent).toHaveBeenCalledWith(structural);
  });

  it('holds back events with sessionTime > currentTime', () => {
    const { s, onEvent } = makeScheduler();
    s.push([scrollAt(2000)], 2000);
    s.setT0(1000); // sessionTime = 2000-1000 = 1000
    s.tick(500); // 1000 > 500, so not dispatched
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('fires onBuffering when queue empty and not exhausted', () => {
    const { s, onBuffering } = makeScheduler();
    s.tick(0);
    expect(onBuffering).toHaveBeenCalledTimes(1);
  });

  it('fires onEnded when queue empty AND exhausted', () => {
    const { s, onEnded, onBuffering } = makeScheduler();
    s.markExhausted();
    s.tick(0);
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(onBuffering).not.toHaveBeenCalled();
  });

  it('fires onEnded exactly once even when tick is called again', () => {
    const { s, onEnded } = makeScheduler();
    s.markExhausted();
    s.tick(0);
    s.tick(0); // second tick — should not fire again
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it('does not fire onBuffering more than once per buffering episode', () => {
    const { s, onBuffering } = makeScheduler();
    s.tick(0);
    s.tick(0);
    expect(onBuffering).toHaveBeenCalledTimes(1);
  });

  it('push auto-derives t0 from first event with ts > 0', () => {
    const { s, onEvent } = makeScheduler();
    s.push([scrollAt(5000), scrollAt(6000)], 6000);
    // t0 should be auto-set to 5000; sessionTimes are 0 and 1000
    s.tick(0); // dispatches first (sessionTime=0), holds back second (sessionTime=1000)
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent.mock.calls[0]?.[0]).toMatchObject({ ts: 5000 });
  });
});

describe('Scheduler buffering hysteresis', () => {
  it('fires onBufferingResolved when bufferedUntil >= currentTime + 1000ms', () => {
    const { s, onBufferingResolved } = makeScheduler();
    s.tick(0); // enters buffering
    // push events covering t0+2000 = 2000ms, covering currentTime(0)+lowWaterMs(1000)
    s.setT0(0);
    s.push([scrollAt(2000)], 2000); // bufferedUntil = 2000 - 0 = 2000
    // 2000 >= 0 + 1000 → resolved
    expect(onBufferingResolved).toHaveBeenCalledTimes(1);
  });

  it('does not resolve buffering before lowWaterMs threshold', () => {
    const { s, onBufferingResolved } = makeScheduler();
    s.tick(0);
    s.setT0(0);
    s.push([scrollAt(500)], 500); // bufferedUntil = 500, need >= 1000
    expect(onBufferingResolved).not.toHaveBeenCalled();
  });

  it('fires onBufferingResolved at the exact threshold (>=)', () => {
    const { s, onBufferingResolved } = makeScheduler();
    s.setT0(0);
    s.tick(0); // enters buffering, lastCurrentTime=0
    s.push([scrollAt(1000)], 1000); // bufferedUntil = 1000 - 0 = 1000, exactly 0 + 1000
    expect(onBufferingResolved).toHaveBeenCalledTimes(1); // >= not just >
  });
});

describe('Scheduler.reset', () => {
  it('clears queue, t0, exhausted, and buffering state', () => {
    const { s, onBuffering } = makeScheduler();
    s.push([scrollAt(1000)], 1000);
    s.tick(0);
    s.reset();
    expect(s.getBufferedUntil()).toBe(0); // verify bufferedUntil also cleared
    // After reset, tick should enter buffering again (queue empty, not exhausted)
    s.tick(0);
    expect(onBuffering).toHaveBeenCalledTimes(2);
  });
});

describe('O(1) dequeue and per-frame budget', () => {
  it('respects maxEventsPerTick: dispatches at most N events per tick', () => {
    const dispatched: RecordingEvent[] = [];
    const s = new Scheduler({
      onEvent: e => dispatched.push(e),
      onBuffering: () => {},
      onBufferingResolved: () => {},
      onEnded: () => {},
      maxEventsPerTick: 3,
    });
    const events: RecordingEvent[] = Array.from({ length: 10 }, (_, i) => ({
      type: 'attr-change' as const,
      nodeId: 1,
      name: 'class',
      value: String(i),
      ts: i + 1,
    }));
    s.push(events, 0);
    s.tick(20); // all 10 events are due, budget is 3
    expect(dispatched.length).toBe(3);
    s.tick(20);
    expect(dispatched.length).toBe(6);
    s.tick(20);
    expect(dispatched.length).toBe(9);
    s.tick(20);
    expect(dispatched.length).toBe(10);
  });

  it('does not fire onBuffering when budget cap is hit mid-queue', () => {
    const buffering = vi.fn();
    const s = new Scheduler({
      onEvent: () => {},
      onBuffering: buffering,
      onBufferingResolved: () => {},
      onEnded: () => {},
      maxEventsPerTick: 3,
    });
    const events: RecordingEvent[] = Array.from({ length: 10 }, (_, i) => ({
      type: 'attr-change' as const,
      nodeId: 1,
      name: 'x',
      value: String(i),
      ts: i + 1,
    }));
    s.push(events, 0);
    s.tick(20); // budget 3, queue has 10 — hits cap, 7 remain
    expect(buffering).not.toHaveBeenCalled();
    // Drain remaining
    s.tick(20); s.tick(20); s.tick(20);
    expect(buffering).toHaveBeenCalledTimes(1); // fires once queue is truly empty
  });
});
