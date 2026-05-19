import { describe, it, expect } from 'vitest';
import { assembleReelFile, MAGIC, FORMAT_VERSION } from '../src/format.js';

const BASE = {
  sessionId: '550e8400-e29b-41d4-a716-446655440000',
  startedAt: 1747600000000,
  stoppedAt: 1747600443412,
  url: 'https://example.com/checkout',
};

describe('assembleReelFile — validation', () => {
  it('throws session-id-empty for empty sessionId', () => {
    expect(() => assembleReelFile({ ...BASE, sessionId: '' }, [])).toThrow('session-id-empty');
  });

  it('throws session-id-too-long for sessionId > 255 UTF-8 bytes', () => {
    expect(() => assembleReelFile({ ...BASE, sessionId: 'a'.repeat(256) }, [])).toThrow('session-id-too-long');
  });

  it('throws url-empty for empty url', () => {
    expect(() => assembleReelFile({ ...BASE, url: '' }, [])).toThrow('url-empty');
  });

  it('throws url-too-long for url > 65535 UTF-8 bytes', () => {
    const prefix = 'https://example.com/';
    const longUrl = prefix + 'a'.repeat(65536 - prefix.length + 1);
    expect(() => assembleReelFile({ ...BASE, url: longUrl }, [])).toThrow('url-too-long');
  });

  it('throws invalid-timestamps when stoppedAt < startedAt', () => {
    expect(() => assembleReelFile({ ...BASE, stoppedAt: BASE.startedAt - 1 }, [])).toThrow('invalid-timestamps');
  });
});

describe('assembleReelFile — output shape', () => {
  it('returns a Uint8Array', () => {
    expect(assembleReelFile(BASE, [])).toBeInstanceOf(Uint8Array);
  });

  it('starts with SREC magic bytes (0x53, 0x52, 0x45, 0x43)', () => {
    const out = assembleReelFile(BASE, []);
    expect(out[0]).toBe(0x53);
    expect(out[1]).toBe(0x52);
    expect(out[2]).toBe(0x45);
    expect(out[3]).toBe(0x43);
  });

  it('byte 4 is FORMAT_VERSION 0x01', () => {
    const out = assembleReelFile(BASE, []);
    expect(out[4]).toBe(0x01);
  });

  it('MAGIC export matches the 4 magic bytes', () => {
    expect(MAGIC[0]).toBe(0x53);
    expect(MAGIC[1]).toBe(0x52);
    expect(MAGIC[2]).toBe(0x45);
    expect(MAGIC[3]).toBe(0x43);
  });

  it('FORMAT_VERSION export is 1', () => {
    expect(FORMAT_VERSION).toBe(1);
  });
});
