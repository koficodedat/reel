import type { SessionRecorderConfig } from '../../config/types.js';
import type { Dispatcher } from '../../dispatcher.js';
import { interceptCanvas2D, resetInterceptorState } from './interceptor.js';
import { installOffscreenProxy, uninstallOffscreenProxy } from './offscreen.js';
import { installImageBitmapInterception, uninstallImageBitmapInterception } from './image-bitmap.js';
import { fnv1a64 } from './fnv1a.js';
import { ArgSerializer } from './arg-serializer.js';
import type { RecordingEvent } from '../events.js';

type GetNodeIdFn = (el: Element) => number | undefined;

let nextCanvasId = 1;
const transferredHashes = new Set<string>();
let _blobWorker: Worker | null = null;
let _stopping = false;
let _flushResolve: (() => void) | null = null;
let originalGetContext: typeof HTMLCanvasElement.prototype.getContext | undefined;
let originalTransferControl: typeof HTMLCanvasElement.prototype.transferControlToOffscreen | undefined;
let canvasIdMap = new WeakMap<HTMLCanvasElement, number>();
let _serializer: ArgSerializer | null = null;
let _originalPath2D: typeof Path2D | undefined;

function installPath2DInterception(dispatcher: Dispatcher, serializer: ArgSerializer): void {
  if (typeof globalThis.Path2D === 'undefined') return;
  _originalPath2D = globalThis.Path2D;
  const Orig = _originalPath2D;

  globalThis.Path2D = new Proxy(Orig, {
    construct(target, args) {
      const path = Reflect.construct(target, args) as Path2D;
      let source: import('../events.js').PathSource;
      if (args[0] instanceof Orig) {
        const sourceId = serializer.getPath2DId(args[0]);
        source = sourceId !== undefined ? { kind: 'path', sourceId } : { kind: 'empty' };
      } else if (typeof args[0] === 'string') {
        source = { kind: 'svg', svgPath: args[0] };
      } else {
        source = { kind: 'empty' };
      }
      const pathId = serializer.registerPath2D(path, source);
      if (dispatcher.active) {
        dispatcher.record({ type: 'canvas-path2d-init', pathId, source, ts: performance.now() });
      }
      return path;
    },
  }) as unknown as typeof Path2D;
}

function uninstallPath2DInterception(): void {
  if (_originalPath2D) {
    globalThis.Path2D = _originalPath2D;
    _originalPath2D = undefined;
  }
}

const MAX_TRANSFERRED_HASHES = 10_000;

function transferBlob(data: Uint8ClampedArray, width: number, height: number): [number, number] {
  if (_stopping || !_blobWorker) return [0, 0];
  const [hashHi, hashLo] = fnv1a64(data);
  const key = `${hashHi}:${hashLo}`;
  if (!transferredHashes.has(key)) {
    if (transferredHashes.size >= MAX_TRANSFERRED_HASHES) {
      transferredHashes.clear();
    }
    transferredHashes.add(key);
    const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    _blobWorker.postMessage({ type: 'canvas-blob', hashHi, hashLo, width, height, data: buffer }, [buffer]);
  }
  return [hashHi, hashLo];
}

