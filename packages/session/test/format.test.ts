import { describe, it, expect } from 'vitest';
import { assembleReelFile, MAGIC, FORMAT_VERSION } from '../src/format.js';
import { decodeReelFile } from '../src/decode.js';
import type { ReelFormatError } from '../src/format.js';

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

describe('decodeReelFile — invalid magic', () => {
  it('throws invalid-magic for 0-byte buffer', () => {
    let err: ReelFormatError | null = null;
    try { decodeReelFile(new Uint8Array(0)); } catch (e) { err = e as ReelFormatError; }
    expect(err?.code).toBe('invalid-magic');
  });

  it('throws invalid-magic for 3-byte buffer (too short for magic)', () => {
    let err: ReelFormatError | null = null;
    try { decodeReelFile(new Uint8Array([0x53, 0x52, 0x45])); } catch (e) { err = e as ReelFormatError; }
    expect(err?.code).toBe('invalid-magic');
  });

  it('throws invalid-magic when first 4 bytes are not SREC', () => {
    let err: ReelFormatError | null = null;
    try { decodeReelFile(new Uint8Array([0x00, 0x00, 0x00, 0x00])); } catch (e) { err = e as ReelFormatError; }
    expect(err?.code).toBe('invalid-magic');
  });
});

describe('decodeReelFile — unsupported version', () => {
  it('throws unsupported-version for unknown format_version with correct version field', () => {
    const buf = new Uint8Array(assembleReelFile(BASE, []));
    buf[4] = 0x02; // corrupt version byte
    let err: ReelFormatError | null = null;
    try { decodeReelFile(buf); } catch (e) { err = e as ReelFormatError; }
    expect(err?.code).toBe('unsupported-version');
    expect(err?.version).toBe(0x02);
  });
});

describe('decodeReelFile — corrupt data', () => {
  it('throws corrupt-data when sessionIdLength points past buffer end', () => {
    const buf = new Uint8Array(assembleReelFile({ ...BASE, sessionId: 'x' }, []));
    buf[5] = 255; // sessionIdLength field at offset 5
    let err: ReelFormatError | null = null;
    try { decodeReelFile(buf); } catch (e) { err = e as ReelFormatError; }
    expect(err?.code).toBe('corrupt-data');
  });

  it('throws corrupt-data when urlLength points past buffer end', () => {
    const enc = new TextEncoder();
    const sid = enc.encode('x');
    // urlLength field is at: 4(magic)+1(ver)+1(sidLen)+1(sid)+16(timestamps) = 23
    const buf = new Uint8Array(assembleReelFile({ ...BASE, sessionId: 'x', url: 'http://a.com' }, []));
    const urlLenOffset = 4 + 1 + 1 + sid.byteLength + 8 + 8;
    const view = new DataView(buf.buffer);
    view.setUint16(urlLenOffset, 65535); // urlLength = 65535, exceeds buffer
    let err: ReelFormatError | null = null;
    try { decodeReelFile(buf); } catch (e) { err = e as ReelFormatError; }
    expect(err?.code).toBe('corrupt-data');
  });

  it('throws corrupt-data when chunkLength exceeds remaining bytes', () => {
    const chunk = new Uint8Array([0xde, 0xad]);
    const buf = new Uint8Array(assembleReelFile(BASE, [chunk]));
    // chunkLength field is buf.byteLength - chunk.byteLength - 4 bytes from start
    const chunkLenOffset = buf.byteLength - chunk.byteLength - 4;
    const view = new DataView(buf.buffer);
    view.setUint32(chunkLenOffset, 9999); // exceeds remaining buffer
    let err: ReelFormatError | null = null;
    try { decodeReelFile(buf); } catch (e) { err = e as ReelFormatError; }
    expect(err?.code).toBe('corrupt-data');
  });
});

describe('decodeReelFile — round-trip', () => {
  it('preserves all header fields', () => {
    const decoded = decodeReelFile(assembleReelFile(BASE, []));
    expect(decoded.sessionId).toBe(BASE.sessionId);
    expect(decoded.startedAt).toBe(BASE.startedAt);
    expect(decoded.stoppedAt).toBe(BASE.stoppedAt);
    expect(decoded.url).toBe(BASE.url);
  });

  it('preserves chunks in insertion order', () => {
    const a = new Uint8Array([0x01, 0x02]);
    const b = new Uint8Array([0x03, 0x04, 0x05]);
    const decoded = decodeReelFile(assembleReelFile(BASE, [a, b]));
    expect(decoded.chunks).toHaveLength(2);
    expect(decoded.chunks[0]).toEqual(a);
    expect(decoded.chunks[1]).toEqual(b);
  });

  it('handles zero-chunk session', () => {
    const decoded = decodeReelFile(assembleReelFile(BASE, []));
    expect(decoded.chunks).toHaveLength(0);
  });

  it('round-trips non-ASCII URL (UTF-8 byte length)', () => {
    const header = { ...BASE, url: 'https://example.com/路径' };
    expect(decodeReelFile(assembleReelFile(header, [])).url).toBe(header.url);
  });

  it('round-trips URL at max byte length (65535 bytes)', () => {
    const prefix = 'https://example.com/';
    const longUrl = prefix + 'a'.repeat(65535 - prefix.length);
    const enc = new TextEncoder();
    expect(enc.encode(longUrl).byteLength).toBe(65535);
    const decoded = decodeReelFile(assembleReelFile({ ...BASE, url: longUrl }, []));
    expect(decoded.url).toBe(longUrl);
  });

  it('accepts ArrayBuffer input', () => {
    const data = assembleReelFile(BASE, []);
    const decoded = decodeReelFile(data.buffer as ArrayBuffer);
    expect(decoded.sessionId).toBe(BASE.sessionId);
  });

  it('chunks contain raw Uint8Array bytes, not decoded event objects', () => {
    const rawBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const decoded = decodeReelFile(assembleReelFile(BASE, [rawBytes]));
    expect(decoded.chunks[0]).toBeInstanceOf(Uint8Array);
    expect(decoded.chunks[0]).toEqual(rawBytes);
  });

  it('SessionData has no shareUrl field', () => {
    const decoded = decodeReelFile(assembleReelFile(BASE, []));
    expect('shareUrl' in decoded).toBe(false);
  });
});
