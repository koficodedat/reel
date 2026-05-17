import { describe, it, expect, vi } from 'vitest';
import { ReplayClock } from '../../src/clock.js';

function makeClock(startMs = 0) {
  let now = startMs;
  const frames: Array<() => void> = [];
  const getNow = () => now;
  const scheduleFrame = (cb: () => void) => { frames.push(cb); };
  const advanceMs = (ms: number) => { now += ms; };
  const flush = () => { const cbs = frames.splice(0); cbs.forEach(c => c()); };
  const clock = new ReplayClock({ getNow, scheduleFrame });
  return { clock, advanceMs, flush, getNow };
}

describe('ReplayClock', () => {
  it('getTime() returns 0 when not started', () => {
    const { clock } = makeClock();
    expect(clock.getTime()).toBe(0);
  });

  it('getTime() advances at 1× speed after play()', () => {
    const { clock, advanceMs } = makeClock();
    clock.play();
    advanceMs(500);
    expect(clock.getTime()).toBe(500);
  });

  it('getTime() advances at 2× speed', () => {
    const { clock, advanceMs } = makeClock();
    clock.setSpeed(2);
    clock.play();
    advanceMs(300);
    expect(clock.getTime()).toBe(600);
  });

  it('getTime() advances at 0.5× speed', () => {
    const { clock, advanceMs } = makeClock();
    clock.setSpeed(0.5);
    clock.play();
    advanceMs(400);
    expect(clock.getTime()).toBe(200);
  });

  it('pause() freezes getTime()', () => {
    const { clock, advanceMs } = makeClock();
    clock.play();
    advanceMs(200);
    clock.pause();
    const frozenAt = clock.getTime();
    advanceMs(1000);
    expect(clock.getTime()).toBe(frozenAt);
  });

  it('play() after pause() resumes from correct position without jump', () => {
    const { clock, advanceMs } = makeClock();
    clock.play();
    advanceMs(200);
    clock.pause();
    advanceMs(999); // wall time passes while paused
    clock.play();
    advanceMs(100);
    expect(clock.getTime()).toBe(300); // 200 before pause + 100 after
  });

  it('setSpeed() mid-playback rebases without discontinuity', () => {
    const { clock, advanceMs } = makeClock();
    clock.play();
    advanceMs(100); // sessionTime = 100 at 1×
    clock.setSpeed(2);
    advanceMs(100); // sessionTime = 100 + 200 = 300 at 2×
    expect(clock.getTime()).toBe(300);
  });

  it('setSpeed() while paused takes effect when play() resumes', () => {
    const { clock, advanceMs } = makeClock();
    clock.setSpeed(2);
    clock.play();
    advanceMs(300);
    expect(clock.getTime()).toBe(600); // 300ms wall × 2× speed
  });

  it('maxCatchUpMs clamp: large wall delta capped at 5000ms of session time', () => {
    const { clock, advanceMs } = makeClock();
    clock.play();
    advanceMs(60_000); // far beyond maxCatchUpMs
    expect(clock.getTime()).toBe(5000); // cap is 5000ms of session time regardless of wall time
  });

  it('setTime() repositions the clock', () => {
    const { clock } = makeClock();
    clock.setTime(1234);
    expect(clock.getTime()).toBe(1234);
  });

  it('setTime() while running repositions without jump', () => {
    const { clock, advanceMs } = makeClock();
    clock.play();
    advanceMs(500);
    clock.setTime(1000);
    advanceMs(200);
    expect(clock.getTime()).toBe(1200); // repositioned to 1000, then 200ms more at 1×
  });

  it('onTick fires on each scheduled frame while running', () => {
    const { clock, flush } = makeClock();
    const ticks = vi.fn();
    clock.onTick(ticks);
    clock.play();
    flush(); // first rAF fires → onTick → schedules next
    flush(); // second
    expect(ticks).toHaveBeenCalledTimes(2);
  });

  it('no more ticks after pause()', () => {
    const { clock, flush } = makeClock();
    const ticks = vi.fn();
    clock.onTick(ticks);
    clock.play();
    flush();
    clock.pause();
    flush(); // rAF fires but clock is paused — no re-schedule
    expect(ticks).toHaveBeenCalledTimes(1);
  });
});
