import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isCanvasMasked, isCanvasMaskedCached, resetMaskCache } from '../../../src/recording/canvas/privacy.js';
import type { SessionRecorderConfig } from '../../../src/config/types.js';

function makeConfig(overrides: Partial<SessionRecorderConfig['canvas']> = {}): SessionRecorderConfig {
  return {
    canvas: { enabled: true, webgl: false, targetFPS: 10, quality: 'adaptive', mask: false, maskSelectors: [], maxEpochCalls: 5000, maxCheckpointPixels: 2_000_000, ...overrides },
  } as unknown as SessionRecorderConfig;
}

function makeCanvas(matchesSelector = false): HTMLElement {
  const el = document.createElement('canvas');
  el.matches = vi.fn().mockReturnValue(matchesSelector);
  return el;
}

describe('isCanvasMasked', () => {
  it('returns true when config.canvas.mask is true regardless of selectors', () => {
    const canvas = makeCanvas(false);
    expect(isCanvasMasked(canvas, makeConfig({ mask: true }))).toBe(true);
  });

  it('returns false when mask is false and no maskSelectors', () => {
    const canvas = makeCanvas(false);
    expect(isCanvasMasked(canvas, makeConfig())).toBe(false);
  });

  it('returns true when canvas matches a maskSelector', () => {
    const el = document.createElement('canvas');
    el.className = 'secret';
    document.body.appendChild(el);
    const config = makeConfig({ maskSelectors: ['.secret'] });
    expect(isCanvasMasked(el, config)).toBe(true);
    document.body.removeChild(el);
  });
});

describe('isCanvasMaskedCached', () => {
  beforeEach(() => { resetMaskCache(); });

  it('returns the same value on subsequent calls without re-evaluating', () => {
    const canvas = makeCanvas(false);
    const config = makeConfig({ maskSelectors: ['.secret'] });
    const spy = vi.spyOn(canvas, 'matches');
    isCanvasMaskedCached(canvas, config);
    isCanvasMaskedCached(canvas, config);
    isCanvasMaskedCached(canvas, config);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('caches true for a matching canvas', () => {
    const el = document.createElement('canvas');
    el.className = 'private';
    document.body.appendChild(el);
    const config = makeConfig({ maskSelectors: ['.private'] });
    expect(isCanvasMaskedCached(el, config)).toBe(true);
    expect(isCanvasMaskedCached(el, config)).toBe(true);
    document.body.removeChild(el);
  });
});