export function installCanvas2D(
  config: SessionRecorderConfig,
  dispatcher: Dispatcher,
  getNodeId: GetNodeIdFn,
  blobWorker: Worker,
): void {
  _blobWorker = blobWorker;
  _stopping = false;
  transferredHashes.clear();
  nextCanvasId = 1;
  canvasIdMap = new WeakMap<HTMLCanvasElement, number>();
  _serializer = new ArgSerializer();

  const serializer = _serializer;

  const origOnMessage = blobWorker.onmessage;
  blobWorker.onmessage = (e: MessageEvent) => {
    if (e.data?.type === 'canvas-flush-ack' && _flushResolve) {
      _flushResolve();
      _flushResolve = null;
    }
    origOnMessage?.call(blobWorker, e);
  };

  originalGetContext = HTMLCanvasElement.prototype.getContext;
  const origProto = originalGetContext;
  // Tracks canvases whose instance override is currently executing getContext('2d').
  // This breaks the cycle: prototype override → instance override → prototype override.
  const reentrantSet = new WeakSet<HTMLCanvasElement>();

  HTMLCanvasElement.prototype.getContext = function(this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    if (type === '2d' && dispatcher.active) {
      // Re-entrant call from the instance override — delegate directly to native.
      if (reentrantSet.has(this)) {
        return origProto.call(this, type as any, ...(rest as any[]));
      }
      if (!canvasIdMap.has(this)) {
        const canvasId = nextCanvasId++;
        canvasIdMap.set(this, canvasId);
        interceptCanvas2D(this, canvasId, config, dispatcher, getNodeId, transferBlob, serializer);
      }
      // Call the instance override installed by interceptCanvas2D — returns the proxy.
      // Mark re-entrant so if the instance override calls back into this prototype override
      // (to reach the native getContext), it falls through to origProto.call above.
      reentrantSet.add(this);
      try {
        return (this.getContext as Function)(type, ...rest);
      } finally {
        reentrantSet.delete(this);
      }
    }
    return origProto.call(this, type as any, ...(rest as any[]));
  } as typeof HTMLCanvasElement.prototype.getContext;

  if (typeof (HTMLCanvasElement.prototype as any).transferControlToOffscreen === 'function') {
    originalTransferControl = (HTMLCanvasElement.prototype as any).transferControlToOffscreen;
    const origTransfer = originalTransferControl!;

    (HTMLCanvasElement.prototype as any).transferControlToOffscreen = function(this: HTMLCanvasElement) {
      if (dispatcher.active) {
        const canvasId = canvasIdMap.get(this);
        if (canvasId !== undefined) {
          const w = this.width;
          const h = this.height;
          if (w > 0 && h > 0 && w * h <= config.canvas.maxCheckpointPixels) {
            try {
              const scratch = document.createElement('canvas');
              scratch.width = w;
              scratch.height = h;
              const sctx = scratch.getContext('2d');
              if (sctx) {
                sctx.drawImage(this, 0, 0);
                const imageData = sctx.getImageData(0, 0, w, h);
                const [hashHi, hashLo] = transferBlob(imageData.data, w, h);
                const epoch = 1;
                dispatcher.record({
                  type: 'canvas-epoch',
                  canvasId,
                  epoch,
                  checkpoint: { hashHi, hashLo },
                  ts: performance.now(),
                });
              }
            } catch {
              // SecurityError or other — skip snapshot silently
            }
          }
        }
      }
      return origTransfer.call(this);
    };
  }

  installOffscreenProxy(config, dispatcher, getNodeId, transferBlob, serializer);
  installPath2DInterception(dispatcher, serializer);
  installImageBitmapInterception(transferBlob, serializer);
}

export function updateCanvasBlobWorker(worker: Worker): void {
  _blobWorker = worker;
  _stopping = false;
  const origOnMessage = worker.onmessage;
  worker.onmessage = (e: MessageEvent) => {
    if (e.data?.type === 'canvas-flush-ack' && _flushResolve) {
      _flushResolve();
      _flushResolve = null;
    }
    origOnMessage?.call(worker, e);
  };
}

export async function uninstallCanvas2D(): Promise<void> {
  _stopping = true;

  if (originalGetContext) {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    originalGetContext = undefined;
  }

  if (originalTransferControl) {
    (HTMLCanvasElement.prototype as any).transferControlToOffscreen = originalTransferControl;
    originalTransferControl = undefined;
  }

  uninstallPath2DInterception();
  uninstallOffscreenProxy();
  uninstallImageBitmapInterception();

  if (!_blobWorker) return;

  const flushPromise = new Promise<void>((resolve) => { _flushResolve = resolve; });
  _blobWorker.postMessage({ type: 'canvas-flush' });

  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 2000));
  await Promise.race([flushPromise, timeout]);

  if (_flushResolve) {
    console.warn('[reel] canvas-flush-ack not received within 2000ms; proceeding with stop');
    _flushResolve = null;
  }

  resetInterceptorState();
  _blobWorker = null;
}

export function teardownCanvas2D(): void {
  _stopping = true;
  if (originalGetContext) {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    originalGetContext = undefined;
  }
  if (originalTransferControl) {
    (HTMLCanvasElement.prototype as any).transferControlToOffscreen = originalTransferControl;
    originalTransferControl = undefined;
  }
  uninstallPath2DInterception();
  uninstallOffscreenProxy();
  uninstallImageBitmapInterception();
  resetInterceptorState();
  _blobWorker = null;
  _flushResolve = null;
}

// Re-export RecordingEvent type for consumers that import from this module
export type { RecordingEvent };
