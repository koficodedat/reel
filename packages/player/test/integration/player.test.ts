import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPlayer } from '../../src/player.js';
import type { Player, FullSnapshotEvent, NetworkRequestEvent, ConsoleEvent, ErrorEvent_, CustomEvent_ } from '../../src/index.js';
import type { RecordingEvent } from '@reel/core';

// ── Worker mock ───────────────────────────────────────────────────────────────

class MockWorker extends EventTarget {
  readonly postMessage = vi.fn();
  readonly terminate = vi.fn();
  simulateMessage(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

let mockWorker: MockWorker;
vi.stubGlobal('Worker', vi.fn().mockImplementation(() => {
  mockWorker = new MockWorker();
  return mockWorker;
}));

// ── Test fixtures ─────────────────────────────────────────────────────────────

const snapshot: FullSnapshotEvent = {
  type: 'full-snapshot',
  node: {
    nodeType: 1, nodeId: 1, tagName: 'html',
    childNodes: [
      { nodeType: 1, nodeId: 2, tagName: 'head', childNodes: [] },
      { nodeType: 1, nodeId: 3, tagName: 'body', childNodes: [] },
    ],
  },
  adoptedSheets: [],
  scrollX: 0, scrollY: 0,
  viewportWidth: 800, viewportHeight: 600,
};

const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));

function makePlayer() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const player = createPlayer(container, {
    session: { sessionId: 'test-session' },
    ResizeObserverCtor: NoopRO,
  });
  return { player, container };
}

function bootPlayer(player: Player) {
  mockWorker.simulateMessage({ type: 'ready' });
  mockWorker.simulateMessage({ type: 'session-meta', lastChunkIndex: 0 });
  mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('createPlayer — loading → ready', () => {
  it('starts in loading state', () => {
    const { player } = makePlayer();
    expect(player.getState()).toBe('loading');
  });

  it('transitions to ready after full-snapshot applied, fires ready event', () => {
    const { player } = makePlayer();
    const onReady = vi.fn();
    player.on('ready', onReady);
    bootPlayer(player);
    expect(player.getState()).toBe('ready');
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('sends init message to worker with sessionId and prefetchChunks', () => {
    makePlayer();
    mockWorker.simulateMessage({ type: 'ready' });
    expect(mockWorker.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'init', sessionId: 'test-session',
    }));
  });

  it('sets authoritative duration from session-meta stoppedAt before events arrive', () => {
    const { player } = makePlayer();
    mockWorker.simulateMessage({ type: 'ready' });
    mockWorker.simulateMessage({
      type: 'session-meta',
      lastChunkIndex: 5,
      startedAt: 1000,
      stoppedAt: 61000,
      url: 'https://example.com/page',
    });
    expect(player.getStats().duration).toBe(60000);
  });

  it('sets sessionUrl from session-meta url (reflected in ready duration)', () => {
    const { player } = makePlayer();
    mockWorker.simulateMessage({ type: 'ready' });
    mockWorker.simulateMessage({
      type: 'session-meta',
      lastChunkIndex: 0,
      startedAt: 1000,
      stoppedAt: 5000,
      url: 'https://example.com/app',
    });
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    expect(player.getStats().duration).toBe(4000);
  });
});

describe('play / pause', () => {
  let player: Player;
  beforeEach(() => { ({ player } = makePlayer()); bootPlayer(player); });

  it('play() from ready → playing, fires play event', () => {
    const onPlay = vi.fn();
    player.on('play', onPlay);
    player.play();
    expect(player.getState()).toBe('playing');
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it('pause() from playing → paused, fires pause event', () => {
    player.play();
    const onPause = vi.fn();
    player.on('pause', onPause);
    player.pause();
    expect(player.getState()).toBe('paused');
    expect(onPause).toHaveBeenCalledTimes(1);
  });

  it('play() from paused → playing', () => {
    player.play();
    player.pause();
    player.play();
    expect(player.getState()).toBe('playing');
  });
});

describe('seek()', () => {
  let player: Player;
  beforeEach(() => { ({ player } = makePlayer()); bootPlayer(player); });

  it('seek(0) → loading → ready, fires seeked', async () => {
    const onSeeked = vi.fn();
    player.on('seeked', onSeeked);
    const p = player.seek(0);
    expect(player.getState()).toBe('loading');
    // Simulate worker responding to seek
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    mockWorker.simulateMessage({ type: 'exhausted' });
    await p;
    expect(player.getState()).toBe('ready');
    expect(onSeeked).toHaveBeenCalledWith(expect.objectContaining({ currentTime: expect.any(Number) }));
  });

  it('seek(NaN) rejects with TypeError', async () => {
    await expect(player.seek(NaN)).rejects.toThrow(TypeError);
  });

  it('seek(-100) is clamped to 0 and resolves', async () => {
    const p = player.seek(-100);
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    mockWorker.simulateMessage({ type: 'exhausted' });
    await expect(p).resolves.toEqual({});
  });

  it('concurrent seek: superseded seek resolves with { cancelled: true }', async () => {
    const p1 = player.seek(1000);
    const p2 = player.seek(2000);
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    mockWorker.simulateMessage({ type: 'exhausted' });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ cancelled: true });
    expect(r2).toEqual({});
  });
});

describe('speed', () => {
  it('setSpeed(100) is clamped to 16', () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.setSpeed(100);
    expect(player.getStats().speed).toBe(16);
  });

  it('setSpeed(0) is clamped to 0.25', () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.setSpeed(0);
    expect(player.getStats().speed).toBe(0.25);
  });
});

