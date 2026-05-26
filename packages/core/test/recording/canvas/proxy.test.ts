import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCanvas2DProxy, DRAWING_METHODS } from '../../../src/recording/canvas/proxy.js';
import type { SessionRecorderConfig } from '../../../src/config/types.js';
import type { RecordingEvent } from '../../../src/recording/events.js';
import { resetMaskCache } from '../../../src/recording/canvas/privacy.js';
import { ArgSerializer } from '../../../src/recording/canvas/arg-serializer.js';

function makeConfig(mask = false): SessionRecorderConfig {
  return {
    canvas: { enabled: true, webgl: false, targetFPS: 10, quality: 'adaptive',
      mask, maskSelectors: mask ? [] : [], maxEpochCalls: 5000, maxCheckpointPixels: 2_000_000 },
  } as unknown as SessionRecorderConfig;
}

function makeCtx(): CanvasRenderingContext2D {
  const ctx: Partial<CanvasRenderingContext2D> = {
    fillStyle: '#000', canvas: { width: 100, height: 100 } as HTMLCanvasElement,
    fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(),
    fill: vi.fn(), stroke: vi.fn(), clearRect: vi.fn(),
    createLinearGradient: vi.fn().mockReturnValue({
      addColorStop: vi.fn(),
    }),
    createPattern: vi.fn().mockReturnValue({ _tag: 'mock-pattern' }),
  };
  return ctx as CanvasRenderingContext2D;
}

function makeCanvas(masked = false): HTMLCanvasElement {
  const c = { width: 100, height: 100, matches: vi.fn().mockReturnValue(masked) } as unknown as HTMLCanvasElement;
  return c;
}

describe('DRAWING_METHODS', () => {
  it('contains clearRect, fillRect, fill, stroke', () => {
    expect(DRAWING_METHODS.has('clearRect')).toBe(true);
    expect(DRAWING_METHODS.has('fillRect')).toBe(true);
    expect(DRAWING_METHODS.has('fill')).toBe(true);
    expect(DRAWING_METHODS.has('stroke')).toBe(true);
  });
  it('does not contain save, restore, translate, measureText', () => {
    expect(DRAWING_METHODS.has('save')).toBe(false);
    expect(DRAWING_METHODS.has('restore')).toBe(false);
    expect(DRAWING_METHODS.has('translate')).toBe(false);
  });
});

describe('unmasked canvas proxy', () => {
  let events: RecordingEvent[];
  let proxy: CanvasRenderingContext2D;

  beforeEach(() => {
    resetMaskCache();
    events = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const canvas = makeCanvas(false);
    const ctx = makeCtx();
    const serializer = new ArgSerializer();
    proxy = createCanvas2DProxy(ctx, {
      canvasId: 1, canvas, config: makeConfig(false), dispatcher,
      getEpoch: () => 0,
      onEpochMethod: vi.fn(),
      onDrawCall: vi.fn(),
      serializer,
    });
  });

  it('records canvas-2d-call when fillRect is called', () => {
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 100, 100);
    const call = events.find(e => e.type === 'canvas-2d-call');
    expect(call).toBeDefined();
    expect((call as any).method).toBe('fillRect');
  });

  it('records canvas-2d-call when save is called', () => {
    (proxy.save as ReturnType<typeof vi.fn>)();
    const call = events.find(e => e.type === 'canvas-2d-call');
    expect(call).toBeDefined();
    expect((call as any).method).toBe('save');
  });

  it('records canvas-2d-prop when fillStyle is set', () => {
    (proxy as any).fillStyle = 'red';
    const prop = events.find(e => e.type === 'canvas-2d-prop');
    expect(prop).toBeDefined();
    expect((prop as any).prop).toBe('fillStyle');
  });

  it('still calls the real context method', () => {
    const ctx = makeCtx();
    const serializer = new ArgSerializer();
    const p = createCanvas2DProxy(ctx, {
      canvasId: 1, canvas: makeCanvas(false), config: makeConfig(false),
      dispatcher: { active: true, record: () => {} },
      getEpoch: () => 0, onEpochMethod: vi.fn(), onDrawCall: vi.fn(), serializer,
    });
    (p.fillRect as ReturnType<typeof vi.fn>)(1, 2, 3, 4);
    expect(ctx.fillRect).toHaveBeenCalledWith(1, 2, 3, 4);
  });
});

