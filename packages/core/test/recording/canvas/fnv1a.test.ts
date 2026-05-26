import { describe, it, expect } from 'vitest';
import { fnv1a64 } from '../../../src/recording/canvas/fnv1a.js';

describe('fnv1a64', () => {
  it('returns a two-element tuple of numbers', () => {
    const result = fnv1a64(new Uint8ClampedArray([255, 0, 0, 255]));
    expect(result).toHaveLength(2);
    expect(typeof result[0]).toBe('number');
    expect(typeof result[1]).toBe('number');
  });

  it('returns identical results for identical input', () => {
    const a = new Uint8ClampedArray([1, 2, 3, 4]);
    const b = new Uint8ClampedArray([1, 2, 3, 4]);
    expect(fnv1a64(a)).toEqual(fnv1a64(b));
  });

  it('returns distinct results for distinct input', () => {
    const a = fnv1a64(new Uint8ClampedArray([1, 2, 3, 4]));
    const b = fnv1a64(new Uint8ClampedArray([4, 3, 2, 1]));
    expect(a).not.toEqual(b);
  });

  it('handles empty input without throwing', () => {
    expect(() => fnv1a64(new Uint8ClampedArray([]))).not.toThrow();
  });

  it('returns u32-range values — both hi and lo are non-negative integers <= 0xFFFFFFFF', () => {
    const [hi, lo] = fnv1a64(new Uint8ClampedArray([10, 20, 30, 40, 50]));
    expect(hi).toBeGreaterThanOrEqual(0);
    expect(hi).toBeLessThanOrEqual(0xFFFFFFFF);
    expect(lo).toBeGreaterThanOrEqual(0);
    expect(lo).toBeLessThanOrEqual(0xFFFFFFFF);
  });
});
