import type { MCBuffer } from '../transport/mc.js';

export class MCLifecycleHandler {
  private listeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];

  install(buffer: MCBuffer): void {
    this.on(document, 'visibilitychange', () => {
      if (document.hidden) buffer.flushTick();
    });
    // Non-persisted pagehide (hard unload): flushTick() initiates a transfer to the worker
    // via MessageChannel, but the IDB write may not complete before the process exits.
    // This is best-effort — the SAB path uses a synchronous localStorage marker instead.
    this.on(window, 'pagehide', (e: Event) => {
      if (!(e as PageTransitionEvent).persisted) buffer.flushTick();
    });
    this.on(window, 'pageshow', (e: Event) => {
      if ((e as PageTransitionEvent).persisted) buffer.flushTick();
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
