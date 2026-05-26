import type { RecordingEvent, SerializedArg } from '../events.js';
import type { SessionRecorderConfig } from '../../config/types.js';
import { isCanvasMaskedCached } from './privacy.js';
import type { ArgSerializer } from './arg-serializer.js';

interface Dispatcher {
  active: boolean;
  record(event: RecordingEvent): void;
}

export interface Canvas2DProxyOptions {
  canvasId: number;
  canvas: HTMLCanvasElement;
  config: SessionRecorderConfig;
  dispatcher: Dispatcher;
  getEpoch: () => number;
  onEpochMethod: () => void;
  onDrawCall: () => void;
  serializer: ArgSerializer;
}

// Methods that produce visible pixels — these are replaced with a cover fill in masked mode.
export const DRAWING_METHODS: ReadonlySet<string> = new Set([
  'clearRect',
  'fill',
  'fillRect',
  'fillText',
  'stroke',
  'strokeRect',
  'strokeText',
  'drawImage',
  'putImageData',
  'reset',
]);

// State-mutating methods that do NOT produce pixels directly — these pass through silently in masked mode.
// (Everything not in DRAWING_METHODS is treated as a state method.)

const EPOCH_METHODS: ReadonlySet<string> = new Set(['clearRect', 'reset']);

function makeCall(canvasId: number, epoch: number, method: string, args: SerializedArg[]): RecordingEvent {
  return { type: 'canvas-2d-call', canvasId, epoch, method, args, ts: Date.now() };
}

function makeProp(canvasId: number, epoch: number, prop: string, value: SerializedArg): RecordingEvent {
  return { type: 'canvas-2d-prop', canvasId, epoch, prop, value, ts: Date.now() };
}

export function createCanvas2DProxy(
  ctx: CanvasRenderingContext2D,
  opts: Canvas2DProxyOptions,
): CanvasRenderingContext2D {
  const { canvasId, canvas, config, dispatcher, getEpoch, onEpochMethod, onDrawCall, serializer } = opts;

  return new Proxy(ctx, {
    get(target, prop) {
      const value = (target as any)[prop];

      if (typeof value !== 'function') return value;

      const methodName = typeof prop === 'string' ? prop : String(prop);

      return function (this: unknown, ...args: unknown[]) {
        // Always call through to the real context
        const result = (value as Function).apply(target, args);

        if (!dispatcher.active) return result;

        try {
          const masked = isCanvasMaskedCached(canvas, config);
          const epoch = getEpoch();

          if (masked) {
            if (DRAWING_METHODS.has(methodName)) {
              // Emit a solid black cover fill in place of the actual draw call
              dispatcher.record(makeProp(canvasId, epoch, 'fillStyle', { k: 's', v: '#000000' }));
              dispatcher.record(makeCall(canvasId, epoch, 'fillRect', [
                { k: 'n', v: 0 },
                { k: 'n', v: 0 },
                { k: 'n', v: canvas.width },
                { k: 'n', v: canvas.height },
              ]));
            }
            // State methods in masked mode: silently pass through, no recording
          } else {
            // Unmasked: record all method calls
            if (EPOCH_METHODS.has(methodName)) {
              onEpochMethod();
            } else {
              onDrawCall();
            }
            dispatcher.record(makeCall(canvasId, epoch, methodName, serializer.serializeArgs(args)));
          }
        } catch (e) {
          console.warn('[reel] canvas record error:', e);
        }

        return result;
      };
    },

    set(target, prop, value) {
      (target as any)[prop] = value;

      if (!dispatcher.active) return true;

      try {
        const masked = isCanvasMaskedCached(canvas, config);
        if (!masked && typeof prop === 'string') {
          const epoch = getEpoch();
          dispatcher.record(makeProp(canvasId, epoch, prop, serializer.serializeArg(value)));
        }
      } catch (e) {
        console.warn('[reel] canvas record error:', e);
      }

      return true;
    },
  });
}
