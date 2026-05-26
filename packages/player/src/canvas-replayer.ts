import type { CanvasRecordingEvent, SerializedArg, RecordingEvent } from '@reel/core';

export type BlobEntry = { hashHi: number; hashLo: number; width: number; height: number; data: ArrayBuffer };
export type BlobFetcher = (hashes: Array<[number, number]>, sessionId: string) => Promise<BlobEntry[]>;

type GetNode = (nodeId: number) => Node | undefined;

const defaultBlobFetcher: BlobFetcher = async () => [];

interface CanvasEntry {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

// Minimal stub gradient — used as fallback when a gradientId is not registered
class StubGradient implements CanvasGradient {
  addColorStop(_offset: number, _color: string): void { /* no-op */ }
}

export class CanvasReplayer {
  readonly #getNode: GetNode;
  readonly #blobFetcher: BlobFetcher;

  readonly #canvases = new Map<number, CanvasEntry>();
  #anyCanvas: CanvasEntry | undefined = undefined;
  readonly #paths   = new Map<number, Path2D>();
  readonly #grads   = new Map<number, CanvasGradient>();
  readonly #pats    = new Map<number, CanvasPattern | null>();
  readonly #blobs   = new Map<string, ImageData>();
  readonly #imgCache = new Map<string, HTMLImageElement>();

  constructor(getNode: GetNode, blobFetcher: BlobFetcher = defaultBlobFetcher) {
    this.#getNode = getNode;
    this.#blobFetcher = blobFetcher;
  }

  apply(event: CanvasRecordingEvent): void {
    switch (event.type) {
      case 'canvas-2d-init':       return this.#onInit(event);
      case 'canvas-offscreen-init': return this.#onOffscreenInit(event);
      case 'canvas-epoch':          return this.#onEpoch(event);
      case 'canvas-2d-call':        return this.#onCall(event);
      case 'canvas-2d-prop':        return this.#onProp(event);
      case 'canvas-path2d-init':    return this.#onPath2DInit(event);
      case 'canvas-gradient-init':  return this.#onGradientInit(event);
      case 'canvas-gradient-stop':  return this.#onGradientStop(event);
      case 'canvas-pattern-init':   return this.#onPatternInit(event);
    }
  }

  reset(): void {
    this.#canvases.clear();
    this.#anyCanvas = undefined;
    this.#paths.clear();
    this.#grads.clear();
    this.#pats.clear();
    this.#imgCache.clear();
    // blobs are intentionally retained across resets (they are content-addressed)
  }

  cacheBlob(key: string, imageData: ImageData): void {
    this.#blobs.set(key, imageData);
  }

  async preloadBlobs(events: RecordingEvent[], sessionId: string): Promise<void> {
    const missing = new Map<string, [number, number]>();

    for (const ev of events) {
      if (ev.type !== 'canvas-2d-call') continue;
      for (const arg of ev.args) {
        if (arg.k === 'bitmap' || arg.k === 'idata' || arg.k === 'video') {
          const key = `${arg.hashHi}:${arg.hashLo}`;
          if (!this.#blobs.has(key) && !missing.has(key)) {
            missing.set(key, [arg.hashHi, arg.hashLo]);
          }
        }
      }
    }

    if (missing.size === 0) return;

    const results = await this.#blobFetcher([...missing.values()], sessionId);
    for (const blob of results) {
      if (blob.data.byteLength !== blob.width * blob.height * 4) {
        console.warn('[reel] corrupt blob dimensions, skipping', blob.hashHi, blob.hashLo);
        continue;
      }
      this.#blobs.set(`${blob.hashHi}:${blob.hashLo}`, new ImageData(new Uint8ClampedArray(blob.data), blob.width, blob.height));
    }
  }

  // ---- private event handlers ----

  #onInit(event: { canvasId: number; nodeId: number; width: number; height: number }): void {
    const node = this.#getNode(event.nodeId);
    if (!(node instanceof HTMLCanvasElement)) {
      console.warn('[CanvasReplayer] canvas-2d-init: nodeId does not resolve to HTMLCanvasElement', event.nodeId);
      return;
    }
    node.width  = event.width;
    node.height = event.height;
    const ctx = node.getContext('2d');
    if (!ctx) {
      console.warn('[CanvasReplayer] canvas-2d-init: getContext("2d") returned null', event.canvasId);
      return;
    }
    this.#canvases.set(event.canvasId, { canvas: node, ctx });
    if (!this.#anyCanvas) this.#anyCanvas = { canvas: node, ctx };
  }

