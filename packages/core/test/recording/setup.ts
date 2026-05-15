import 'fake-indexeddb/auto';

// JSDOM does not implement PointerEvent — polyfill it so event-capturer tests work.
if (typeof globalThis.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    pointerId: number;
    pointerType: string;
    isPrimary: boolean;
    pressure: number;
    tiltX: number;
    tiltY: number;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? 'mouse';
      this.isPrimary = init.isPrimary ?? false;
      this.pressure = init.pressure ?? 0;
      this.tiltX = init.tiltX ?? 0;
      this.tiltY = init.tiltY ?? 0;
    }
  }
  (globalThis as unknown as Record<string, unknown>).PointerEvent = PointerEventPolyfill;
}

// JSDOM does not implement ClipboardEvent — polyfill it for clipboard tests.
if (typeof globalThis.ClipboardEvent === 'undefined') {
  class ClipboardEventPolyfill extends Event {
    clipboardData: DataTransfer | null;

    constructor(type: string, init: ClipboardEventInit = {}) {
      super(type, init);
      this.clipboardData = init.clipboardData ?? null;
    }
  }
  (globalThis as unknown as Record<string, unknown>).ClipboardEvent = ClipboardEventPolyfill;
}

// JSDOM does not implement DragEvent — polyfill it for drag tests.
if (typeof globalThis.DragEvent === 'undefined') {
  class DragEventPolyfill extends MouseEvent {
    dataTransfer: DataTransfer | null;

    constructor(type: string, init: DragEventInit = {}) {
      super(type, init);
      this.dataTransfer = init.dataTransfer ?? null;
    }
  }
  (globalThis as unknown as Record<string, unknown>).DragEvent = DragEventPolyfill;
}

// JSDOM does not implement DataTransfer — polyfill it for clipboard/drag tests.
if (typeof globalThis.DataTransfer === 'undefined') {
  class DataTransferPolyfill {
    private _data: Record<string, string> = {};

    setData(format: string, value: string): void {
      this._data[format] = value;
    }

    getData(format: string): string {
      return this._data[format] ?? '';
    }

    clearData(format?: string): void {
      if (format) {
        delete this._data[format];
      } else {
        this._data = {};
      }
    }

    get types(): string[] {
      return Object.keys(this._data);
    }
  }
  (globalThis as unknown as Record<string, unknown>).DataTransfer = DataTransferPolyfill;
}
