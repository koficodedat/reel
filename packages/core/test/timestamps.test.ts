import { describe, it, expect, expectTypeOf } from 'vitest';
import { ts, at, ms, type Ts, type At, type Ms } from '../src/types/timestamps.js';

describe('timestamp constructors', () => {
  it('ts() returns the same numeric value at runtime', () => {
    expect(ts(100)).toBe(100);
  });

  it('at() returns the same numeric value at runtime', () => {
    expect(at(1_000_000)).toBe(1_000_000);
  });

  it('ms() returns the same numeric value at runtime', () => {
    expect(ms(500)).toBe(500);
  });

  it('Ts is a subtype of number', () => {
    expectTypeOf(ts(0)).toMatchTypeOf<number>();
  });

  it('At is a subtype of number', () => {
    expectTypeOf(at(0)).toMatchTypeOf<number>();
  });

  it('Ms is a subtype of number', () => {
    expectTypeOf(ms(0)).toMatchTypeOf<number>();
  });
});
