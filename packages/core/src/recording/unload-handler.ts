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
  ): void {
    this.worker = worker;

    this.on(document, 'visibilitychange', () => {
      if (!document.hidden) return;
      this.worker?.postMessage({ type: 'flush' });
    });

    this.on(window, 'pagehide', (e: Event) => {
      if ((e as PageTransitionEvent).persisted) return;

      const events = shadowBuffer.drain();
      if (events.length === 0) return;

      this.worker?.postMessage({ type: 'flush' });
      const json = JSON.stringify({ sessionId, startedAt, url, interruptedAt: Date.now(), events });
      try { localStorage.setItem(`sr-recovery-${sessionId}`, json); } catch { /* QuotaExceededError */ }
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
