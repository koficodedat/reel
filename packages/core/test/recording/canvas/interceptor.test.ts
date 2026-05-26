import { describe, it, expect, vi, beforeEach } from 'vitest';
import { interceptCanvas2D, resetInterceptorState } from '../../../src/recording/canvas/interceptor.js';
import type { SessionRecorderConfig } from '../../../src/config/types.js';
import type { RecordingEvent } from '../../../src/recording/events.js';
import { ArgSerializer, resetArgSerializer } from '../../../src/recording/canvas/arg-serializer.js';
import { resetMaskCache } from '../../../src/recording/canvas/privacy.js';

function makeConfig(maxEpochCalls = 5000, maxCheckpointPixels = 2_000_000): SessionRecorderConfig {
  return {
    canvas: { enabled: true, webgl: false, targetFPS: 10, quality: 'adaptive',
      mask: false, maskSelectors: [], maxEpochCalls, maxCheckpointPixels },
  } as unknown as SessionRecorderConfig;
}

function makeCanvasWithCtx() {
  const events: RecordingEvent[] = [];
  const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
  const getNodeId = vi.fn().mockReturnValue(42);
  const transferBlob = vi.fn().mockReturnValue([0, 0] as [number, number]);

  const mockCtx: Partial<CanvasRenderingContext2D> = {
    fillRect: vi.fn(), save: vi.fn(), clearRect: vi.fn(),
    getImageData: vi.fn().mockReturnValue({ data: new Uint8ClampedArray(4) }),
    canvas: null as any,
  };

  const canvas = document.createElement('canvas');
  canvas.width = 10; canvas.height = 10;
  (mockCtx as any).canvas = canvas;
  canvas.getContext = vi.fn().mockReturnValue(mockCtx);

  const serializer = new ArgSerializer();
  return { events, dispatcher, getNodeId, transferBlob, canvas, mockCtx, serializer };
}

beforeEach(() => {
  resetInterceptorState();
  resetMaskCache();
  resetArgSerializer();
});

describe('interceptCanvas2D', () => {
  it('returns a proxy for getContext("2d")', () => {
    const { canvas, dispatcher, getNodeId, transferBlob, serializer } = makeCanvasWithCtx();
    interceptCanvas2D(canvas, 1, makeConfig(), dispatcher, getNodeId, transferBlob, serializer);
    const proxy = canvas.getContext('2d');
    expect(proxy).toBeDefined();
  });

  it('emits canvas-2d-init event on first getContext("2d") call', () => {
    const { canvas, events, dispatcher, getNodeId, transferBlob, serializer } = makeCanvasWithCtx();
    interceptCanvas2D(canvas, 1, makeConfig(), dispatcher, getNodeId, transferBlob, serializer);
    canvas.getContext('2d');
    const init = events.find(e => e.type === 'canvas-2d-init');
    expect(init).toBeDefined();
    expect((init as any).canvasId).toBe(1);
    expect((init as any).nodeId).toBe(42);
  });

  it('returns same proxy on subsequent getContext("2d") calls (memoization)', () => {
    const { canvas, dispatcher, getNodeId, transferBlob, serializer } = makeCanvasWithCtx();
    interceptCanvas2D(canvas, 1, makeConfig(), dispatcher, getNodeId, transferBlob, serializer);
    const p1 = canvas.getContext('2d');
    const p2 = canvas.getContext('2d');
    expect(p1).toBe(p2);
  });
});

