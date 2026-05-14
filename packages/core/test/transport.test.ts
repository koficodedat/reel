import { describe, it, expect } from 'vitest';
import { resolveTransport } from '../src/transport/detect.js';

describe('resolveTransport', () => {
  it('returns sab when SharedArrayBuffer is available', () => {
    // Node.js always has SAB available (no COOP/COEP required in Node)
    expect(resolveTransport()).toBe('sab');
  });
});
