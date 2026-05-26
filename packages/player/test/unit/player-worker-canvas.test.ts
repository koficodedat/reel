import { describe, it, expect } from 'vitest';
import { collectBlobHashes } from '../../src/worker/player-worker.js';
import type { RecordingEvent } from '@reel/core';

describe('collectBlobHashes', () => {
  it('returns empty array when no canvas blob refs in events', () => {
    const events: RecordingEvent[] = [
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'fillRect', args: [], ts: 0 },
    ];
    expect(collectBlobHashes(events)).toEqual([]);
  });

  it('collects bitmap/video/idata hashes from canvas-2d-call args', () => {
    const events: RecordingEvent[] = [
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'drawImage',
        args: [{ k: 'bitmap', hashHi: 1, hashLo: 2 }], ts: 0 },
    ];
    expect(collectBlobHashes(events)).toEqual([[1, 2]]);
  });

  it('collects checkpoint hash from canvas-epoch events', () => {
    const events: RecordingEvent[] = [
      { type: 'canvas-epoch', canvasId: 1, epoch: 1, checkpoint: { hashHi: 9, hashLo: 8 }, ts: 0 },
    ];
    expect(collectBlobHashes(events)).toEqual([[9, 8]]);
  });

  it('deduplicates identical hashes', () => {
    const events: RecordingEvent[] = [
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'drawImage',
        args: [{ k: 'bitmap', hashHi: 3, hashLo: 3 }], ts: 0 },
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'drawImage',
        args: [{ k: 'bitmap', hashHi: 3, hashLo: 3 }], ts: 1 },
    ];
    expect(collectBlobHashes(events)).toEqual([[3, 3]]);
  });

  it('collects idata and video hashes from canvas-2d-call args', () => {
    const events: RecordingEvent[] = [
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'putImageData',
        args: [{ k: 'idata', hashHi: 5, hashLo: 6 }], ts: 0 },
      { type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'drawImage',
        args: [{ k: 'video', hashHi: 7, hashLo: 8 }], ts: 1 },
    ];
    expect(collectBlobHashes(events)).toEqual([[5, 6], [7, 8]]);
  });

  it('ignores canvas-epoch events without a checkpoint', () => {
    const events: RecordingEvent[] = [
      { type: 'canvas-epoch', canvasId: 1, epoch: 2, ts: 0 },
    ];
    expect(collectBlobHashes(events)).toEqual([]);
  });

  it('deduplicates hashes across canvas-epoch and canvas-2d-call', () => {
    const events: RecordingEvent[] = [
      { type: 'canvas-epoch', canvasId: 1, epoch: 1, checkpoint: { hashHi: 4, hashLo: 5 }, ts: 0 },
      { type: 'canvas-2d-call', canvasId: 1, epoch: 1, method: 'drawImage',
        args: [{ k: 'bitmap', hashHi: 4, hashLo: 5 }], ts: 1 },
    ];
    expect(collectBlobHashes(events)).toEqual([[4, 5]]);
  });
});