  #onOffscreenInit(event: { canvasId: number; width: number; height: number }): void {
    const canvas = document.createElement('canvas');
    canvas.width  = event.width;
    canvas.height = event.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      console.warn('[CanvasReplayer] canvas-offscreen-init: getContext("2d") returned null', event.canvasId);
      return;
    }
    this.#canvases.set(event.canvasId, { canvas, ctx });
    if (!this.#anyCanvas) this.#anyCanvas = { canvas, ctx };
  }

  #onEpoch(event: { canvasId: number; epoch: number; checkpoint?: { hashHi: number; hashLo: number } }): void {
    const entry = this.#canvases.get(event.canvasId);
    if (!entry) {
      console.warn('[CanvasReplayer] canvas-epoch: unknown canvasId', event.canvasId);
      return;
    }
    if (event.checkpoint) {
      const key = `${event.checkpoint.hashHi}:${event.checkpoint.hashLo}`;
      const imageData = this.#blobs.get(key);
      if (imageData) {
        this.#resetCtx(entry.ctx);
        entry.ctx.putImageData(imageData, 0, 0);
        return;
      } else {
        console.warn('[CanvasReplayer] canvas-epoch: checkpoint blob not found, resetting', key);
      }
    }
    this.#resetCtx(entry.ctx);
  }

  #onCall(event: { canvasId: number; epoch: number; method: string; args: SerializedArg[] }): void {
    const entry = this.#canvases.get(event.canvasId);
    if (!entry) {
      console.warn('[CanvasReplayer] unknown canvasId', event.canvasId);
      return;
    }
    const ctx = entry.ctx as unknown as Record<string, unknown>;
    const fn = ctx[event.method];
    if (typeof fn !== 'function') {
      console.warn('[CanvasReplayer] canvas-2d-call: unknown method', event.method);
      return;
    }
    const resolved = event.args.map(a => this.#resolveArg(a, entry.ctx));
    (fn as (...args: unknown[]) => unknown).apply(entry.ctx, resolved);
  }

  #onProp(event: { canvasId: number; epoch: number; prop: string; value: SerializedArg }): void {
    const entry = this.#canvases.get(event.canvasId);
    if (!entry) {
      console.warn('[CanvasReplayer] canvas-2d-prop: unknown canvasId', event.canvasId);
      return;
    }
    const resolved = this.#resolveArg(event.value, entry.ctx);
    // width and height are dimensional properties that belong on the canvas element, not the context
    if (event.prop === 'width' || event.prop === 'height') {
      (entry.canvas as unknown as Record<string, unknown>)[event.prop] = resolved;
    } else {
      (entry.ctx as unknown as Record<string, unknown>)[event.prop] = resolved;
    }
  }

  #onPath2DInit(event: { pathId: number; source: { kind: string; svgPath?: string; sourceId?: number } }): void {
    let path: Path2D;
    if (event.source.kind === 'svg' && event.source.svgPath !== undefined) {
      path = new Path2D(event.source.svgPath);
    } else if (event.source.kind === 'path' && event.source.sourceId !== undefined) {
      const src = this.#paths.get(event.source.sourceId);
      path = src ? new Path2D(src) : new Path2D();
    } else {
      path = new Path2D();
    }
    this.#paths.set(event.pathId, path);
  }

  #onGradientInit(event: { gradientId: number; kind: 'linear' | 'radial' | 'conic'; args: number[] }): void {
    // Need a context to create a gradient — use any registered canvas
    const entry = this.#anyCanvas;
    if (!entry) {
      console.warn('[CanvasReplayer] canvas-gradient-init: no registered canvas available for gradientId', event.gradientId);
      return;
    }
    let grad: CanvasGradient;
    const a = event.args;
    if (event.kind === 'linear') {
      grad = entry.ctx.createLinearGradient(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0);
    } else if (event.kind === 'radial') {
      grad = entry.ctx.createRadialGradient(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0, a[4] ?? 0, a[5] ?? 0);
    } else {
      // conic
      grad = entry.ctx.createConicGradient(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0);
    }
    this.#grads.set(event.gradientId, grad);
  }

  #onGradientStop(event: { gradientId: number; offset: number; color: string }): void {
    const grad = this.#grads.get(event.gradientId);
    if (!grad) {
      console.warn('[CanvasReplayer] canvas-gradient-stop: unknown gradientId', event.gradientId);
      return;
    }
    grad.addColorStop(event.offset, event.color);
  }

  #onPatternInit(event: { patternId: number; source: SerializedArg; repetition: string }): void {
    const entry = this.#anyCanvas;
    if (!entry) {
      console.warn('[CanvasReplayer] canvas-pattern-init: no registered canvas for patternId', event.patternId);
      return;
    }
    const src = this.#resolvePatternSource(event.source);
    if (!src) {
      this.#pats.set(event.patternId, null);
      return;
    }
    const pat = entry.ctx.createPattern(src, event.repetition);
    this.#pats.set(event.patternId, pat);
  }

  // ---- helpers ----

  #resetCtx(ctx: CanvasRenderingContext2D): void {
    if (typeof (ctx as unknown as Record<string, unknown>)['reset'] === 'function') {
      (ctx as unknown as { reset(): void }).reset();
    } else {
      // Fallback: reassigning width clears the canvas and resets state
      ctx.canvas.width = ctx.canvas.width;
    }
  }

  #resolveArg(arg: SerializedArg, ctx: CanvasRenderingContext2D): unknown {
    switch (arg.k) {
      case 'n':    return arg.v;
      case 's':    return arg.v;
      case 'b':    return arg.v;
      case 'null': return null;
      case 'n[]':  return arg.v;

      case 'path2d': {
        const p = this.#paths.get(arg.pathId);
        if (!p) {
          console.warn('[CanvasReplayer] path2d: unregistered pathId, falling back to empty Path2D', arg.pathId);
          return new Path2D();
        }
        return p;
      }

      case 'gradient': {
        const g = this.#grads.get(arg.gradientId);
        if (!g) {
          console.warn('[CanvasReplayer] gradient: unregistered gradientId, using stub', arg.gradientId);
          return new StubGradient();
        }
        return g;
      }

      case 'pattern': {
        const p = this.#pats.get(arg.patternId);
        if (p === undefined) {
          console.warn('[CanvasReplayer] pattern: unregistered patternId, using null', arg.patternId);
          return null;
        }
        return p;
      }

      case 'bitmap':
      case 'idata': {
        const key = `${arg.hashHi}:${arg.hashLo}`;
        const data = this.#blobs.get(key);
        if (!data) {
          console.warn('[CanvasReplayer] bitmap/idata: blob not found for key', key);
          return null;
        }
        return data;
      }

      case 'video': {
        // Video frames are not yet supported; return null
        return null;
      }

      case 'canvas': {
        const entry = this.#canvases.get(arg.canvasId);
        if (!entry) {
          console.warn('[CanvasReplayer] canvas arg: unknown canvasId', arg.canvasId);
          return null;
        }
        return entry.canvas;
      }

      case 'offscreen': {
        const entry = this.#canvases.get(arg.canvasId);
        if (!entry) {
          console.warn('[CanvasReplayer] offscreen arg: unknown canvasId', arg.canvasId);
          return null;
        }
        return entry.canvas;
      }

      case 'img': {
        if (!this.#imgCache.has(arg.src)) {
          const img = new Image();
          img.src = arg.src;
          this.#imgCache.set(arg.src, img);
        }
        return this.#imgCache.get(arg.src)!;
      }

      default:
        return null;
    }
  }

  #resolvePatternSource(arg: SerializedArg): CanvasImageSource | null {
    switch (arg.k) {
      case 'canvas': {
        const entry = this.#canvases.get(arg.canvasId);
        return entry ? entry.canvas : null;
      }
      case 'img': {
        if (!this.#imgCache.has(arg.src)) {
          const img = new Image();
          img.src = arg.src;
          this.#imgCache.set(arg.src, img);
        }
        return this.#imgCache.get(arg.src)!;
      }
      default:
        return null;
    }
  }
}
