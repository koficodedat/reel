import { describe, it, expect, beforeEach } from 'vitest';
import {
  ArgSerializer, resetArgSerializer,
} from '../../../src/recording/canvas/arg-serializer.js';
import type { SerializedArg } from '../../../src/recording/events.js';

let serializer: ArgSerializer;

beforeEach(() => {
  resetArgSerializer();
  serializer = new ArgSerializer();
});

describe('serializeArg — primitive types', () => {
  it('serializes number', () => {
    expect(serializer.serializeArg(42)).toEqual({ k: 'n', v: 42 });
  });
  it('serializes string', () => {
    expect(serializer.serializeArg('red')).toEqual({ k: 's', v: 'red' });
  });
  it('serializes boolean', () => {
    expect(serializer.serializeArg(true)).toEqual({ k: 'b', v: true });
  });
  it('serializes null', () => {
    expect(serializer.serializeArg(null)).toEqual({ k: 'null' });
  });
  it('serializes undefined as null', () => {
    expect(serializer.serializeArg(undefined)).toEqual({ k: 'null' });
  });
  it('serializes Float32Array as n[]', () => {
    expect(serializer.serializeArg(new Float32Array([1, 2, 3]))).toEqual({ k: 'n[]', v: [1, 2, 3] });
  });
  it('serializes Float64Array as n[]', () => {
    expect(serializer.serializeArg(new Float64Array([4.5, 5.5]))).toEqual({ k: 'n[]', v: [4.5, 5.5] });
  });
});

describe('serializeArg — registered objects', () => {
  it('serializes a registered Path2D by pathId', () => {
    const path = {} as Path2D;
    const pathId = serializer.registerPath2D(path, { kind: 'empty' });
    expect(serializer.serializeArg(path)).toEqual({ k: 'path2d', pathId });
  });

  it('serializes a registered gradient by gradientId', () => {
    const grad = {} as CanvasGradient;
    const gradientId = serializer.registerGradient(grad);
    expect(serializer.serializeArg(grad)).toEqual({ k: 'gradient', gradientId });
  });

  it('serializes a registered pattern by patternId', () => {
    const pat = {} as CanvasPattern;
    const patternId = serializer.registerPattern(pat);
    expect(serializer.serializeArg(pat)).toEqual({ k: 'pattern', patternId });
  });

  it('serializes unrecognized object as null', () => {
    expect(serializer.serializeArg({})).toEqual({ k: 'null' });
  });
});

describe('serializeArgs', () => {
  it('serializes an array of args', () => {
    const result = serializer.serializeArgs([0, 0, 100, 100]);
    expect(result).toEqual<SerializedArg[]>([
      { k: 'n', v: 0 }, { k: 'n', v: 0 }, { k: 'n', v: 100 }, { k: 'n', v: 100 },
    ]);
  });
});
