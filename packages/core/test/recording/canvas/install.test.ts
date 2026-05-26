import { describe, it, expect, vi, afterEach } from 'vitest';
import { installCanvas2D, uninstallCanvas2D } from '../../../src/recording/canvas/index.js';
import type { SessionRecorderConfig } from '../../../src/config/types.js';
import type { RecordingEvent } from '../../../src/recording/events.js';
import { resetInterceptorState } from '../../../src/recording/canvas/interceptor.js';
import { resetMaskCache } from '../../../src/recording/canvas/privacy.js';

function makeConfig(): SessionRecorderConfig {
  return {
    canvas: { enabled: true, webgl: false, targetFPS: 10, quality: 'adaptive',
      mask: false, maskSelectors: [], maxEpochCalls: 5000, maxCheckpointPixels: 2_000_000 },
  } as unknown as SessionRecorderConfig;
}

function makeBlobWorker() {
  return { postMessage: vi.fn(), onmessage: null, terminate: vi.fn() } as unknown as Worker;
}

afterEach(async () => {
  await uninstallCanvas2D();
  resetInterceptorState();
  resetMaskCache();
});

describe('installCanvas2D wiring', () => {
  it('emits canvas-2d-init when canvas.getContext("2d") is called', async () => {
    const events: RecordingEvent[] = [];
    const dispatcher = { active: true, record: (e: RecordingEvent) => events.push(e) };
    const getNodeId = vi.fn().mockReturnValue(99);
    const blobWorker = makeBlobWorker();

    installCanvas2D(makeConfig(), dispatcher, getNodeId, blobWorker);

    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;

    // First call installs the per-canvas interceptor
    canvas.getContext('2d');
    // Second call goes through the interceptor and emits canvas-2d-init
    canvas.getContext('2d');

    const init = events.find(e => e.type === 'canvas-2d-init');
    expect(init).toBeDefined();
    expect((init as any).nodeId).toBe(99);
    expect((init as any).width).toBe(64);
    expect((init as any).height).toBe(64);
  });

  it('does not emit canvas-2d-init when dispatcher is inactive', async () => {
    const events: RecordingEvent[] = [];
    const dispatcher = { active: false, record: (e: RecordingEvent) => events.push(e) };
    const getNodeId = vi.fn().mockReturnValue(1);
    const blobWorker = makeBlobWorker();

    installCanvas2D(makeConfig(), dispatcher, getNodeId, blobWorker);

    const canvas = document.createElement('canvas');
    canvas.getContext('2d');
    canvas.getContext('2d');

    expect(events.filter(e => e.type === 'canvas-2d-init')).toHaveLength(0);
  });
});
