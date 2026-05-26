import type { SessionRecorderConfig } from '../config/types.js';
import type { ShadowBuffer } from './shadow-buffer.js';

export class UnloadHandler {
  private listeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];
  private worker: Worker | null = null;

  install(
    sessionId: string,
    startedAt: number,
    url: string,
    config: SessionRecorderConfig,
    shadowBuffer: ShadowBuffer,
    worker: Worker | null,
    metadata: Record<string, unknown>, // passed by reference — pagehide reads live state
  ): void {
    this.worker = worker;

    this.on(document, 'visibilitychange', () => {
      if (!document.hidden) return;
      this.worker?.postMessage({ type: 'flush' });
      this.worker?.postMessage({ type: 'canvas-flush' });
    });

    this.on(window, 'pagehide', (e: Event) => {
      if ((e as PageTransitionEvent).persisted) return;

      const events = shadowBuffer.drain();
      if (events.length === 0) return;

      this.worker?.postMessage({ type: 'flush' });

      // Reel's own RecordingEvent objects are always JSON-serializable; the outer try can only
      // throw if metadata contains a non-serializable value (circular ref, BigInt, etc.).
      let json: string;
      try {
        json = JSON.stringify({
          sessionId, startedAt, url, interruptedAt: Date.now(), events,
          ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
        });
      } catch {
        // Serialization failed — retry without metadata
        json = JSON.stringify({ sessionId, startedAt, url, interruptedAt: Date.now(), events });
      }

      try {
        localStorage.setItem(`sr-recovery-${sessionId}`, json);
      } catch {
        // QuotaExceededError — retry without metadata
        try {
          const jsonNoMeta = JSON.stringify({ sessionId, startedAt, url, interruptedAt: Date.now(), events });
          localStorage.setItem(`sr-recovery-${sessionId}`, jsonNoMeta);
        } catch { /* give up — events lost */ }
      }

      if (config.storage.remote?.endpoint) {
        try {
          const sent = navigator.sendBeacon(
            config.storage.remote.endpoint,
            new Blob([json], { type: 'application/json' }),
          );
          if (!sent) console.warn('[reel] sendBeacon rejected payload (likely > 64 KB); localStorage is the primary recovery path');
        } catch { /* sendBeacon unsupported */ }
      }
    });
  }

  updateWorker(worker: Worker | null): void {
    this.worker = worker;
  }

  uninstall(): void {
    for (const { target, type, handler } of this.listeners) {
      target.removeEventListener(type, handler);
    }
    this.listeners = [];
  }

  private on(target: EventTarget, type: string, handler: (e: Event) => void): void {
    const h = handler as EventListener;
    target.addEventListener(type, h);
    this.listeners.push({ target, type, handler: h });
  }
}
