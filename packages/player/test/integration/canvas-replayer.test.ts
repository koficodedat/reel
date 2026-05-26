import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CanvasReplayer } from '../../src/canvas-replayer.js';
import type { CanvasRecordingEvent, RecordingEvent } from '@reel/core';

// jsdom does not implement HTMLCanvasElement.getContext or ImageData.
// Provide minimal stubs so CanvasReplayer can be exercised in a unit test.

if (typeof ImageData === 'undefined') {
  // @ts-expect-error -- polyfill for jsdom environment
  globalThis.ImageData = class ImageData {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  };
}

if (typeof Path2D === 'undefined') {
  // @ts-expect-error -- polyfill for jsdom environment
  globalThis.Path2D = class Path2D {
    constructor(_source?: string | Path2D) { /* no-op stub */ }
  };
}

function makeMockCtx(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = {
    canvas,
    fillRect:    vi.fn(),
    clearRect:   vi.fn(),
    strokeRect:  vi.fn(),
    beginPath:   vi.fn(),
    fill:        vi.fn(),
    stroke:      vi.fn(),
    moveTo:      vi.fn(),
    lineTo:      vi.fn(),
    arc:         vi.fn(),
    drawImage:   vi.fn(),
    putImageData: vi.fn(),
    getImageData: vi.fn(() => new ImageData(new Uint8ClampedArray(4), 1, 1)),
    save:        vi.fn(),
    restore:     vi.fn(),
    reset:       vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createConicGradient:  vi.fn(() => ({ addColorStop: vi.fn() })),
    createPattern:        vi.fn(() => null),
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;
  return ctx;
}

// Patch getContext on the prototype once — each canvas gets its own mock ctx
const ctxStore = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
const originalGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function(
  this: HTMLCanvasElement,
  contextId: string,
  ...rest: unknown[]
): RenderingContext | null {
  if (contextId === '2d') {
    if (!ctxStore.has(this)) {
      ctxStore.set(this, makeMockCtx(this));
    }
    return ctxStore.get(this)!;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (originalGetContext as any).call(this, contextId, ...rest);
} as typeof HTMLCanvasElement.prototype.getContext;

function makeCanvas(w = 100, h = 100): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  return canvas;
}

function makeReplayer() {
  const nodeMap = new Map<number, Node>();
  const blobFetcher = vi.fn().mockResolvedValue([]);
  const replayer = new CanvasReplayer(
    (nodeId) => nodeMap.get(nodeId),
    blobFetcher,
  );
  return { replayer, nodeMap, blobFetcher };
}

describe('canvas-2d-init', () => {
  it('registers a canvas by canvasId when nodeId resolves to an HTMLCanvasElement', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas();
    nodeMap.set(42, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 42, width: 100, height: 100, ts: 0 });
    // Verify it's registered by sending a draw call and checking ctx was called
    const fillRectSpy = vi.spyOn(canvas.getContext('2d')!, 'fillRect');
    // Re-init to get the ctx recorded
    replayer.apply({ type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'fillRect', args: [{ k: 'n', v: 0 }, { k: 'n', v: 0 }, { k: 'n', v: 10 }, { k: 'n', v: 10 }], ts: 1 });
    expect(fillRectSpy).toHaveBeenCalledWith(0, 0, 10, 10);
  });

  it('logs warning and skips when nodeId resolves to non-canvas element', () => {
    const { replayer, nodeMap } = makeReplayer();
    const div = document.createElement('div');
    nodeMap.set(99, div);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    replayer.apply({ type: 'canvas-2d-init', canvasId: 5, nodeId: 99, width: 100, height: 100, ts: 0 });
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe('canvas-offscreen-init', () => {
  it('creates an in-memory canvas element (not in DOM)', () => {
    const { replayer } = makeReplayer();
    replayer.apply({ type: 'canvas-offscreen-init', canvasId: 10, width: 200, height: 200, ts: 0 });
    // Verify by sending a draw call — should not throw
    replayer.apply({ type: 'canvas-2d-call', canvasId: 10, epoch: 0, method: 'clearRect', args: [{ k: 'n', v: 0 }, { k: 'n', v: 0 }, { k: 'n', v: 200 }, { k: 'n', v: 200 }], ts: 1 });
  });
});

describe('canvas-epoch (no checkpoint)', () => {
  it('resets context state', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas();
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 100, height: 100, ts: 0 });
    // Should not throw
    replayer.apply({ type: 'canvas-epoch', canvasId: 1, epoch: 1, ts: 1 });
  });
});

describe('canvas-epoch with checkpoint', () => {
  it('calls putImageData on the canvas context when checkpoint blob is available', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas(10, 10);
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 10, height: 10, ts: 0 });

    const ctx = canvas.getContext('2d')!;
    const putImageDataSpy = vi.spyOn(ctx, 'putImageData');

    // Pre-load the blob using cacheBlob (content-addressed by hashHi:hashLo)
    const pixelData = new Uint8ClampedArray(10 * 10 * 4);
    const imageData = new ImageData(pixelData, 10, 10);
    replayer.cacheBlob('1:2', imageData);

    replayer.apply({ type: 'canvas-epoch', canvasId: 1, epoch: 1, checkpoint: { hashHi: 1, hashLo: 2 }, ts: 1 });

    expect(putImageDataSpy).toHaveBeenCalledWith(imageData, 0, 0);
  });
});