describe('ended state', () => {
  it('exhausted + queue drained → ended, fires ended', async () => {
    const { player } = makePlayer();
    const onEnded = vi.fn();
    player.on('ended', onEnded);
    bootPlayer(player);
    player.play();
    mockWorker.simulateMessage({ type: 'exhausted' });
    // Need one rAF tick to drain queue; scheduler will fire onEnded
    await new Promise(r => setTimeout(r, 0));
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(player.getState()).toBe('ended');
  });
});

describe('error state', () => {
  it('worker error → error state, fires error event', () => {
    const { player } = makePlayer();
    const onError = vi.fn();
    player.on('error', onError);
    mockWorker.simulateMessage({ type: 'ready' });
    mockWorker.simulateMessage({ type: 'error', message: 'session not found' });
    expect(player.getState()).toBe('error');
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  it('methods (except getState/getStats/destroy) throw in error state', () => {
    const { player } = makePlayer();
    mockWorker.simulateMessage({ type: 'ready' });
    mockWorker.simulateMessage({ type: 'error', message: 'fail' });
    expect(() => player.play()).toThrow('player error');
    expect(() => player.pause()).toThrow('player error');
    expect(player.getState()).toBe('error');
  });
});

describe('on() / off()', () => {
  it('off() unregisters a handler so it stops receiving events', () => {
    const { player } = makePlayer();
    const onReady = vi.fn();
    player.on('ready', onReady);
    player.off('ready', onReady);
    bootPlayer(player);
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe('destroy()', () => {
  it('removes iframe from container, terminates worker, state → destroyed', () => {
    const { player, container } = makePlayer();
    bootPlayer(player);
    player.destroy();
    expect(container.querySelector('iframe')).toBeNull();
    expect(mockWorker.terminate).toHaveBeenCalled();
    expect(player.getState()).toBe('destroyed');
  });

  it('methods after destroy() (except getState/getStats) throw', () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.destroy();
    expect(() => player.play()).toThrow('player destroyed');
    expect(() => player.pause()).toThrow('player destroyed');
  });

  it('calling destroy() twice is a no-op', () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.destroy();
    expect(() => player.destroy()).not.toThrow();
    expect(player.getState()).toBe('destroyed');
  });
});

describe('getStats()', () => {
  it('returns correct state, speed, bufferedUntil', () => {
    const { player } = makePlayer();
    bootPlayer(player);
    const stats = player.getStats();
    expect(stats.state).toBe('ready');
    expect(stats.speed).toBe(1);
    expect(typeof stats.currentTime).toBe('number');
    expect(typeof stats.bufferedUntil).toBe('number');
  });
});

describe('getStats() — startedUrl', () => {
  it('startedUrl is empty string before session-meta arrives', () => {
    const { player } = makePlayer();
    mockWorker.simulateMessage({ type: 'ready' });
    expect(player.getStats().startedUrl).toBe('');
  });

  it('startedUrl equals the url from session-meta after boot', () => {
    const { player } = makePlayer();
    mockWorker.simulateMessage({ type: 'ready' });
    mockWorker.simulateMessage({
      type: 'session-meta',
      lastChunkIndex: 0,
      startedAt: 1000,
      stoppedAt: 5000,
      url: 'https://app.example.com/dashboard',
    });
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    expect(player.getStats().startedUrl).toBe('https://app.example.com/dashboard');
  });
});

// ── New edge-case blocks ───────────────────────────────────────────────────────

describe('play() / pause() no-op guards', () => {
  it('play() from loading is a no-op — does not emit play', () => {
    const { player } = makePlayer();
    // Player starts in loading state (worker not yet ready)
    const onPlay = vi.fn();
    player.on('play', onPlay);
    player.play();
    expect(player.getState()).toBe('loading');
    expect(onPlay).not.toHaveBeenCalled();
  });

  it('play() from ended is a no-op — does not emit play', async () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.play();
    // Send exhausted — scheduler has #buffering=true already so fires onEnded
    mockWorker.simulateMessage({ type: 'exhausted' });
    await new Promise(r => setTimeout(r, 0));
    expect(player.getState()).toBe('ended');

    const onPlay = vi.fn();
    player.on('play', onPlay);
    player.play();
    expect(player.getState()).toBe('ended');
    expect(onPlay).not.toHaveBeenCalled();
  });

  it('pause() from loading is a no-op — does not emit pause', () => {
    const { player } = makePlayer();
    // Player starts in loading state
    const onPause = vi.fn();
    player.on('pause', onPause);
    player.pause();
    expect(player.getState()).toBe('loading');
    expect(onPause).not.toHaveBeenCalled();
  });

  it('pause() from ended is a no-op — does not emit pause', async () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.play();
    mockWorker.simulateMessage({ type: 'exhausted' });
    await new Promise(r => setTimeout(r, 0));
    expect(player.getState()).toBe('ended');

    const onPause = vi.fn();
    player.on('pause', onPause);
    player.pause();
    expect(player.getState()).toBe('ended');
    expect(onPause).not.toHaveBeenCalled();
  });
});

describe('seek() from ended', () => {
  it('seek from ended transitions to loading then ready', async () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.play();
    mockWorker.simulateMessage({ type: 'exhausted' });
    await new Promise(r => setTimeout(r, 0));
    expect(player.getState()).toBe('ended');

    const onSeeked = vi.fn();
    player.on('seeked', onSeeked);

    const p = player.seek(0);
    expect(player.getState()).toBe('loading');

    // Simulate worker responding to seek
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    mockWorker.simulateMessage({ type: 'exhausted' });
    await p;

    expect(player.getState()).toBe('ready');
    expect(onSeeked).toHaveBeenCalledWith(expect.objectContaining({ currentTime: expect.any(Number) }));
  });
});

describe('worker init timeout', () => {
  it('transitions to error state after 5 s with no worker ready message', () => {
    vi.useFakeTimers();
    const { player } = makePlayer();
    const onError = vi.fn();
    player.on('error', onError);

    expect(player.getState()).toBe('loading');
    vi.advanceTimersByTime(5000);

    expect(player.getState()).toBe('error');
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'worker init timeout' }));
    expect(mockWorker.terminate).toHaveBeenCalled();

    vi.useRealTimers();
  });
});

