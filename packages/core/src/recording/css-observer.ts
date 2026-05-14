import { globalDispatchers } from '../dispatcher.js';
import type { RecordingEvent } from './events.js';

function emit(event: RecordingEvent): void {
  for (const d of globalDispatchers) {
    if (d.active) d.record(event);
  }
}

class SheetRegistry {
  private map = new WeakMap<CSSStyleSheet, number>();
  private counter = 0;
  register(sheet: CSSStyleSheet): number {
    if (!this.map.has(sheet)) this.map.set(sheet, ++this.counter);
    return this.map.get(sheet)!;
  }
}

// Module-level — persists across recorder sessions to prevent double-wrapping
const wrappedSheets = new WeakSet<CSSStyleSheet>();
const sheetRegistry = new SheetRegistry();

function wrapCSSStyleSheet(sheet: CSSStyleSheet): void {
  if (wrappedSheets.has(sheet)) return;
  wrappedSheets.add(sheet);
  const sheetId = sheetRegistry.register(sheet);

  const origInsert = sheet.insertRule.bind(sheet);
  sheet.insertRule = (rule: string, index = 0): number => {
    const actual = origInsert(rule, index);
    emit({ type: 'css-insert', sheetId, rule, index: actual, ts: performance.now() });
    return actual;
  };

  const origDelete = sheet.deleteRule.bind(sheet);
  sheet.deleteRule = (index: number): void => {
    origDelete(index);
    emit({ type: 'css-delete', sheetId, index, ts: performance.now() });
  };

  const origReplace = (sheet as unknown as { replaceSync(text: string): void }).replaceSync?.bind(sheet);
  if (origReplace) {
    (sheet as unknown as { replaceSync(text: string): void }).replaceSync = (text: string): void => {
      origReplace(text);
      emit({ type: 'css-replace', sheetId, text, ts: performance.now() });
    };
  }
}

export class CSSObserver {
  private prevDescriptor: PropertyDescriptor | null = null;

  install(): void {
    this.wrapExistingAdoptedSheets();
    this.installAdoptedProxy();
    this.wrapDocumentStyleSheets();
  }

  restore(): void {
    if (!this.prevDescriptor) return;
    const desc = this.prevDescriptor;
    this.prevDescriptor = null;
    // If we installed a synthetic accessor (value === undefined, no get/set), remove it entirely
    if ('value' in desc && desc.value === undefined && !desc.get && !desc.set) {
      try { delete (Document.prototype as unknown as Record<string, unknown>).adoptedStyleSheets; } catch { /* ignore */ }
    } else {
      Object.defineProperty(Document.prototype, 'adoptedStyleSheets', desc);
    }
  }

  handleSheetAdded(node: HTMLStyleElement | HTMLLinkElement): void {
    if (node.sheet) {
      wrapCSSStyleSheet(node.sheet);
      return;
    }
    if (node instanceof HTMLLinkElement) {
      node.addEventListener('load', () => {
        if (node.sheet) wrapCSSStyleSheet(node.sheet);
      }, { once: true });
    }
  }

  private wrapExistingAdoptedSheets(): void {
    try {
      for (const sheet of document.adoptedStyleSheets) wrapCSSStyleSheet(sheet);
    } catch { /* not supported */ }
  }

  private installAdoptedProxy(): void {
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets');
    if (desc) {
      // Real browser: wrap the native accessor
      this.prevDescriptor = desc;
      Object.defineProperty(Document.prototype, 'adoptedStyleSheets', {
        get: desc.get,
        set(newSheets: CSSStyleSheet[]) {
          for (const sheet of newSheets) wrapCSSStyleSheet(sheet);
          desc.set!.call(this, newSheets);
        },
        configurable: true,
      });
    } else {
      // jsdom / environments where adoptedStyleSheets is not a native accessor:
      // install a synthetic accessor on Document.prototype backed by an own property.
      const BACKING = '__reel_adoptedStyleSheets__';
      this.prevDescriptor = { value: undefined, writable: true, enumerable: true, configurable: true };
      Object.defineProperty(Document.prototype, 'adoptedStyleSheets', {
        get(this: Document & Record<string, unknown>) {
          return (this[BACKING] as CSSStyleSheet[]) ?? [];
        },
        set(this: Document & Record<string, unknown>, newSheets: CSSStyleSheet[]) {
          for (const sheet of newSheets) wrapCSSStyleSheet(sheet);
          this[BACKING] = newSheets;
        },
        configurable: true,
        enumerable: true,
      });
    }
  }

  private wrapDocumentStyleSheets(): void {
    try {
      for (const sheet of Array.from(document.styleSheets)) {
        try { wrapCSSStyleSheet(sheet); } catch { /* cross-origin — skip */ }
      }
    } catch { /* not supported */ }
  }
}