describe('epoch increment', () => {
  it('emits canvas-epoch when clearRect is called', () => {
    const { canvas, events, dispatcher, getNodeId, transferBlob, serializer } = makeCanvasWithCtx();
    interceptCanvas2D(canvas, 1, makeConfig(), dispatcher, getNodeId, transferBlob, serializer);
    const proxy = canvas.getContext('2d') as CanvasRenderingContext2D;
    (proxy.clearRect as ReturnType<typeof vi.fn>)(0, 0, 100, 100);
    const epoch = events.find(e => e.type === 'canvas-epoch');
    expect(epoch).toBeDefined();
    expect((epoch as any).epoch).toBe(1);
  });

  it('resets draw-call counter to 0 after epoch increment', () => {
    const { canvas, events, dispatcher, getNodeId, transferBlob, serializer } = makeCanvasWithCtx();
    interceptCanvas2D(canvas, 1, makeConfig(3), dispatcher, getNodeId, transferBlob, serializer);
    const proxy = canvas.getContext('2d') as CanvasRenderingContext2D;
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    (proxy.clearRect as ReturnType<typeof vi.fn>)(0, 0, 100, 100);
    // After clearRect (epoch increment), counter is 0, so safety valve does not fire
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    const epochs = events.filter(e => e.type === 'canvas-epoch');
    expect(epochs).toHaveLength(1); // only the clearRect-triggered epoch
  });
});

describe('safety valve', () => {
  it('fires and resets call counter when maxEpochCalls reached', () => {
    const { canvas, events, dispatcher, getNodeId, transferBlob } = makeCanvasWithCtx();
    const mockCtx: Partial<CanvasRenderingContext2D> = {
      fillRect: vi.fn(), clearRect: vi.fn(),
      getImageData: vi.fn().mockReturnValue({ data: new Uint8ClampedArray(4 * 10 * 10) }),
      canvas: canvas,
    };
    canvas.getContext = vi.fn().mockReturnValue(mockCtx);
    const serializer = new ArgSerializer();
    interceptCanvas2D(canvas, 1, makeConfig(3, 10000), dispatcher, getNodeId, transferBlob, serializer);
    const proxy = canvas.getContext('2d') as CanvasRenderingContext2D;
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1); // threshold hit
    expect(transferBlob).toHaveBeenCalled();
    // Safety valve must not re-fire on next draw call (counter was reset)
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    expect(transferBlob).toHaveBeenCalledTimes(1);
  });

  it('skips checkpoint and resets counter when canvas exceeds maxCheckpointPixels', () => {
    const { canvas, events, dispatcher, getNodeId, transferBlob } = makeCanvasWithCtx();
    canvas.width = 2000; canvas.height = 2000; // 4_000_000 pixels > 2_000_000 limit
    const mockCtx: Partial<CanvasRenderingContext2D> = {
      fillRect: vi.fn(), clearRect: vi.fn(), getImageData: vi.fn(), canvas,
    };
    canvas.getContext = vi.fn().mockReturnValue(mockCtx);
    const serializer = new ArgSerializer();
    interceptCanvas2D(canvas, 1, makeConfig(2, 2_000_000), dispatcher, getNodeId, transferBlob, serializer);
    const proxy = canvas.getContext('2d') as CanvasRenderingContext2D;
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1); // threshold hit
    expect(transferBlob).not.toHaveBeenCalled(); // skipped — too large
    // Counter reset — should not re-fire on next call
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    expect(transferBlob).not.toHaveBeenCalled();
  });

  it('handles SecurityError from getImageData gracefully and resets counter', () => {
    const { canvas, dispatcher, getNodeId, transferBlob } = makeCanvasWithCtx();
    const mockCtx: Partial<CanvasRenderingContext2D> = {
      fillRect: vi.fn(), clearRect: vi.fn(),
      getImageData: vi.fn().mockImplementation(() => { throw new DOMException('tainted', 'SecurityError'); }),
      canvas,
    };
    canvas.getContext = vi.fn().mockReturnValue(mockCtx);
    const serializer = new ArgSerializer();
    interceptCanvas2D(canvas, 1, makeConfig(2, 10000), dispatcher, getNodeId, transferBlob, serializer);
    const proxy = canvas.getContext('2d') as CanvasRenderingContext2D;
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    expect(() => (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1)).not.toThrow();
    expect(transferBlob).not.toHaveBeenCalled();
    // Counter reset — no re-fire
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 1, 1);
    expect(transferBlob).not.toHaveBeenCalled();
  });
});
