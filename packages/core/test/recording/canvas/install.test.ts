import { describe, it, expect, vi, afterEach } from 'vitest';
import { installCanvas2D, uninstallCanvas2D } from '../../../src/recording/canvas/index.js';
import type { SessionRecorderConfig } from '../../../src/config/types.js';
import type { RecordingEvent } from '../../../src/recording/events.js';
import { resetInterceptorState } from '../../../src/recording/canvas/interceptor.js';
import { resetMaskCache } from '../../../src/recording/canvas/privacy.js';

function makeConfig(): SessionRecorderConfig {
  return {
    canvas: { enabled: true, webgl: false, targetFPS: 10, quality: 'adaptive',
      mask: false, maskSelectors: [], maxEpochCalls: 5000, maxCheckpointPixels: 2_000_000 },
  } as unknown as SessionRecorderConfig;
}

function makeBlobWorker(): Worker {
  const worker = { onmessage: null as any, terminate: vi.fn() } as unknown as Worker;
  (worker as any).postMessage = vi.fn().mockImplementation((msg: unknown) => {
    if ((msg as any)?.type === 'canvas-flush' && worker.onmessage) {
      Promise.resolve().then(() => {
        worker.onmessage(new MessageEvent('message', { data: { type: 'canvas-flush-ack' } }));
      });
    }
  });
  return worker;
}

function makeCtxStub(canvas: HTMLCanvasElement) {
  return {
    fillRect: vi.fn(), getImageData: vi.fn().mockReturnValue({ data: new Uint8ClampedArray(4) }),
    canvas,
  } as unknown as CanvasRenderingContext2D;
}

// jsdom doesn't implement getContext — save the original so afterEach can restore it.
const jsdomGetContext = HTMLCanvasElement.prototype.getContext;

afterEach(async () => {
  await uninstallCanvas2D();
  HTMLCanvasElement.prototype.getContext = jsdomGetContext;
  resetInterceptorState();
  resetMaskCache();
});

describe('installCanvas2D wiring', () => {
  it('emits canvas-2d-init when canvas.getContext("2d") is called', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    const stub = makeCtxStub(canvas);

    // Stub getContext BEFORE installCanvas2D so it is captured as origProto.
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(stub) as any;

    const events: RecordingEvent[] = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const getNodeId = vi.fn().mockReturnValue(99);
    const blobWorker = makeBlobWorker();

    installCanvas2D(makeConfig(), dispatcher, getNodeId, blobWorker);

    // First call: prototype override installs per-canvas interceptor, returns stub ctx.
    canvas.getContext('2d');
    // Second call: instance interceptor runs, emits canvas-2d-init, returns proxy.
    canvas.getContext('2d');

    const init = events.find(e => e.type === 'canvas-2d-init');
    expect(init).toBeDefined();
    expect((init as any).nodeId).toBe(99);
    expect((init as any).width).toBe(64);
    expect((init as any).height).toBe(64);
  });

  it('does not emit canvas-2d-init when dispatcher is inactive', async () => {
    const canvas = document.createElement('canvas');
    const stub = makeCtxStub(canvas);
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(stub) as any;

    const events: RecordingEvent[] = [];
    const dispatcher = { active: false, record: (e: RecordingEvent) => events.push(e) };
    const getNodeId = vi.fn().mockReturnValue(1);
    const blobWorker = makeBlobWorker();

    installCanvas2D(makeConfig(), dispatcher, getNodeId, blobWorker);

    canvas.getContext('2d');
    canvas.getContext('2d');

    expect(events.filter(e => e.type === 'canvas-2d-init')).toHaveLength(0);
  });
});
