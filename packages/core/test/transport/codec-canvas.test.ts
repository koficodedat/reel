import { describe, it, expect } from 'vitest';
import { encode, decode } from '../../src/transport/codec.js';
import { PAYLOAD_OFFSET } from '../../src/transport/sab-constants.js';
import type {
  Canvas2DInitEvent, CanvasEpochEvent, Canvas2DCallEvent, Canvas2DPropEvent,
  CanvasPath2DInitEvent, CanvasGradientInitEvent, CanvasGradientStopEvent,
  CanvasPatternInitEvent, CanvasOffscreenInitEvent, SerializedArg,
} from '../../src/recording/events.js';

function rt(event: Parameters<typeof encode>[0]) {
  return decode(encode(event).subarray(PAYLOAD_OFFSET));
}

describe('canvas-2d-init round-trip', () => {
  it('encodes and decodes', () => {
    const ev: Canvas2DInitEvent = { type: 'canvas-2d-init', canvasId: 1, nodeId: 42, width: 800, height: 600, ts: 100 };
    expect(rt(ev)).toEqual(ev);
  });
});

describe('canvas-epoch round-trip', () => {
  it('without checkpoint', () => {
    const ev: CanvasEpochEvent = { type: 'canvas-epoch', canvasId: 1, epoch: 3, ts: 200 };
    expect(rt(ev)).toEqual(ev);
  });
  it('with checkpoint', () => {
    const ev: CanvasEpochEvent = { type: 'canvas-epoch', canvasId: 1, epoch: 3, checkpoint: { hashHi: 0xDEAD, hashLo: 0xBEEF }, ts: 200 };
    expect(rt(ev)).toEqual(ev);
  });
});

describe('canvas-2d-call round-trip', () => {
  it('all 14 SerializedArg variants', () => {
    const args: SerializedArg[] = [
      { k: 'n', v: 3.14 },
      { k: 's', v: 'hello' },
      { k: 'b', v: true },
      { k: 'null' },
      { k: 'n[]', v: [1, 2, 3] },
      { k: 'img', src: 'https://example.com/img.png' },
      { k: 'canvas', canvasId: 5, epoch: 2 },
      { k: 'offscreen', canvasId: 7 },
      { k: 'path2d', pathId: 10 },
      { k: 'gradient', gradientId: 20 },
      { k: 'pattern', patternId: 30 },
      { k: 'bitmap', hashHi: 0xAABB, hashLo: 0xCCDD },
      { k: 'video', hashHi: 0x1122, hashLo: 0x3344 },
      { k: 'idata', hashHi: 0x5566, hashLo: 0x7788 },
    ];
    const ev: Canvas2DCallEvent = { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'fillRect', args, ts: 300 };
    expect(rt(ev)).toEqual(ev);
  });
});

describe('canvas-2d-prop round-trip', () => {
  it('encodes and decodes', () => {
    const ev: Canvas2DPropEvent = { type: 'canvas-2d-prop', canvasId: 1, epoch: 1, prop: 'fillStyle', value: { k: 's', v: '#000000' }, ts: 400 };
    expect(rt(ev)).toEqual(ev);
  });
});

describe('canvas-path2d-init round-trip', () => {
  it('empty source', () => {
    const ev: CanvasPath2DInitEvent = { type: 'canvas-path2d-init', pathId: 1, source: { kind: 'empty' }, ts: 500 };
    expect(rt(ev)).toEqual(ev);
  });
  it('svg source', () => {
    const ev: CanvasPath2DInitEvent = { type: 'canvas-path2d-init', pathId: 2, source: { kind: 'svg', svgPath: 'M 0 0 L 100 100' }, ts: 500 };
    expect(rt(ev)).toEqual(ev);
  });
  it('path source', () => {
    const ev: CanvasPath2DInitEvent = { type: 'canvas-path2d-init', pathId: 3, source: { kind: 'path', sourceId: 1 }, ts: 500 };
    expect(rt(ev)).toEqual(ev);
  });
});

describe('canvas-gradient-init round-trip', () => {
  it('linear gradient', () => {
    const ev: CanvasGradientInitEvent = { type: 'canvas-gradient-init', gradientId: 1, kind: 'linear', args: [0, 0, 100, 0], ts: 600 };
    expect(rt(ev)).toEqual(ev);
  });
  it('radial gradient', () => {
    const ev: CanvasGradientInitEvent = { type: 'canvas-gradient-init', gradientId: 2, kind: 'radial', args: [50, 50, 0, 50, 50, 100], ts: 600 };
    expect(rt(ev)).toEqual(ev);
  });
  it('conic gradient', () => {
    const ev: CanvasGradientInitEvent = { type: 'canvas-gradient-init', gradientId: 3, kind: 'conic', args: [0, 100, 100], ts: 600 };
    expect(rt(ev)).toEqual(ev);
  });
});

describe('canvas-gradient-stop round-trip', () => {
  it('encodes and decodes', () => {
    const ev: CanvasGradientStopEvent = { type: 'canvas-gradient-stop', gradientId: 1, offset: 0.5, color: 'rgba(255,0,0,1)', ts: 700 };
    expect(rt(ev)).toEqual(ev);
  });
});

describe('canvas-pattern-init round-trip', () => {
  it('encodes and decodes', () => {
    const ev: CanvasPatternInitEvent = {
      type: 'canvas-pattern-init', patternId: 1,
      source: { k: 'canvas', canvasId: 2, epoch: 0 },
      repetition: 'repeat', ts: 800,
    };
    expect(rt(ev)).toEqual(ev);
  });
});

describe('canvas-offscreen-init round-trip', () => {
  it('encodes and decodes', () => {
    const ev: CanvasOffscreenInitEvent = { type: 'canvas-offscreen-init', canvasId: 99, width: 512, height: 512, ts: 900 };
    expect(rt(ev)).toEqual(ev);
  });
});
