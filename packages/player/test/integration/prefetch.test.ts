import { describe, it, expect, afterEach, vi } from 'vitest';
import { createPlayer } from '../../src/player.js';
import type { RecordingEvent, FullSnapshotEvent } from '@reel/core';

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

const snapshot: FullSnapshotEvent = {
  type: 'full-snapshot',
  node: { nodeType: 1, nodeId: 1, tagName: 'html', childNodes: [
    { nodeType: 1, nodeId: 2, tagName: 'head', childNodes: [] },
    { nodeType: 1, nodeId: 3, tagName: 'body', childNodes: [] },
  ]},
  adoptedSheets: [], scrollX: 0, scrollY: 0, viewportWidth: 800, viewportHeight: 600,
};

const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));

afterEach(() => { document.body.innerHTML = ''; vi.clearAllMocks(); });

describe('backpressure', () => {
  it('player sends consumed after receiving each events batch', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    createPlayer(container, { session: { sessionId: 's1' }, prefetchChunks: 2, ResizeObserverCtor: NoopRO });
    mockWorker.simulateMessage({ type: 'ready' });
    mockWorker.simulateMessage({ type: 'session-meta', lastChunkIndex: 2, startedAt: 0, stoppedAt: 10000, url: '' });
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });

    const consumed = mockWorker.postMessage.mock.calls.filter(
      (c) => (c[0] as Record<string, unknown>)['type'] === 'consumed',
    );
    expect(consumed.length).toBeGreaterThanOrEqual(1);
    expect(consumed[0]?.[0]).toMatchObject({ type: 'consumed', chunkIndex: 0 });
  });

  it('bufferedUntil advances as coveredUntilMs increases', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const player = createPlayer(container, { session: { sessionId: 's1' }, ResizeObserverCtor: NoopRO });
    mockWorker.simulateMessage({ type: 'ready' });
    mockWorker.simulateMessage({ type: 'session-meta', lastChunkIndex: 1, startedAt: 0, stoppedAt: 10000, url: '' });
    // chunk 0: snapshot only (coveredUntilMs = 0)
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    expect(player.getStats().bufferedUntil).toBe(0);
    // chunk 1: events with ts=1000, t0 established from first ts>0 event
    mockWorker.simulateMessage({
      type: 'events',
      events: [{ type: 'scroll', targetNodeId: 3, x: 0, y: 0, ts: 1000 }],
      chunkIndex: 1,
      coveredUntilMs: 2000,
    });
    // bufferedUntil = coveredUntilMs - t0. t0 = 1000, coveredUntilMs = 2000, so bufferedUntil = 1000 > 0
    expect(player.getStats().bufferedUntil).toBeGreaterThan(0);
  });
});

describe('prefetch()', () => {
  // Note: MockWorker intercepts postMessage calls but does not run player-worker.ts code.
  // The +3 burst depth in pumpChunks(prefetchChunks + 3) is verified by code review only;
  // an IDB integration test would be needed to exercise the actual burst behavior.
  it('sends prefetch message to worker', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const player = createPlayer(container, { session: { sessionId: 's1' }, prefetchChunks: 1, ResizeObserverCtor: NoopRO });
    mockWorker.simulateMessage({ type: 'ready' });
    mockWorker.simulateMessage({ type: 'session-meta', lastChunkIndex: 5, startedAt: 0, stoppedAt: 10000, url: '' });
    mockWorker.simulateMessage({ type: 'events', events: [snapshot], chunkIndex: 0, coveredUntilMs: 0 });
    player.prefetch(0, 5000);
    const msgs = mockWorker.postMessage.mock.calls.map(c => c[0] as Record<string, unknown>);
    expect(msgs.some(m => m['type'] === 'prefetch' && m['toMs'] === 5000)).toBe(true);
  });
});
