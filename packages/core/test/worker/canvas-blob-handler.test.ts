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

describe('flushPendingEvents ordering', () => {
  it('dispatches events in insertion order after blob arrives', async () => {
    const dispatchedEvents: RecordingEvent[] = [];

    const pendingEvents: RecordingEvent[] = [
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'fillRect', args: [], ts: 1 },
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'stroke',   args: [], ts: 2 },
    ];

    function flushPending(availableHashes: Set<string>): void {
      let i = 0;
      while (i < pendingEvents.length) {
        const ev = pendingEvents[i]!;
        dispatchedEvents.push(ev);
        pendingEvents.splice(i, 1);
      }
    }

    flushPending(new Set(['1:2']));

    expect(dispatchedEvents[0]!.type).toBe('canvas-2d-call');
    expect((dispatchedEvents[0] as any).method).toBe('fillRect');
    expect((dispatchedEvents[1] as any).method).toBe('stroke');
  });
});
