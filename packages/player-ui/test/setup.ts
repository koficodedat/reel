import 'fake-indexeddb/auto';

// jsdom does not ship PointerEvent; add a minimal polyfill so pointer-based tests work.
if (typeof globalThis.PointerEvent === 'undefined') {
  class PointerEvent extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  }
  (globalThis as unknown as Record<string, unknown>).PointerEvent = PointerEvent;
}
