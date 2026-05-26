import type { SerializedArg, PathSource } from '../events.js';

let nextPathId     = 1;
let nextGradientId = 1;
let nextPatternId  = 1;

export function resetArgSerializer(): void {
  nextPathId = 1; nextGradientId = 1; nextPatternId = 1;
}

export class ArgSerializer {
  readonly #path2dRegistry   = new WeakMap<object, number>();
  readonly #gradientRegistry = new WeakMap<object, number>();
  readonly #patternRegistry  = new WeakMap<object, number>();
  readonly #blobRegistry     = new WeakMap<object, [number, number]>();

  registerPath2D(path: object, _source: PathSource): number {
    const id = nextPathId++;
    this.#path2dRegistry.set(path, id);
    return id;
  }

  registerGradient(grad: object): number {
    const id = nextGradientId++;
    this.#gradientRegistry.set(grad, id);
    return id;
  }

  registerPattern(pat: object): number {
    const id = nextPatternId++;
    this.#patternRegistry.set(pat, id);
    return id;
  }

  registerBlob(bitmap: object, hashHi: number, hashLo: number): void {
    this.#blobRegistry.set(bitmap, [hashHi, hashLo]);
  }

  serializeArg(value: unknown): SerializedArg {
    if (value === null || value === undefined) return { k: 'null' };
    if (typeof value === 'number') return { k: 'n', v: value };
    if (typeof value === 'string') return { k: 's', v: value };
    if (typeof value === 'boolean') return { k: 'b', v: value };
    if (value instanceof Float32Array || value instanceof Float64Array) {
      return { k: 'n[]', v: Array.from(value) };
    }
    if (typeof value === 'object') {
      const pathId = this.#path2dRegistry.get(value);
      if (pathId !== undefined) return { k: 'path2d', pathId };
      const gradientId = this.#gradientRegistry.get(value);
      if (gradientId !== undefined) return { k: 'gradient', gradientId };
      const patternId = this.#patternRegistry.get(value);
      if (patternId !== undefined) return { k: 'pattern', patternId };
      const blobHash = this.#blobRegistry.get(value);
      if (blobHash !== undefined) return { k: 'bitmap', hashHi: blobHash[0], hashLo: blobHash[1] };
    }
    return { k: 'null' };
  }

  serializeArgs(args: unknown[]): SerializedArg[] {
    return args.map(a => this.serializeArg(a));
  }
}