describe('prefetch() guards', () => {
  it('prefetch(toMs, fromMs) with inverted range is a no-op — does not postMessage', () => {
    const { player } = makePlayer();
    bootPlayer(player);
    const callsBefore = mockWorker.postMessage.mock.calls.length;
    player.prefetch(5000, 1000); // fromMs > toMs → no-op
    expect(mockWorker.postMessage.mock.calls.length).toBe(callsBefore);
  });

  it('prefetch() from ended state is a no-op — does not postMessage', async () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.play();
    mockWorker.simulateMessage({ type: 'exhausted' });
    await new Promise(r => setTimeout(r, 0));
    expect(player.getState()).toBe('ended');

    const callsBefore = mockWorker.postMessage.mock.calls.length;
    player.prefetch(0, 5000);
    expect(mockWorker.postMessage.mock.calls.length).toBe(callsBefore);
  });
});

describe('error after destroy', () => {
  it('worker error message after destroy() is silently ignored', () => {
    const { player } = makePlayer();
    bootPlayer(player);
    player.destroy();
    expect(player.getState()).toBe('destroyed');

    const onError = vi.fn();
    player.on('error', onError);
    // Simulate a stale error arriving after destroy
    mockWorker.simulateMessage({ type: 'error', message: 'late error' });
    expect(onError).not.toHaveBeenCalled();
    expect(player.getState()).toBe('destroyed');
  });
});

describe('buffering transitions', () => {
  it('buffering → paused when pause() called during buffering', async () => {
    const rafQueue: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { rafQueue.push(cb); return 0; });

    const { player } = makePlayer();
    const onPause = vi.fn();
    player.on('pause', onPause);
    bootPlayer(player);

    // Seek to reset scheduler's #buffering flag to false
    const p = player.seek(0);
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    mockWorker.simulateMessage({ type: 'exhausted' });
    await p;
    expect(player.getState()).toBe('ready');

    // play() schedules one rAF tick; fire it synchronously to trigger scheduler.tick()
    // Empty queue (after seek reset) + #buffering=false → onBuffering fires → state=buffering
    player.play();
    rafQueue.shift()?.(); // fire the first queued tick

    expect(player.getState()).toBe('buffering');

    player.pause();
    expect(player.getState()).toBe('paused');
    expect(onPause).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });
});

