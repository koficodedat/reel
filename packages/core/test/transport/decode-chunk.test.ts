import { describe, it, expect } from 'vitest';
import { encode, decode, decodeChunk } from '../../src/transport/codec.js';
import { PAYLOAD_OFFSET } from '../../src/transport/sab-constants.js';
import type { RecordingEvent } from '../../src/recording/events.js';

function stripped(event: RecordingEvent): Uint8Array {
  return encode(event).subarray(PAYLOAD_OFFSET);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out;
}

describe('decodeChunk', () => {
  it('returns [] for empty chunk', () => {
    expect(decodeChunk(new Uint8Array(0))).toEqual([]);
  });

  it('decodes a single-event chunk', () => {
    const ev: RecordingEvent = { type: 'scroll', targetNodeId: 1, x: 10, y: 20, ts: 1000 };
    expect(decodeChunk(stripped(ev))).toEqual([ev]);
  });

  it('decodes a multi-event chunk (3 different types)', () => {
    const evs: RecordingEvent[] = [
      { type: 'scroll', targetNodeId: 1, x: 0, y: 0, ts: 1000 },
      { type: 'input', targetNodeId: 2, value: 'hello', ts: 2000 },
      { type: 'attr-change', nodeId: 3, name: 'class', value: 'active', ts: 3000 },
    ];
    expect(decodeChunk(concat(...evs.map(stripped)))).toEqual(evs);
  });

  it('throws on truncated chunk (last byte removed)', () => {
    const buf = stripped({ type: 'resize', width: 800, height: 600, ts: 100 });
    expect(() => decodeChunk(buf.subarray(0, buf.byteLength - 1))).toThrow();
  });

  it('throws on unknown event type byte in middle of chunk', () => {
    const good = stripped({ type: 'resize', width: 800, height: 600, ts: 100 });
    const bad = new Uint8Array([0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    expect(() => decodeChunk(concat(good, bad))).toThrow();
  });

  it('existing decode() is unchanged', () => {
    const ev: RecordingEvent = { type: 'navigation', url: 'https://x.com', method: 'push', ts: 500 };
    expect(decode(stripped(ev))).toEqual(ev);
  });

  it('round-trips structural events (no ts field)', () => {
    const ev: RecordingEvent = { type: 'node-removed', nodeId: 42 };
    expect(decodeChunk(stripped(ev))).toEqual([ev]);
  });
});
