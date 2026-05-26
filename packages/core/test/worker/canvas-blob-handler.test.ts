import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCanvasBlobHandler, createCanvasFlushHandler } from '../../src/worker/worker.js';
import type { RecordingEvent } from '../../src/recording/events.js';

describe('createCanvasBlobHandler', () => {
  it('writes blob to IDB via writeCanvasBlob', async () => {
    const writeCanvasBlob = vi.fn().mockResolvedValue(undefined);
    const flushPendingFn = vi.fn();
    const pendingBlobHashes = new Set<string>();
    const pendingEvents: RecordingEvent[] = [];

    const handler = createCanvasBlobHandler(
      'sess-1', writeCanvasBlob, pendingBlobHashes, pendingEvents, flushPendingFn,
    );

    const data = new ArrayBuffer(4);
    await handler({ type: 'canvas-blob', hashHi: 1, hashLo: 2, width: 1, height: 1, data });

    expect(writeCanvasBlob).toHaveBeenCalledWith(
      expect.any(Object),
      'sess-1',
      { hashHi: 1, hashLo: 2, width: 1, height: 1, data: expect.any(Uint8Array) },
    );
    expect(flushPendingFn).toHaveBeenCalled();
    expect(pendingBlobHashes.has('1:2')).toBe(false);
  });

  it('removes hash from pendingBlobHashes after write', async () => {
    const writeCanvasBlob = vi.fn().mockResolvedValue(undefined);
    const pendingBlobHashes = new Set<string>(['1:2']);
    const pendingEvents: RecordingEvent[] = [];
    const flushPendingFn = vi.fn();

    const handler = createCanvasBlobHandler(
      'sess-1', writeCanvasBlob, pendingBlobHashes, pendingEvents, flushPendingFn,
    );

    await handler({ type: 'canvas-blob', hashHi: 1, hashLo: 2, width: 1, height: 1, data: new ArrayBuffer(4) });
    expect(pendingBlobHashes.has('1:2')).toBe(false);
  });
});

describe('createCanvasFlushHandler', () => {
  it('sends canvas-flush-ack after draining pending IDB writes', async () => {
    const post = vi.fn();
    const drainFn = vi.fn().mockResolvedValue(undefined);
    const handler = createCanvasFlushHandler(post, drainFn);

    await handler({ type: 'canvas-flush' });
    expect(drainFn).toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith({ type: 'canvas-flush-ack' });
  });
});

// MC transport canvas-blob handling (worker.ts self.onmessage after mc-init) requires a real
// Worker context — covered by tier-2 integration tests, not exercisable as a unit test.

describe('flushPendingEvents ordering', () => {
  it('invokes flushPending with updated hash set after write', async () => {
    const writeCanvasBlob = vi.fn().mockResolvedValue(undefined);
    const pendingBlobHashes = new Set<string>(['1:2', '3:4']);
    const pendingEvents: RecordingEvent[] = [];
    let capturedHashes: Set<string> | null = null;
    const flushPendingFn = vi.fn().mockImplementation((hs: Set<string>) => {
      capturedHashes = new Set(hs);
    });

    const handler = createCanvasBlobHandler(
      'sess-1', writeCanvasBlob, pendingBlobHashes, pendingEvents, flushPendingFn,
    );

    await handler({ type: 'canvas-blob', hashHi: 1, hashLo: 2, width: 10, height: 10, data: new ArrayBuffer(400) });

    expect(flushPendingFn).toHaveBeenCalled();
    // hash 1:2 must be removed before flushPending is called
    expect(capturedHashes!.has('1:2')).toBe(false);
    // hash 3:4 must still be present (not yet delivered)
    expect(capturedHashes!.has('3:4')).toBe(true);
  });
});