describe('canvas-2d-call — unknown method', () => {
  it('logs warning and does not throw', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas();
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 100, height: 100, ts: 0 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => replayer.apply({ type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'nonExistentMethod', args: [], ts: 2 })).not.toThrow();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe('canvas-2d-prop — width targets ctx.canvas.width', () => {
  it('sets canvas.width not ctx.width', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas(100, 100);
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 100, height: 100, ts: 0 });
    replayer.apply({ type: 'canvas-2d-prop', canvasId: 1, epoch: 0, prop: 'width', value: { k: 'n', v: 200 }, ts: 1 });
    expect(canvas.width).toBe(200);
  });
});

describe('arg resolution fallbacks', () => {
  it('path2d: unregistered pathId falls back to new Path2D() without throwing', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas();
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 100, height: 100, ts: 0 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => replayer.apply({
      type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'fill',
      args: [{ k: 'path2d', pathId: 999 }], ts: 1,
    })).not.toThrow();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('gradient: unregistered gradientId falls back to stub without throwing', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas();
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 100, height: 100, ts: 0 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => replayer.apply({
      type: 'canvas-2d-prop', canvasId: 1, epoch: 0, prop: 'fillStyle',
      value: { k: 'gradient', gradientId: 999 }, ts: 1,
    })).not.toThrow();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('pattern: unregistered patternId resolves to null without throwing', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas();
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 100, height: 100, ts: 0 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => replayer.apply({
      type: 'canvas-2d-prop', canvasId: 1, epoch: 0, prop: 'fillStyle',
      value: { k: 'pattern', patternId: 999 }, ts: 1,
    })).not.toThrow();
    warnSpy.mockRestore();
  });
});

describe('preloadBlobs', () => {
  it('calls blobFetcher with missing hashes only (skips cached)', async () => {
    const { replayer, blobFetcher } = makeReplayer();
    const events: RecordingEvent[] = [
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'drawImage',
        args: [{ k: 'bitmap', hashHi: 1, hashLo: 1 }], ts: 0 },
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'drawImage',
        args: [{ k: 'bitmap', hashHi: 2, hashLo: 2 }], ts: 1 },
    ];
    // Pre-cache hash 1:1
    replayer.cacheBlob('1:1', new ImageData(new Uint8ClampedArray(4), 1, 1));

    await replayer.preloadBlobs(events, 'sess-1');

    // Should only fetch hash 2:2 (1:1 is already cached)
    expect(blobFetcher).toHaveBeenCalledWith([[2, 2]], 'sess-1');
  });

  it('does not call blobFetcher when all hashes are cached', async () => {
    const { replayer, blobFetcher } = makeReplayer();
    replayer.cacheBlob('3:3', new ImageData(new Uint8ClampedArray(4), 1, 1));
    const events: RecordingEvent[] = [
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'drawImage',
        args: [{ k: 'bitmap', hashHi: 3, hashLo: 3 }], ts: 0 },
    ];
    await replayer.preloadBlobs(events, 'sess-1');
    expect(blobFetcher).not.toHaveBeenCalled();
  });
});

describe('registered-id happy paths', () => {
  it('gradient: canvas-gradient-init + canvas-gradient-stop calls addColorStop on gradient', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas(10, 10);
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 10, height: 10, ts: 0 });

    const ctx = canvas.getContext('2d')!;
    const mockGrad = { addColorStop: vi.fn() };
    (ctx.createLinearGradient as ReturnType<typeof vi.fn>).mockReturnValue(mockGrad);

    replayer.apply({ type: 'canvas-gradient-init', gradientId: 1, kind: 'linear', args: [0, 0, 100, 0], ts: 1 });
    replayer.apply({ type: 'canvas-gradient-stop', gradientId: 1, offset: 0, color: '#ff0000', ts: 2 });

    expect(mockGrad.addColorStop).toHaveBeenCalledWith(0, '#ff0000');
  });

  it('pattern: canvas-pattern-init with null source registers pattern; no warn on prop event', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas(10, 10);
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 10, height: 10, ts: 0 });

    replayer.apply({
      type: 'canvas-pattern-init', patternId: 1,
      source: { k: 'null' },
      repetition: 'repeat',
      ts: 1,
    });

    // source { k: 'null' } resolves to null source → pats.set(1, null)
    // prop event with patternId: 1 should resolve to null (not undefined) → no warn
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    replayer.apply({ type: 'canvas-2d-prop', canvasId: 1, epoch: 0, prop: 'fillStyle', value: { k: 'pattern', patternId: 1 }, ts: 2 });
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('path2d: canvas-path2d-init registers path; fill call uses registered Path2D', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas(10, 10);
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 10, height: 10, ts: 0 });

    const ctx = canvas.getContext('2d')!;
    const fillSpy = vi.spyOn(ctx, 'fill');

    replayer.apply({ type: 'canvas-path2d-init', pathId: 1, source: { kind: 'svg', svgPath: 'M 0 0' }, ts: 1 });
    replayer.apply({ type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'fill', args: [{ k: 'path2d', pathId: 1 }], ts: 2 });

    // fill should have been called with a Path2D instance
    expect(fillSpy).toHaveBeenCalledWith(expect.any(Path2D));
  });
});

describe('reset', () => {
  it('clears all internal maps', () => {
    const { replayer, nodeMap } = makeReplayer();
    const canvas = makeCanvas();
    nodeMap.set(1, canvas);
    replayer.apply({ type: 'canvas-2d-init', canvasId: 1, nodeId: 1, width: 100, height: 100, ts: 0 });
    replayer.reset();
    // After reset, draw calls for canvasId 1 should log unknown canvasId
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    replayer.apply({ type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'fillRect', args: [], ts: 1 });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('unknown canvasId'), 1);
    warnSpy.mockRestore();
  });
});