describe('masked canvas proxy', () => {
  let events: RecordingEvent[];
  let proxy: CanvasRenderingContext2D;
  let ctx: CanvasRenderingContext2D;

  beforeEach(() => {
    resetMaskCache();
    events = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const canvas = makeCanvas(true);
    ctx = makeCtx();
    const serializer = new ArgSerializer();
    proxy = createCanvas2DProxy(ctx, {
      canvasId: 1, canvas, config: makeConfig(true), dispatcher,
      getEpoch: () => 0, onEpochMethod: vi.fn(), onDrawCall: vi.fn(), serializer,
    });
  });

  it('records fillStyle+fillRect replacement for fillRect calls', () => {
    (proxy.fillRect as ReturnType<typeof vi.fn>)(10, 10, 50, 50);
    const props = events.filter(e => e.type === 'canvas-2d-prop');
    const calls = events.filter(e => e.type === 'canvas-2d-call');
    expect(props).toHaveLength(1);
    expect((props[0] as any).prop).toBe('fillStyle');
    expect(calls).toHaveLength(1);
    expect((calls[0] as any).method).toBe('fillRect');
  });

  it('does NOT record events for save() — state method passes silently', () => {
    (proxy.save as ReturnType<typeof vi.fn>)();
    expect(events).toHaveLength(0);
  });

  it('does NOT record events for translate() — state method passes silently', () => {
    (proxy.translate as ReturnType<typeof vi.fn>)(10, 20);
    expect(events).toHaveLength(0);
  });

  it('still calls through to real context', () => {
    (proxy.fillRect as ReturnType<typeof vi.fn>)(0, 0, 100, 100);
    expect(ctx.fillRect).toHaveBeenCalled();
  });
});

describe('pattern factory interception', () => {
  it('emits canvas-pattern-init when createPattern is called', () => {
    resetMaskCache();
    const events: RecordingEvent[] = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const canvas = makeCanvas(false);
    const ctx = makeCtx();
    const serializer = new ArgSerializer();
    const proxy = createCanvas2DProxy(ctx, {
      canvasId: 1, canvas, config: makeConfig(false), dispatcher,
      getEpoch: () => 0, onEpochMethod: vi.fn(), onDrawCall: vi.fn(), serializer,
    });

    (proxy.createPattern as ReturnType<typeof vi.fn>)(canvas, 'repeat');

    const initEvent = events.find(e => e.type === 'canvas-pattern-init');
    expect(initEvent).toBeDefined();
    expect((initEvent as any).patternId).toEqual(expect.any(Number));
  });
});

describe('gradient factory interception', () => {
  let events: RecordingEvent[];
  let proxy: CanvasRenderingContext2D;

  beforeEach(() => {
    resetMaskCache();
    events = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const canvas = makeCanvas(false);
    const ctx = makeCtx();
    const serializer = new ArgSerializer();
    proxy = createCanvas2DProxy(ctx, {
      canvasId: 1, canvas, config: makeConfig(false), dispatcher,
      getEpoch: () => 0,
      onEpochMethod: vi.fn(),
      onDrawCall: vi.fn(),
      serializer,
    });
  });

  it('emits canvas-gradient-init when createLinearGradient is called', () => {
    (proxy.createLinearGradient as ReturnType<typeof vi.fn>)(0, 0, 100, 0);
    const initEvent = events.find(e => e.type === 'canvas-gradient-init');
    expect(initEvent).toBeDefined();
    expect((initEvent as any).kind).toBe('linear');
    expect((initEvent as any).gradientId).toEqual(expect.any(Number));
  });

  it('emits canvas-gradient-stop when addColorStop is called on the returned gradient', () => {
    const gradient = (proxy.createLinearGradient as ReturnType<typeof vi.fn>)(0, 0, 100, 0);
    gradient.addColorStop(0, '#ff0000');
    const stopEvent = events.find(e => e.type === 'canvas-gradient-stop');
    expect(stopEvent).toBeDefined();
    expect((stopEvent as any).offset).toBe(0);
    expect((stopEvent as any).color).toBe('#ff0000');
  });
});
