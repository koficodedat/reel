import type { SessionRecorderConfig } from '../config/types.js';
import type { ShadowBuffer } from './shadow-buffer.js';

export class UnloadHandler {
  private listeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];

  install(
    sessionId: string,
    config: SessionRecorderConfig,
    shadowBuffer: ShadowBuffer,
    worker: Worker | null,
  ): void {
    this.on(document, 'visibilitychange', () => {
      if (!document.hidden) return;
      worker?.postMessage({ type: 'flush' });
    });

    this.on(window, 'pagehide', (e: Event) => {
      if ((e as PageTransitionEvent).persisted) return;

      worker?.postMessage({ type: 'flush' });
      const events = shadowBuffer.drain();
      if (events.length === 0) return;

      const json = JSON.stringify({ sessionId, interruptedAt: Date.now(), events });
      try { localStorage.setItem(`sr-recovery-${sessionId}`, json); } catch { /* QuotaExceededError */ }
      if (config.storage.remote?.endpoint) {
        try {
          navigator.sendBeacon(
            config.storage.remote.endpoint,
            new Blob([json], { type: 'application/json' }),
          );
        } catch { /* sendBeacon unsupported */ }
      }
    });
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