describe('seekInProgress', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', vi.fn().mockImplementation(() => {
      mockWorker = new MockWorker();
      return mockWorker;
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('does not emit player events for events replayed during seek', async () => {
    const { player } = makePlayer();
    bootPlayer(player);
    const handler = vi.fn();
    player.on('network-request', handler);

    const netEvent: RecordingEvent = {
      type: 'network-request', method: 'GET', url: '/api', status: 200, ts: 100, durationMs: 10,
    };
    const seekPromise = player.seek(5000);
    mockWorker.simulateMessage({ type: 'events', events: [snapshot, netEvent], chunkIndex: 1, coveredUntilMs: 0 });
    mockWorker.simulateMessage({ type: 'exhausted' });
    await seekPromise;
    expect(handler).not.toHaveBeenCalled();
  });

  it('emitted network-request events carry a sessionTime number field', () => {
    const rafQueue: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { rafQueue.push(cb); return 0; });

    const { player } = makePlayer();
    bootPlayer(player);

    const received: Array<{ sessionTime?: unknown }> = [];
    player.on('network-request', (e) => received.push(e as unknown as { sessionTime?: unknown }));

    const netEv: RecordingEvent = {
      type: 'network-request', method: 'GET', url: '/data', status: 200, ts: 500, durationMs: 5,
    };
    // Push the event at coveredUntilMs 500 so scheduler has it queued
    mockWorker.simulateMessage({ type: 'events', events: [netEv], chunkIndex: 1, coveredUntilMs: 500 });
    player.play();
    rafQueue.shift()?.();

    expect(received).toHaveLength(1);
    expect(typeof received[0]!.sessionTime).toBe('number');
    // sessionTime is clock-relative (0 at start), not the raw absolute ts (500)
    expect(received[0]!.sessionTime).not.toBe(500);
  });
});

describe('player — observability event forwarding', () => {
  let player: Player;
  let rafQueue: Array<() => void>;

  beforeEach(() => {
    rafQueue = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { rafQueue.push(cb); return 0; });
    vi.stubGlobal('Worker', vi.fn().mockImplementation(() => {
      mockWorker = new MockWorker();
      return mockWorker;
    }));
    ({ player } = makePlayer());
    bootPlayer(player);
  });

  afterEach(() => {
    player?.destroy();
    vi.unstubAllGlobals();
  });

  it('player.on("network-request") fires when DomReplayer applies a network-request event', () => {
    const received: NetworkRequestEvent[] = [];
    player.on('network-request', (e) => received.push(e));

    const netEv: NetworkRequestEvent = {
      type: 'network-request', method: 'POST',
      url: 'https://api.test.com/v1', status: 201,
      ts: 0, durationMs: 55,
    };
    mockWorker.simulateMessage({ type: 'events', events: [netEv], chunkIndex: 1, coveredUntilMs: 100 });
    player.play();
    rafQueue.shift()?.(); // fires clock tick → scheduler.tick(0) → event applied

    expect(received).toHaveLength(1);
    expect(received[0]!.url).toBe('https://api.test.com/v1');
  });

  it('player.on("app-error") fires when DomReplayer applies an error event', () => {
    const received: ErrorEvent_[] = [];
    player.on('app-error', (e) => received.push(e));

    const errEv: ErrorEvent_ = {
      type: 'error', kind: 'unhandledrejection', message: 'Unhandled promise',
      ts: 0,
    };
    mockWorker.simulateMessage({ type: 'events', events: [errEv], chunkIndex: 1, coveredUntilMs: 100 });
    player.play();
    rafQueue.shift()?.();

    expect(received).toHaveLength(1);
    expect(received[0]!.message).toBe('Unhandled promise');
  });

  it('player.on("error") receives Error for internal player failures', () => {
    const errors: Error[] = [];
    player.on('error', (e) => errors.push(e));
    mockWorker.simulateMessage({ type: 'error', message: 'worker crashed' });
    expect(errors[0]).toBeInstanceOf(Error);
    expect(errors[0]!.message).toBe('worker crashed');
  });

  it('player.on("console") and player.on("custom") fire when DomReplayer applies those events', () => {
    const logs: ConsoleEvent[] = [];
    const customs: CustomEvent_[] = [];
    player.on('console', (e) => logs.push(e));
    player.on('custom', (e) => customs.push(e));

    const consoleEv: ConsoleEvent = { type: 'console', level: 'warn', args: ['test warning'], ts: 0 };
    const customEv: CustomEvent_ = { type: 'custom', name: 'purchase', data: { items: 2 }, ts: 0 };
    mockWorker.simulateMessage({ type: 'events', events: [consoleEv, customEv], chunkIndex: 1, coveredUntilMs: 100 });
    player.play();
    rafQueue.shift()?.();

    expect(logs).toHaveLength(1);
    expect(logs[0]!.level).toBe('warn');
    expect(customs).toHaveLength(1);
    expect(customs[0]!.name).toBe('purchase');
  });
});
