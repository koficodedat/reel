import type { SessionRecorderConfig } from '../../config/types.js';

type CanvasLike = HTMLCanvasElement | OffscreenCanvas;

let _maskCache = new WeakMap<CanvasLike, boolean>();

export function resetMaskCache(): void {
  _maskCache = new WeakMap();
}

export function isCanvasMasked(canvas: CanvasLike, config: SessionRecorderConfig): boolean {
  if (config.canvas.mask) return true;
  if (!config.canvas.maskSelectors.length) return false;
  if (!(canvas instanceof HTMLElement)) return false;
  return config.canvas.maskSelectors.some(sel => {
    try { return canvas.matches(sel); } catch { return false; }
  });
}

export function isCanvasMaskedCached(canvas: CanvasLike, config: SessionRecorderConfig): boolean {
  const cached = _maskCache.get(canvas);
  if (cached !== undefined) return cached;
  const result = isCanvasMasked(canvas, config);
  _maskCache.set(canvas, result);
  return result;
}

export function populateMaskCache(canvas: CanvasLike, config: SessionRecorderConfig): void {
  if (!_maskCache.has(canvas)) {
    _maskCache.set(canvas, isCanvasMasked(canvas, config));
  }
}
