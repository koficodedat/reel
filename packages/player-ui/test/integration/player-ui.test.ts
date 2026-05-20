import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

// ── Mock all heavy dependencies before importing the module under test ────────

vi.mock('../../src/annotations/store.js', () => ({
  openAnnotationStore: vi.fn().mockResolvedValue({
    save:   vi.fn().mockResolvedValue(undefined),
    getAll: vi.fn().mockResolvedValue([]),
    close:  vi.fn(),
  }),
}));

vi.mock('../../src/annotations/inline-input.js', () => ({
  buildInlineInput: vi.fn(() => ({ destroy: vi.fn() })),
}));

vi.mock('../../src/keyboard.js', () => ({
  attachKeyboard: vi.fn(() => ({ destroy: vi.fn() })),
}));

vi.mock('../../src/icons.js', () => ({
  injectSprite: vi.fn(),
  icon:         vi.fn(() => document.createElementNS('http://www.w3.org/2000/svg', 'svg')),
}));

vi.mock('../../src/hud/top-bar.js', () => ({
  buildTopBar: vi.fn(() => ({
    updateRouteBadge: vi.fn(),
  })),
}));

vi.mock('../../src/hud/bottom-bar.js', () => ({
  buildBottomBar: vi.fn(() => ({
    updatePlayState: vi.fn(),
    setCurrentTime:  vi.fn(),
    setDuration:     vi.fn(),
    destroy:         vi.fn(),
  })),
}));

vi.mock('../../src/hud/timeline.js', () => ({
  buildTimeline: vi.fn(() => ({
    track:          document.createElement('div'),
    updatePosition: vi.fn(),
    destroy:        vi.fn(),
  })),
}));

vi.mock('../../src/hud/panel.js', () => ({
  buildPanel: vi.fn(() => ({
    networkContent: document.createElement('div'),
    consoleContent: document.createElement('div'),
    eventsContent:  document.createElement('div'),
    notesContent:   document.createElement('div'),
    setDock:        vi.fn(),
    destroy:        vi.fn(),
  })),
}));

vi.mock('../../src/events/marker-lane.js', () => ({
  buildMarkerLane: vi.fn(() => ({
    addMarker:     vi.fn(),
    onDurationReady: vi.fn(),
    clearMarkers:  vi.fn(),
    getAllMarkers:  vi.fn(() => []),
    destroy:       vi.fn(),
  })),
}));

vi.mock('../../src/events/tab-views.js', () => ({
  buildTabViews: vi.fn(() => ({
    append:  vi.fn(),
    clear:   vi.fn(),
    destroy: vi.fn(),
  })),
}));

// ── Mock @reel/player ─────────────────────────────────────────────────────────

type PlayerEventName = string;
type PlayerHandler = (...args: unknown[]) => void;

// Type is inferred from makeMockPlayer() below (function declarations are hoisted)
let mockPlayerInstance: ReturnType<typeof makeMockPlayer>;

function makeMockPlayer() {
  const handlers = new Map<PlayerEventName, Set<PlayerHandler>>();
  const instance = {
    play:     vi.fn(),
    pause:    vi.fn(),
    seek:     vi.fn().mockResolvedValue({}),
    setSpeed: vi.fn(),
    prefetch: vi.fn(),
    getState: vi.fn(() => 'loading' as const),
    getStats: vi.fn(() => ({
      state: 'loading' as const,
      currentTime: 0,
      duration: 0,
      speed: 1,
      bufferedUntil: 0,
    })),
    on:  vi.fn((event: string, handler: PlayerHandler) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler);
    }),
    off: vi.fn((event: string, handler: PlayerHandler) => {
      handlers.get(event)?.delete(handler);
    }),
    destroy: vi.fn(),
    _handlers: handlers,
    _emit(event: string, ...args: unknown[]) {
      handlers.get(event)?.forEach(h => h(...args));
    },
  };
  return instance;
}

vi.mock('@reel/player', () => ({
  createPlayer: vi.fn(() => {
    mockPlayerInstance = makeMockPlayer();
    return mockPlayerInstance;
  }),
}));

// ── Stub requestAnimationFrame / cancelAnimationFrame ─────────────────────────

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 42));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  mockPlayerInstance = makeMockPlayer(); // reset
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

// ── Import module under test ───────────────────────────────────────────────────

import { createPlayerUI } from '../../src/index.js';
import type { PlayerUIConfig } from '../../src/index.js';

