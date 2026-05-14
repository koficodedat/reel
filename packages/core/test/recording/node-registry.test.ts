import { describe, it, expect } from 'vitest';
import { NodeRegistry } from '../../src/recording/node-registry.js';

describe('NodeRegistry', () => {
  it('getId assigns a new ID on first call and returns the same ID on repeat calls', () => {
    const reg = new NodeRegistry();
    const div = document.createElement('div');
    const id1 = reg.getId(div);
    const id2 = reg.getId(div);
    expect(typeof id1).toBe('number');
    expect(id1).toBe(id2);
  });

  it('different nodes get different IDs', () => {
    const reg = new NodeRegistry();
    const a = document.createElement('div');
    const b = document.createElement('span');
    expect(reg.getId(a)).not.toBe(reg.getId(b));
  });

  it('has() returns false before getId, true after', () => {
    const reg = new NodeRegistry();
    const el = document.createElement('p');
    expect(reg.has(el)).toBe(false);
    reg.getId(el);
    expect(reg.has(el)).toBe(true);
  });
});
