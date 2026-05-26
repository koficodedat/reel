import { fnv1a64 } from './fnv1a.js';
import type { ArgSerializer } from './arg-serializer.js';

type TransferBlobFn = (data: Uint8ClampedArray, w: number, h: number) => [number, number];

const scratchPool = new Map<string, HTMLCanvasElement[]>();
const POOL_SIZE = 4;

function getScratch(w: number, h: number): HTMLCanvasElement {
  const key = `${w}x${h}`;
  const pool = scratchPool.get(key) ?? [];
  return pool.pop() ?? (() => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  })();
}

function returnScratch(c: HTMLCanvasElement): void {
  const key = `${c.width}x${c.height}`;
  const pool = scratchPool.get(key) ?? [];
  if (pool.length < POOL_SIZE) { pool.push(c); scratchPool.set(key, pool); }
}

export function snapshotCanvasSync(source: HTMLCanvasElement | OffscreenCanvas): Uint8ClampedArray | null {
  try {
    const w = source.width; const h = source.height;
    if (!w || !h) return null;
    const scratch = getScratch(w, h);
    const sctx = scratch.getContext('2d');
    if (!sctx) { returnScratch(scratch); return null; }
    sctx.clearRect(0, 0, w, h);
    sctx.drawImage(source as CanvasImageSource, 0, 0);
    const data = sctx.getImageData(0, 0, w, h).data;
    returnScratch(scratch);
    return data;
  } catch { return null; }
}

export function snapshotWebGLCanvasSync(source: HTMLCanvasElement): Uint8ClampedArray | null {
  return snapshotCanvasSync(source);
}

let _transfer: TransferBlobFn | null = null;
let _serializer: ArgSerializer | null = null;
let originalCreateImageBitmap: typeof globalThis.createImageBitmap | undefined;

export function installImageBitmapInterception(
  transferBlob: TransferBlobFn,
  serializer: ArgSerializer,
): void {
  if (typeof globalThis.createImageBitmap !== 'function') return;
  _transfer = transferBlob;
  _serializer = serializer;
  originalCreateImageBitmap = globalThis.createImageBitmap;

  (globalThis as any).createImageBitmap = async (source: ImageBitmapSource, ...args: unknown[]) => {
    let snapshot: Uint8ClampedArray | null = null;
    if (source instanceof HTMLCanvasElement || (typeof OffscreenCanvas !== 'undefined' && source instanceof OffscreenCanvas)) {
      snapshot = snapshotCanvasSync(source);
    }
    const bitmap = await originalCreateImageBitmap!(source as any, ...(args as any[]));
    if (snapshot && _transfer && _serializer) {
      const [hashHi, hashLo] = _transfer(snapshot, bitmap.width, bitmap.height);
      _serializer.registerBlob(bitmap, hashHi, hashLo);
    }
    return bitmap;
  };
}

export function uninstallImageBitmapInterception(): void {
  if (originalCreateImageBitmap) {
    globalThis.createImageBitmap = originalCreateImageBitmap;
    originalCreateImageBitmap = undefined;
  }
  _transfer = null; _serializer = null;
}

export { fnv1a64 };
