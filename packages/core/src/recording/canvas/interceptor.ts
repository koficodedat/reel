import type { SessionRecorderConfig } from '../../config/types.js';
import type { RecordingEvent } from '../events.js';
import { createCanvas2DProxy } from './proxy.js';
import { populateMaskCache } from './privacy.js';
import type { ArgSerializer } from './arg-serializer.js';
import type { Dispatcher } from '../../dispatcher.js';

type CanvasLike = HTMLCanvasElement;

/** Module-level state — WeakMaps allow GC when canvases are removed from the DOM. */
const _state = {
  epochMap:     new WeakMap<CanvasLike, number>(),
  epochCallMap: new WeakMap<CanvasLike, number>(),
  proxyMap:     new WeakMap<CanvasLike, CanvasRenderingContext2D>(),
};

export function resetInterceptorState(): void {
  _state.epochMap     = new WeakMap();
  _state.epochCallMap = new WeakMap();
  _state.proxyMap     = new WeakMap();
}

/**
 * Intercepts `canvas.getContext('2d')` to return a recording proxy.
 *
 * - Emits `canvas-2d-init` on the first call.
 * - Tracks epoch counter (incremented by clearRect / reset).
 * - Tracks per-epoch draw-call count; fires a safety-valve checkpoint when it
 *   reaches `config.canvas.maxEpochCalls`.
 */
export function interceptCanvas2D(
  canvas: HTMLCanvasElement,
  canvasId: number,
  config: SessionRecorderConfig,
  dispatcher: Dispatcher,
  getNodeId: (el: Element) => number | undefined,
  transferBlob: (data: Uint8ClampedArray, w: number, h: number) => [number, number],
  serializer: ArgSerializer,
): void {
  // Populate mask cache eagerly (single lookup per canvas install).
  populateMaskCache(canvas, config);

  // Save original bound reference so delegation still works after we replace it.
  const originalGetContext = canvas.getContext.bind(canvas);

  // Epoch helpers — closured over canvasId + shared _state maps.
  function getEpoch(): number {
    return _state.epochMap.get(canvas) ?? 0;
  }

  function incrementEpoch(): void {
    const newEpoch = getEpoch() + 1;
    _state.epochMap.set(canvas, newEpoch);
    _state.epochCallMap.set(canvas, 0);
    dispatcher.record({
      type: 'canvas-epoch',
      canvasId,
      epoch: newEpoch,
      ts: Date.now(),
    });
  }

  function emitSafetyCheckpoint(ctx: CanvasRenderingContext2D): void {
    const w = canvas.width;
    const h = canvas.height;

    // Skip if the canvas is too large to capture cheaply.
    if (w * h > config.canvas.maxCheckpointPixels) {
      console.warn('[reel] canvas safety checkpoint skipped: canvas too large', w, h);
      _state.epochCallMap.set(canvas, 0);
      return;
    }

    let imageData: ImageData;
    try {
      imageData = ctx.getImageData(0, 0, w, h);
    } catch (e) {
      console.warn('[reel] canvas safety checkpoint skipped: getImageData failed', e);
      _state.epochCallMap.set(canvas, 0);
      return;
    }

    const [hashHi, hashLo] = transferBlob(imageData.data, w, h);
    const epoch = getEpoch() + 1;
    _state.epochMap.set(canvas, epoch);
    _state.epochCallMap.set(canvas, 0);
    dispatcher.record({
      type: 'canvas-epoch',
      canvasId,
      epoch,
      checkpoint: { hashHi, hashLo },
      ts: Date.now(),
    });
  }

  function onDrawCall(ctx: CanvasRenderingContext2D): void {
    const current = (_state.epochCallMap.get(canvas) ?? 0) + 1;
    _state.epochCallMap.set(canvas, current);
    if (current >= config.canvas.maxEpochCalls) {
      emitSafetyCheckpoint(ctx);
    }
  }

  canvas.getContext = function (contextId: string, ...rest: unknown[]) {
    if (contextId !== '2d') {
      return (originalGetContext as Function)(contextId, ...rest);
    }

    // Return memoized proxy if already created.
    const cached = _state.proxyMap.get(canvas);
    if (cached) return cached;

    // Get the real context.
    const realCtx = (originalGetContext as Function)('2d', ...rest) as CanvasRenderingContext2D | null;
    if (!realCtx) return null;

    // Emit init event.
    const nodeId = getNodeId(canvas) ?? 0;
    dispatcher.record({
      type: 'canvas-2d-init',
      canvasId,
      nodeId,
      width: canvas.width,
      height: canvas.height,
      ts: Date.now(),
    });

    // Create and memoize proxy.
    const proxy = createCanvas2DProxy(realCtx, {
      canvasId,
      canvas,
      config,
      dispatcher,
      getEpoch,
      onEpochMethod: incrementEpoch,
      onDrawCall: () => onDrawCall(realCtx),
      serializer,
    });

    _state.proxyMap.set(canvas, proxy);

    // Intercept canvas.width and canvas.height setters — assigning these clears the canvas
    // and resets context state, so they must bump the epoch.
    const widthDesc  = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
    const heightDesc = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height');

    if (widthDesc?.set) {
      Object.defineProperty(canvas, 'width', {
        get() { return widthDesc.get!.call(canvas); },
        set(value: number) {
          widthDesc.set!.call(canvas, value);
          if (dispatcher.active) incrementEpoch();
        },
        configurable: true,
      });
    }

    if (heightDesc?.set) {
      Object.defineProperty(canvas, 'height', {
        get() { return heightDesc.get!.call(canvas); },
        set(value: number) {
          heightDesc.set!.call(canvas, value);
          if (dispatcher.active) incrementEpoch();
        },
        configurable: true,
      });
    }

    // Clean up proxy reference when context is lost.
    canvas.addEventListener('contextlost', () => {
      _state.proxyMap.delete(canvas);
      try { delete (canvas as any).width; } catch {}
      try { delete (canvas as any).height; } catch {}
    });

    canvas.addEventListener('contextrestored', () => {
      if (!dispatcher.active) return;
      const nodeId = getNodeId(canvas) ?? 0;
      dispatcher.record({
        type: 'canvas-2d-init',
        canvasId,
        nodeId,
        width: canvas.width,
        height: canvas.height,
        ts: performance.now(),
      });
      incrementEpoch();
    });

    return proxy;
  } as typeof canvas.getContext;
}
