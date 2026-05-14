import { createRecorder } from '../../src/index.js';
import type { SessionRecorderConfigInput } from '../../src/index.js';
import { encodeEvent } from '../../src/worker/serializer.js';

declare global {
  interface Window {
    __testHooks: {
      createAndStart(config?: SessionRecorderConfigInput): Promise<void>;
      stop(): Promise<void>;
      discard(): Promise<void>;
      writeTestEvent(eventType: number): boolean;
      getState(): string;
      getStats(): { state: string; totalEvents: number };
      injectCrash(): void;
    };
    __recorder: ReturnType<typeof createRecorder> | null;
    __currentWorker: Worker | null;
  }
}

window.__recorder = null;
window.__currentWorker = null;

window.__testHooks = {
  async createAndStart(config: SessionRecorderConfigInput = {}) {
    window.__recorder = createRecorder(config);
    await window.__recorder.start();
  },

  async stop() {
    await window.__recorder?.stop();
  },

  async discard() {
    await window.__recorder?.discard();
  },

  writeTestEvent(eventType: number): boolean {
    if (!window.__recorder) return false;
    const data = encodeEvent(eventType, 0, new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    return window.__recorder.writeEvent(data);
  },

  getState(): string {
    return window.__recorder?.getState() ?? 'no-recorder';
  },

  getStats() {
    return window.__recorder?.getStats() ?? { state: 'no-recorder', totalEvents: 0 };
  },

  injectCrash(): void {
    window.__currentWorker?.terminate();
  },
};

document.getElementById('status')!.textContent = 'ready';
