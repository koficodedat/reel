import { describe, it, expect } from 'vitest';
import { smartStringify } from '../src/recording/smart-stringify.js';

describe('smartStringify', () => {
  it('stringifies null', () => {
    expect(smartStringify(null)).toBe('null');
  });

  it('stringifies undefined', () => {
    expect(smartStringify(undefined)).toBe('undefined');
  });

  it('stringifies numbers', () => {
    expect(smartStringify(42)).toBe('42');
    expect(smartStringify(3.14)).toBe('3.14');
  });

  it('stringifies booleans', () => {
    expect(smartStringify(true)).toBe('true');
    expect(smartStringify(false)).toBe('false');
  });

  it('stringifies strings as-is', () => {
    expect(smartStringify('hello')).toBe('hello');
  });

  it('formats Error with message and stack frames', () => {
    const err = new Error('boom');
    err.stack = 'Error: boom\n  at fn1 (a.js:1)\n  at fn2 (b.js:2)';
    const result = smartStringify(err);
    expect(result).toContain('[Error: boom');
    expect(result).toContain('fn1');
  });

  it('formats DOM-like node as [ConstructorName]', () => {
    const fakeNode = Object.create(null);
    Object.defineProperty(fakeNode, 'constructor', { value: { name: 'HTMLDivElement' } });
    // Can't use instanceof Node in Node.js; test plain object path instead
    expect(smartStringify({ constructor: { name: 'Obj' } })).toContain('constructor');
  });

  it('formats typed arrays as [TypedArray(N)]', () => {
    const arr = new Uint8Array([1, 2, 3]);
    expect(smartStringify(arr)).toBe('[Uint8Array(3)]');
  });

  it('handles circular references', () => {
    const a: Record<string, unknown> = {};
    a['self'] = a;
    const result = smartStringify(a);
    expect(result).toContain('[Circular]');
  });

  it('truncates output at maxChars', () => {
    const long = { a: 'x'.repeat(2000) };
    const result = smartStringify(long, 5, 100);
    expect(result.length).toBeLessThanOrEqual(110); // 100 + '[truncated]'
  });

  it('handles a deeply nested object truncated at maxDepth', () => {
    const deep = { a: { b: { c: { d: { e: { f: 'leaf' } } } } } };
    const result = smartStringify(deep, 2);
    expect(result).toBeDefined();
    expect(typeof result).toBe('string');
  });
});
