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
    fillRect: vi.fn(), drawImage: vi.fn(),
    getImageData: vi.fn().mockReturnValue({ data: new Uint8ClampedArray(4) }),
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
  it('emits canvas-path2d-init when new Path2D() is called after install', () => {
    const canvas = document.createElement('canvas');
    const stub = makeCtxStub(canvas);
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(stub) as any;

    // Install a minimal Path2D stub so installPath2DInterception activates
    const OrigPath2D = (globalThis as any).Path2D;
    if (typeof (globalThis as any).Path2D === 'undefined') {
      (globalThis as any).Path2D = class Path2D {
        constructor(_source?: string | unknown) {}
      };
    }

    const events: RecordingEvent[] = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const blobWorker = makeBlobWorker();

    installCanvas2D(makeConfig(), dispatcher, vi.fn(), blobWorker);

    new (globalThis as any).Path2D('M 0 0');

    const initEvent = events.find(e => e.type === 'canvas-path2d-init');
    expect(initEvent).toBeDefined();
    expect((initEvent as any).source).toMatchObject({ kind: 'svg', svgPath: 'M 0 0' });

    // Restore original Path2D after test
    if (OrigPath2D === undefined) {
      delete (globalThis as any).Path2D;
    } else {
      (globalThis as any).Path2D = OrigPath2D;
    }
  });

  it('does not emit canvas-epoch when transferControlToOffscreen canvas exceeds maxCheckpointPixels', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2001; canvas.height = 1001; // 2001*1001 = 2,003,001 > 2,000,000
    const stub = makeCtxStub(canvas);
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(stub) as any;

    // Install transferControlToOffscreen stub
    const origTransfer = (HTMLCanvasElement.prototype as any).transferControlToOffscreen;
    (HTMLCanvasElement.prototype as any).transferControlToOffscreen = vi.fn().mockReturnValue({});

    const events: RecordingEvent[] = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const blobWorker = makeBlobWorker();

    installCanvas2D(makeConfig(), dispatcher, vi.fn(), blobWorker);

    // Register the canvas by calling getContext
    canvas.getContext('2d');

    // Now trigger transferControlToOffscreen
    (canvas as any).transferControlToOffscreen();

    const epochEvents = events.filter(e => e.type === 'canvas-epoch');
    expect(epochEvents).toHaveLength(0);

    // Restore
    if (origTransfer === undefined) {
      delete (HTMLCanvasElement.prototype as any).transferControlToOffscreen;
    } else {
      (HTMLCanvasElement.prototype as any).transferControlToOffscreen = origTransfer;
    }
  });

  it('emits canvas-epoch when transferControlToOffscreen canvas is within maxCheckpointPixels', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 10; canvas.height = 10; // 100 pixels — well within limit
    const stub = makeCtxStub(canvas);
    // getImageData must return valid data for transferBlob to work
    (stub as any).getImageData = vi.fn().mockReturnValue({ data: new Uint8ClampedArray(10 * 10 * 4) });
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(stub) as any;

    const origTransfer = (HTMLCanvasElement.prototype as any).transferControlToOffscreen;
    (HTMLCanvasElement.prototype as any).transferControlToOffscreen = vi.fn().mockReturnValue({});

    const events: RecordingEvent[] = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const blobWorker = makeBlobWorker();

    installCanvas2D(makeConfig(), dispatcher, vi.fn(), blobWorker);
    canvas.getContext('2d');
    (canvas as any).transferControlToOffscreen();

    const epochEvents = events.filter(e => e.type === 'canvas-epoch');
    expect(epochEvents.length).toBeGreaterThanOrEqual(1);

    if (origTransfer === undefined) {
      delete (HTMLCanvasElement.prototype as any).transferControlToOffscreen;
    } else {
      (HTMLCanvasElement.prototype as any).transferControlToOffscreen = origTransfer;
    }
  });

  it('uninstallCanvas2D is idempotent — second call does not throw', async () => {
    const blobWorker = makeBlobWorker();
    const dispatcher = { active: true, record: vi.fn() };
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(makeCtxStub(document.createElement('canvas'))) as any;

    installCanvas2D(makeConfig(), dispatcher, vi.fn(), blobWorker);
    await uninstallCanvas2D();
    await expect(uninstallCanvas2D()).resolves.toBeUndefined();
  });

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

    // Single call returns proxy and emits canvas-2d-init.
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

    expect(events.filter(e => e.type === 'canvas-2d-init')).toHaveLength(0);
  });
});
