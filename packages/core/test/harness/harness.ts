import { createRecorder } from '../../src/index.js';
import type { SessionRecorderConfigInput, RecorderStats } from '../../src/index.js';

declare global {
  interface Window {
    __testHooks: {
      createAndStart(config?: SessionRecorderConfigInput): Promise<void>;
      stop(): Promise<void>;
      discard(): Promise<void>;
      writeTestEvent(eventType: number): boolean;
      getState(): string;
      getStats(): RecorderStats | { state: string; eventCount: number; eventCountByType: Record<string, number> };
      injectCrash(): void;
      trackEvent(name: string): void;
      getSessionId(): string | null;
      exportCurrentSession(): Promise<Uint8Array>;
    };
    __recorder: ReturnType<typeof createRecorder> | null;
    __currentWorker: Worker | null;
    __r1?: ReturnType<typeof createRecorder> | null;
  }
}

window.__recorder = null;
window.__currentWorker = null;

function buildRawFrame(eventTypeId: number, flags: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(8 + payload.byteLength);
  const view = new DataView(frame.buffer);
  view.setUint8(0, eventTypeId);
  view.setUint8(1, flags);
  view.setUint16(2, payload.byteLength, true);
  frame.set(payload, 8);
  return frame;
}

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
    const data = buildRawFrame(eventType, 0, new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    return window.__recorder.writeEvent(data);
  },

  getState(): string {
    return window.__recorder?.getState() ?? 'no-recorder';
  },

  getStats() {
    return window.__recorder?.getStats() ?? { state: 'no-recorder', eventCount: 0, eventCountByType: {} };
  },

  injectCrash(): void {
    window.__currentWorker?.terminate();
  },

  trackEvent(name: string): void {
    window.__recorder?.track(name);
  },

  getSessionId(): string | null {
    return window.__recorder?.getStats().sessionId ?? null;
  },

  async exportCurrentSession(): Promise<Uint8Array> {
    const sessionId = window.__recorder?.getStats().sessionId;
    if (!sessionId) throw new Error('no active session to export');
    return window.__recorder!.exportSession(sessionId);
  },
};

document.getElementById('status')!.textContent = 'ready';
