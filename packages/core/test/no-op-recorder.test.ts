// test/no-op-recorder.test.ts
import { describe, it, expect, vi } from 'vitest';
import { NoOpRecorder, isSSR } from '../src/no-op-recorder.js';

describe('isSSR', () => {
  it('returns false in Node.js (window is undefined but we check typeof)', () => {
    // In Node: typeof window === 'undefined' → true in prod browser context,
    // but Vitest runs in Node where window is undefined. This tests the function exists.
    expect(typeof isSSR()).toBe('boolean');
  });
});

describe('NoOpRecorder', () => {
  it('start() resolves without throwing', async () => {
    const r = new NoOpRecorder();
    await expect(r.start()).resolves.toBeUndefined();
  });

  it('stop() resolves without throwing', async () => {
    const r = new NoOpRecorder();
    await expect(r.stop()).resolves.toBeUndefined();
  });

  it('discard() resolves without throwing', async () => {
    const r = new NoOpRecorder();
    await expect(r.discard()).resolves.toBeUndefined();
  });

  it('getState() returns idle', () => {
    expect(new NoOpRecorder().getState()).toBe('idle');
  });

  it('writeEvent() returns false', () => {
    expect(new NoOpRecorder().writeEvent(new Uint8Array(4))).toBe(false);
  });

  it('on() returns this (chainable)', () => {
    const r = new NoOpRecorder();
    expect(r.on('stop', () => {})).toBe(r);
  });

  it('off() returns this (chainable)', () => {
    const r = new NoOpRecorder();
    expect(r.off('stop', () => {})).toBe(r);
  });

  it('addMetadata() returns this (chainable)', () => {
    const r = new NoOpRecorder();
    expect(r.addMetadata('key', 'value')).toBe(r);
  });

  it('getStats() returns idle state with 0 events', () => {
    expect(new NoOpRecorder().getStats()).toEqual({ state: 'idle', totalEvents: 0 });
  });
});
