import type { SessionRecorderConfig } from '../../config/types.js';
import type { Dispatcher } from '../../dispatcher.js';
import { interceptCanvas2D } from './interceptor.js';
import type { ArgSerializer } from './arg-serializer.js';

type TransferBlobFn = (data: Uint8ClampedArray, w: number, h: number) => [number, number];
type GetNodeIdFn = (el: Element) => number | undefined;

let originalOffscreenCanvas: typeof OffscreenCanvas | undefined;
let nextOffscreenId = 1000000;

export function installOffscreenProxy(
  config: SessionRecorderConfig,
  dispatcher: Dispatcher,
  getNodeId: GetNodeIdFn,
  transferBlob: TransferBlobFn,
  serializer: ArgSerializer,
): void {
  if (typeof globalThis.OffscreenCanvas === 'undefined') return;
  originalOffscreenCanvas = globalThis.OffscreenCanvas;
  const Orig = originalOffscreenCanvas;

  globalThis.OffscreenCanvas = new Proxy(Orig, {
    construct(target, args) {
      const canvas = new target(args[0] as number, args[1] as number);
      const canvasId = nextOffscreenId++;
      interceptCanvas2D(canvas as unknown as HTMLCanvasElement, canvasId, config, dispatcher, getNodeId, transferBlob, serializer);
      dispatcher.record({
        type: 'canvas-offscreen-init',
        canvasId, width: args[0] as number, height: args[1] as number,
        ts: performance.now(),
      });
      return canvas;
    },
  }) as unknown as typeof OffscreenCanvas;
}

export function uninstallOffscreenProxy(): void {
  if (originalOffscreenCanvas) {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
    originalOffscreenCanvas = undefined;
  }
  nextOffscreenId = 1000000;
}
