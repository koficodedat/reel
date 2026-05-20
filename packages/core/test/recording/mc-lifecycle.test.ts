import { describe, it, expect, vi, afterEach } from 'vitest';
import { MCLifecycleHandler } from '../../src/recording/mc-lifecycle.js';

function makeBuffer() {
  return { flushTick: vi.fn() };
}

function dispatchVisibilityChange(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

function dispatchPagehide(persisted: boolean): void {
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }));
}

function dispatchPageshow(persisted: boolean): void {
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MCLifecycleHandler — visibilitychange', () => {
  it('calls flushTick when document becomes hidden', () => {
    const buf = makeBuffer();
    const h = new MCLifecycleHandler();
    h.install(buf as any);

    dispatchVisibilityChange(true);

    expect(buf.flushTick).toHaveBeenCalledOnce();
    h.uninstall();
  });

  it('does not call flushTick when document becomes visible', () => {
    const buf = makeBuffer();
    const h = new MCLifecycleHandler();
    h.install(buf as any);

    dispatchVisibilityChange(false);

    expect(buf.flushTick).not.toHaveBeenCalled();
    h.uninstall();
  });
});

describe('MCLifecycleHandler — pagehide', () => {
  it('calls flushTick on pagehide when NOT persisted (hard unload)', () => {
    const buf = makeBuffer();
    const h = new MCLifecycleHandler();
    h.install(buf as any);

    dispatchPagehide(false);

    expect(buf.flushTick).toHaveBeenCalledOnce();
    h.uninstall();
  });

  it('does not call flushTick on pagehide when persisted (bfcache freeze)', () => {
    const buf = makeBuffer();
    const h = new MCLifecycleHandler();
    h.install(buf as any);

    dispatchPagehide(true);

    expect(buf.flushTick).not.toHaveBeenCalled();
    h.uninstall();
  });
});

describe('MCLifecycleHandler — pageshow', () => {
  it('calls flushTick on pageshow when persisted (bfcache restore)', () => {
    const buf = makeBuffer();
    const h = new MCLifecycleHandler();
    h.install(buf as any);

    dispatchPageshow(true);

    expect(buf.flushTick).toHaveBeenCalledOnce();
    h.uninstall();
  });

  it('does not call flushTick on pageshow when not persisted (normal navigation)', () => {
    const buf = makeBuffer();
    const h = new MCLifecycleHandler();
    h.install(buf as any);

    dispatchPageshow(false);

    expect(buf.flushTick).not.toHaveBeenCalled();
    h.uninstall();
  });
});

describe('MCLifecycleHandler — uninstall()', () => {
  it('removes all listeners — no callbacks after uninstall', () => {
    const buf = makeBuffer();
    const h = new MCLifecycleHandler();
    h.install(buf as any);

    h.uninstall();

    dispatchVisibilityChange(true);
    dispatchPagehide(false);
    dispatchPageshow(true);

    expect(buf.flushTick).not.toHaveBeenCalled();
  });

  it('uninstall is idempotent — calling twice does not throw', () => {
    const buf = makeBuffer();
    const h = new MCLifecycleHandler();
    h.install(buf as any);

    h.uninstall();
    expect(() => h.uninstall()).not.toThrow();
  });
});
