import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UnloadHandler } from '../../src/recording/unload-handler.js';
import type { SessionRecorderConfig } from '../../src/config/types.js';
import { resolveConfig } from '../../src/config/resolve.js';

function makeConfig(endpoint?: string): SessionRecorderConfig {
  return resolveConfig(endpoint ? { storage: { remote: { endpoint } } } : {});
}

function makeShadowBuffer(events: unknown[] = []) {
  return { drain: vi.fn(() => [...events]) };
}

function makeWorker() {
  return { postMessage: vi.fn() };
}

function dispatchPagehide(persisted: boolean): void {
  const e = new Event('pagehide') as Event & { persisted: boolean };
  Object.defineProperty(e, 'persisted', { value: persisted });
  window.dispatchEvent(e);
}

function dispatchVisibilityChange(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.stubGlobal('navigator', {
    ...navigator,
    sendBeacon: vi.fn(() => true),
  });
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('UnloadHandler — pagehide (persisted)', () => {
  it('returns early without writing localStorage when persisted === true', () => {
    const handler = new UnloadHandler();
    const buf = makeShadowBuffer([{ type: 'pointer' }]);
    const worker = makeWorker();
    handler.install('sess-1', 1000, 'https://example.com', makeConfig(), buf as any, worker as any, null as any);

    dispatchPagehide(true);

    expect(localStorage.getItem('sr-recovery-sess-1')).toBeNull();
    expect(buf.drain).not.toHaveBeenCalled();
    expect(worker.postMessage).not.toHaveBeenCalled();
    handler.uninstall();
  });
});

describe('UnloadHandler — pagehide (not persisted, empty buffer)', () => {
  it('writes nothing to localStorage when shadow buffer is empty', () => {
    const handler = new UnloadHandler();
    const buf = makeShadowBuffer([]);
    handler.install('sess-1', 1000, 'https://example.com', makeConfig(), buf as any, makeWorker() as any, null as any);

    dispatchPagehide(false);

    expect(localStorage.getItem('sr-recovery-sess-1')).toBeNull();
    handler.uninstall();
  });
});

describe('UnloadHandler — pagehide (not persisted, events present)', () => {
  it('writes localStorage marker with correct sessionId and events', () => {
    const handler = new UnloadHandler();
    const events = [{ type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 100 }];
    const buf = makeShadowBuffer(events);
    handler.install('sess-abc', 1000, 'https://example.com', makeConfig(), buf as any, makeWorker() as any, null as any);

    dispatchPagehide(false);

    const raw = localStorage.getItem('sr-recovery-sess-abc');
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.sessionId).toBe('sess-abc');
    expect(parsed.startedAt).toBe(1000);
    expect(parsed.url).toBe('https://example.com');
    expect(parsed.events).toEqual(events);
    expect(typeof parsed.interruptedAt).toBe('number');
    handler.uninstall();
  });

  it('calls worker.postMessage({ type: "flush" }) when events are present', () => {
    const handler = new UnloadHandler();
    const events = [{ type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 100 }];
    const buf = makeShadowBuffer(events);
    const worker = makeWorker();
    handler.install('sess-pm', 1000, 'https://example.com', makeConfig(), buf as any, worker as any, null as any);

    dispatchPagehide(false);

    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'flush' });
    handler.uninstall();
  });

  it('calls sendBeacon only when config.storage.remote?.endpoint is set', () => {
    const handlerWith = new UnloadHandler();
    const buf1 = makeShadowBuffer([{ type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 1 }]);
    handlerWith.install('s1', 1000, 'https://example.com', makeConfig('https://api.example.com/collect'), buf1 as any, null, null as any);
    dispatchPagehide(false);
    expect(navigator.sendBeacon).toHaveBeenCalledWith(
      'https://api.example.com/collect',
      expect.any(Blob),
    );
    handlerWith.uninstall();

    (navigator.sendBeacon as ReturnType<typeof vi.fn>).mockClear();

    const handlerWithout = new UnloadHandler();
    const buf2 = makeShadowBuffer([{ type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 2 }]);
    handlerWithout.install('s2', 1000, 'https://example.com', makeConfig(), buf2 as any, null, null as any);
    dispatchPagehide(false);
    expect(navigator.sendBeacon).not.toHaveBeenCalled();
    handlerWithout.uninstall();
  });

  it('swallows QuotaExceededError from localStorage.setItem; sendBeacon still attempted', () => {
    const handler = new UnloadHandler();
    const buf = makeShadowBuffer([{ type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 1 }]);
    handler.install('sess-q', 1000, 'https://example.com', makeConfig('https://api.example.com/collect'), buf as any, null, null as any);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('QuotaExceededError');
    });

    expect(() => dispatchPagehide(false)).not.toThrow();
    expect(navigator.sendBeacon).toHaveBeenCalled(); // still attempted despite localStorage failure
    handler.uninstall();
  });

  it('postMessage is not called when worker is null', () => {
    const handler = new UnloadHandler();
    const buf = makeShadowBuffer([{ type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 1 }]);
    expect(() => {
      handler.install('sess-null-w', 1000, 'https://example.com', makeConfig(), buf as any, null, null as any);
      dispatchPagehide(false);
    }).not.toThrow();
    handler.uninstall();
  });
});