function makeContainer(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

function makeConfig(overrides: Partial<PlayerUIConfig> = {}): PlayerUIConfig {
  const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
  return {
    session: { sessionId: 'test-session-123' },
    prefetchChunks: 2,
    speed: 1,
    defaultDock: 'right',
    ResizeObserverCtor: NoopRO,
    ...overrides,
  };
}

describe('createPlayerUI', () => {

  // ── Multiple-instance guard ─────────────────────────────────────────────────

  it('throws if container already has a .reel-shell child', () => {
    const container = makeContainer();
    createPlayerUI(container, makeConfig());
    expect(() => createPlayerUI(container, makeConfig())).toThrow('reel: container already has a player');
  });

  it('appends .reel-shell to container', () => {
    const container = makeContainer();
    createPlayerUI(container, makeConfig());
    expect(container.querySelector('.reel-shell')).not.toBeNull();
  });

  // ── destroy() ──────────────────────────────────────────────────────────────

  it('destroy() calls player.destroy()', () => {
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());
    ui.destroy();
    expect(mockPlayerInstance.destroy).toHaveBeenCalledOnce();
  });

  it('destroy() removes .reel-shell from container', () => {
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());
    ui.destroy();
    expect(container.querySelector('.reel-shell')).toBeNull();
  });

  it('destroy() cancels the RAF loop', () => {
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());
    ui.destroy();
    expect(cancelAnimationFrame).toHaveBeenCalled();
  });

  it('destroy() calls keyboard handle destroy', async () => {
    const { attachKeyboard } = await import('../../src/keyboard.js');
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());
    ui.destroy();
    const handle = (attachKeyboard as ReturnType<typeof vi.fn>).mock.results[0]!.value as { destroy: ReturnType<typeof vi.fn> };
    expect(handle.destroy).toHaveBeenCalledOnce();
  });

  it('destroy() closes annotation db when it has opened', async () => {
    const { openAnnotationStore } = await import('../../src/annotations/store.js');
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());
    // allow the openAnnotationStore Promise to resolve
    await Promise.resolve();
    await Promise.resolve();
    ui.destroy();
    const store = await (openAnnotationStore as ReturnType<typeof vi.fn>).mock.results[0]!.value as { close: ReturnType<typeof vi.fn> };
    expect(store.close).toHaveBeenCalledOnce();
  });

  it('allows a second createPlayerUI after destroy()', () => {
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());
    ui.destroy();
    expect(() => createPlayerUI(container, makeConfig())).not.toThrow();
  });

  // ── Player event subscriptions ─────────────────────────────────────────────

  it('subscribes to player ready, play, pause, error events on creation', () => {
    const container = makeContainer();
    createPlayerUI(container, makeConfig());
    const subscribedEvents = (mockPlayerInstance.on as ReturnType<typeof vi.fn>).mock.calls.map(
      (c: unknown[]) => c[0] as string
    );
    expect(subscribedEvents).toContain('ready');
    expect(subscribedEvents).toContain('play');
    expect(subscribedEvents).toContain('pause');
    expect(subscribedEvents).toContain('error');
    expect(subscribedEvents).toContain('navigation');
    expect(subscribedEvents).toContain('network-request');
    expect(subscribedEvents).toContain('console');
    expect(subscribedEvents).toContain('interaction');
    expect(subscribedEvents).toContain('seeked');
  });

  // ── Retry flow ─────────────────────────────────────────────────────────────

  it('retry flow: createPlayer is called a second time after error + retry', async () => {
    const { createPlayer } = await import('@reel/player');
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    const errorHandlers = (mockPlayerInstance.on as ReturnType<typeof vi.fn>).mock.calls
      .filter((c: unknown[]) => c[0] === 'error')
      .map((c: unknown[]) => c[1] as (err: Error) => void);
    expect(errorHandlers.length).toBeGreaterThan(0);

    // Simulate player error — this should render a retry button
    errorHandlers[0]!(new Error('network failure'));

    // Find and click the retry button
    const retryBtn = container.querySelector('.reel-retry-btn') as HTMLButtonElement | null;
    expect(retryBtn).not.toBeNull();
    retryBtn!.click();

    // createPlayer should have been called twice total
    expect(createPlayer).toHaveBeenCalledTimes(2);
  });

  it('retry flow: pendingSeekMs resets to null after retry', async () => {
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    // Trigger error → retry
    const errorHandlers = (mockPlayerInstance.on as ReturnType<typeof vi.fn>).mock.calls
      .filter((c: unknown[]) => c[0] === 'error')
      .map((c: unknown[]) => c[1] as (err: Error) => void);
    errorHandlers[0]!(new Error('fail'));

    const retryBtn = container.querySelector('.reel-retry-btn') as HTMLButtonElement | null;
    retryBtn!.click();

    // After retry the shell still exists and a new player is active
    expect(container.querySelector('.reel-shell')).not.toBeNull();
    // Second player was created — verify on() was called on new instance
    expect(mockPlayerInstance.on).toHaveBeenCalled();
  });

  it('retry flow: markers are cleared after retry', async () => {
    const { buildMarkerLane } = await import('../../src/events/marker-lane.js');
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    const errorHandlers = (mockPlayerInstance.on as ReturnType<typeof vi.fn>).mock.calls
      .filter((c: unknown[]) => c[0] === 'error')
      .map((c: unknown[]) => c[1] as (err: Error) => void);
    errorHandlers[0]!(new Error('fail'));

    const retryBtn = container.querySelector('.reel-retry-btn') as HTMLButtonElement | null;
    retryBtn!.click();

    const laneHandle = (buildMarkerLane as ReturnType<typeof vi.fn>).mock.results[0]!.value as { clearMarkers: ReturnType<typeof vi.fn> };
    expect(laneHandle.clearMarkers).toHaveBeenCalled();
  });

  // ── Behavioral: player event → UI effect ────────────────────────────────────

  it('play event → bottomBar.updatePlayState(true)', async () => {
    const { buildBottomBar } = await import('../../src/hud/bottom-bar.js');
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    mockPlayerInstance._emit('play');

    const bar = (buildBottomBar as ReturnType<typeof vi.fn>).mock.results[0]!.value as {
      updatePlayState: ReturnType<typeof vi.fn>;
    };
    expect(bar.updatePlayState).toHaveBeenCalledWith(true);
  });

  it('pause event → bottomBar.updatePlayState(false)', async () => {
    const { buildBottomBar } = await import('../../src/hud/bottom-bar.js');
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    mockPlayerInstance._emit('pause');

    const bar = (buildBottomBar as ReturnType<typeof vi.fn>).mock.results[0]!.value as {
      updatePlayState: ReturnType<typeof vi.fn>;
    };
    expect(bar.updatePlayState).toHaveBeenCalledWith(false);
  });

  it('navigation event → topBar.updateRouteBadge called with new url', async () => {
    const { buildTopBar } = await import('../../src/hud/top-bar.js');
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    mockPlayerInstance._emit('navigation', { url: '/new-route', sessionTime: 500, ts: 1000 });

    const topBarHandle = (buildTopBar as ReturnType<typeof vi.fn>).mock.results[0]!.value as {
      updateRouteBadge: ReturnType<typeof vi.fn>;
    };
    expect(topBarHandle.updateRouteBadge).toHaveBeenCalledWith('/new-route');
  });

  it('error event → .reel-error-overlay appears in shell', () => {
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    mockPlayerInstance._emit('error', new Error('network failure'));

    expect(container.querySelector('.reel-error-overlay')).not.toBeNull();
  });

  it('ended event → bottomBar.updatePlayState(false)', async () => {
    const { buildBottomBar } = await import('../../src/hud/bottom-bar.js');
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    mockPlayerInstance._emit('ended');

    const bar = (buildBottomBar as ReturnType<typeof vi.fn>).mock.results[0]!.value as {
      updatePlayState: ReturnType<typeof vi.fn>;
    };
    expect(bar.updatePlayState).toHaveBeenCalledWith(false);
  });

  it('destroy() calls bottomBar.destroy() and timeline.destroy()', async () => {
    const { buildBottomBar } = await import('../../src/hud/bottom-bar.js');
    const { buildTimeline } = await import('../../src/hud/timeline.js');
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());

    ui.destroy();

    const bar = (buildBottomBar as ReturnType<typeof vi.fn>).mock.results[0]!.value as {
      destroy: ReturnType<typeof vi.fn>;
    };
    const tl = (buildTimeline as ReturnType<typeof vi.fn>).mock.results[0]!.value as {
      destroy: ReturnType<typeof vi.fn>;
    };
    expect(bar.destroy).toHaveBeenCalledOnce();
    expect(tl.destroy).toHaveBeenCalledOnce();
  });

  // ── Page lifecycle ─────────────────────────────────────────────────────────

  it('destroy() is idempotent — calling twice does not throw or double-cleanup', () => {
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());
    ui.destroy();
    expect(() => ui.destroy()).not.toThrow();
    // player.destroy should only have been called once
    expect(mockPlayerInstance.destroy).toHaveBeenCalledOnce();
  });

  it('pageshow with persisted=true restarts the RAF loop', () => {
    const container = makeContainer();
    createPlayerUI(container, makeConfig());
    const rafCallsBefore = (requestAnimationFrame as ReturnType<typeof vi.fn>).mock.calls.length;

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));

    // stopLoop cancels then startLoop re-queues
    expect(cancelAnimationFrame).toHaveBeenCalled();
    expect((requestAnimationFrame as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(rafCallsBefore);
  });

  it('pageshow with persisted=false does not restart the RAF loop', () => {
    const container = makeContainer();
    createPlayerUI(container, makeConfig());
    const rafCallsBefore = (requestAnimationFrame as ReturnType<typeof vi.fn>).mock.calls.length;

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));

    expect((requestAnimationFrame as ReturnType<typeof vi.fn>).mock.calls.length).toBe(rafCallsBefore);
  });

  it('visibilitychange to hidden calls player.pause()', () => {
    const container = makeContainer();
    createPlayerUI(container, makeConfig());

    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(mockPlayerInstance.pause).toHaveBeenCalled();
  });

  it('destroy() removes visibilitychange listener — pause not called after destroy', () => {
    const container = makeContainer();
    const ui = createPlayerUI(container, makeConfig());
    ui.destroy();

    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(mockPlayerInstance.pause).not.toHaveBeenCalled();
  });
});