describe('UnloadHandler — visibilitychange', () => {
  it('posts { type: "flush" } to the worker when document becomes hidden', () => {
    const handler = new UnloadHandler();
    const worker = makeWorker();
    handler.install('sess-v', 1000, 'https://example.com', makeConfig(), makeShadowBuffer() as any, worker as any, null as any);

    dispatchVisibilityChange(true);

    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'flush' });
    handler.uninstall();
  });

  it('does not post when document is not hidden', () => {
    const handler = new UnloadHandler();
    const worker = makeWorker();
    handler.install('sess-v', 1000, 'https://example.com', makeConfig(), makeShadowBuffer() as any, worker as any, null as any);

    dispatchVisibilityChange(false);

    expect(worker.postMessage).not.toHaveBeenCalled();
    handler.uninstall();
  });
});

describe('UnloadHandler — uninstall()', () => {
  it('removes all listeners so pagehide and visibilitychange no longer fire callbacks', () => {
    const handler = new UnloadHandler();
    const buf = makeShadowBuffer([{ type: 'pointer', kind: 'pointerdown', targetNodeId: 1, retargeted: false, ts: 1 }]);
    const worker = makeWorker();
    handler.install('sess-u', 1000, 'https://example.com', makeConfig(), buf as any, worker as any, null as any);

    handler.uninstall();

    dispatchPagehide(false);
    dispatchVisibilityChange(true);

    expect(localStorage.getItem('sr-recovery-sess-u')).toBeNull();
    expect(worker.postMessage).not.toHaveBeenCalled();
  });
});

describe('UnloadHandler — metadata parameter + two-level setItem fallback', () => {
  let handler: UnloadHandler;
  const sessionId = 'test-sess-unload';
  const startedAt = 1000;
  const url = 'https://example.com';

  const mockConfig = {
    storage: {},
  } as unknown as import('../../src/config/types.js').SessionRecorderConfig;

  const mockBuffer = {
    drain: () => [{ type: 'pointer', kind: 'pointerdown', targetNodeId: 1, x: 0, y: 0, retargeted: false, ts: 1 }],
  } as unknown as import('../../src/recording/shadow-buffer.js').ShadowBuffer;

  function dispatchPagehideMeta(persisted = false) {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }));
  }

  beforeEach(() => {
    handler = new UnloadHandler();
    localStorage.clear();
  });

  afterEach(() => {
    handler.uninstall();
    localStorage.clear();
  });

  it('includes metadata in recovery marker when non-empty', () => {
    const meta = { env: 'prod', build: '1.0' };
    handler.install(sessionId, startedAt, url, mockConfig, mockBuffer, null, meta);
    dispatchPagehideMeta(false);

    const raw = localStorage.getItem(`sr-recovery-${sessionId}`);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.metadata).toEqual(meta);
  });

  it('omits metadata field when metadata object is empty', () => {
    handler.install(sessionId, startedAt, url, mockConfig, mockBuffer, null, {});
    dispatchPagehideMeta(false);

    const raw = localStorage.getItem(`sr-recovery-${sessionId}`);
    const parsed = JSON.parse(raw!);
    expect('metadata' in parsed).toBe(false);
  });

  it('falls back to marker without metadata when JSON.stringify throws (circular ref in metadata)', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    handler.install(sessionId, startedAt, url, mockConfig, mockBuffer, null, circular);
    dispatchPagehideMeta(false);

    const raw = localStorage.getItem(`sr-recovery-${sessionId}`);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect('metadata' in parsed).toBe(false);
    expect(Array.isArray(parsed.events)).toBe(true);
  });

  it('retries without metadata on QuotaExceededError from setItem (with metadata)', () => {
    const meta = { env: 'prod' };
    handler.install(sessionId, startedAt, url, mockConfig, mockBuffer, null, meta);

    let callCount = 0;
    const origSetItem = localStorage.setItem.bind(localStorage);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
      callCount++;
      if (callCount === 1) throw new DOMException('QuotaExceededError');
      origSetItem(key, value);
    });

    dispatchPagehideMeta(false);

    const raw = localStorage.getItem(`sr-recovery-${sessionId}`);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect('metadata' in parsed).toBe(false);
    expect(Array.isArray(parsed.events)).toBe(true);
  });

  it('reads live metadata state at pagehide time (by-reference)', () => {
    const meta: Record<string, unknown> = { env: 'prod' };
    handler.install(sessionId, startedAt, url, mockConfig, mockBuffer, null, meta);

    meta['build'] = '2.0';

    dispatchPagehideMeta(false);

    const raw = localStorage.getItem(`sr-recovery-${sessionId}`);
    const parsed = JSON.parse(raw!);
    expect(parsed.metadata).toEqual({ env: 'prod', build: '2.0' });
  });
});
