import { nodeRegistry } from './node-registry.js';
import { emit } from './emit.js';
import { shouldMaskValue } from './privacy-utils.js';
import type { SessionRecorderConfig } from '../config/types.js';

function redactUrl(url: string, params: string[], pattern?: RegExp): string {
  try {
    const u = new URL(url, location.href);
    for (const p of params) {
      if (u.searchParams.has(p)) u.searchParams.set(p, '[REDACTED]');
    }
    if (pattern) {
      const p = new RegExp(pattern.source, pattern.flags); // clone to avoid mutating caller's object
      for (const key of Array.from(u.searchParams.keys())) {
        p.lastIndex = 0; // reset per-iteration: g/y flags advance lastIndex after a match
        if (p.test(key)) u.searchParams.set(key, '[REDACTED]');
      }
    }
    return u.toString();
  } catch { return url; }
}

export class EventCapturer {
  private listeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];
  private prevPushState: typeof history.pushState | null = null;
  private prevReplaceState: typeof history.replaceState | null = null;
  private lastScrollTs = -Infinity; // -Infinity ensures first scroll always emits (∞ elapsed)

  constructor(private config: SessionRecorderConfig) {}

  install(): void {
    const { captureEventsAt } = this.config;
    // 'both' and 'window' both use window for propagating events; doc-only/win-only listeners handle the rest
    const prop: EventTarget = captureEventsAt === 'document' ? document : window;

    this.on(prop, 'pointerdown',  this.handlePointer);
    this.on(prop, 'pointermove',  this.handlePointer);
    this.on(prop, 'pointerup',    this.handlePointer);
    this.on(prop, 'keydown',      this.handleKeyboard);
    this.on(prop, 'keyup',        this.handleKeyboard);
    this.on(prop, 'input',        this.handleInput);
    this.on(prop, 'change',       this.handleInput);
    this.on(prop, 'focusin',      this.handleFocus);
    this.on(prop, 'focusout',     this.handleFocus);
    this.on(prop, 'scroll',       this.handleScroll);
    this.on(prop, 'paste',        this.handleClipboard);
    this.on(prop, 'copy',         this.handleClipboard);
    this.on(prop, 'cut',          this.handleClipboard);
    this.on(prop, 'dragstart',    this.handleDrag);
    this.on(prop, 'drop',         this.handleDrag);

    // doc-only: skip when 'window'
    if (captureEventsAt !== 'window') {
      this.on(document, 'visibilitychange', this.handleVisibility);
      this.on(document, 'selectionchange',  this.handleSelection);
    }

    // win-only: skip when 'document'
    if (captureEventsAt !== 'document') {
      this.on(window, 'resize',   this.handleResize);
      this.on(window, 'popstate', this.handlePopstate);
    }

    // SPA patches
    this.prevPushState = history.pushState;
    this.prevReplaceState = history.replaceState;
    const self = this;
    history.pushState = (...args: Parameters<typeof history.pushState>) => {
      self.prevPushState!.apply(history, args);
      const rawUrl = args[2];
      const url = typeof rawUrl === 'string'
        ? redactUrl(rawUrl, self.config.privacy.redactUrlParams, self.config.privacy.redactUrlParamsPattern)
        : location.href;
      emit({ type: 'navigation', url, method: 'push', ts: performance.now() });
    };
    history.replaceState = (...args: Parameters<typeof history.replaceState>) => {
      self.prevReplaceState!.apply(history, args);
      const rawUrl = args[2];
      const url = typeof rawUrl === 'string'
        ? redactUrl(rawUrl, self.config.privacy.redactUrlParams, self.config.privacy.redactUrlParamsPattern)
        : location.href;
      emit({ type: 'navigation', url, method: 'replace', ts: performance.now() });
    };
  }

  uninstall(): void {
    for (const { target, type, handler } of this.listeners) {
      target.removeEventListener(type, handler, { capture: true });
    }
    this.listeners = [];
    if (this.prevPushState !== null) { history.pushState = this.prevPushState; this.prevPushState = null; }
    if (this.prevReplaceState !== null) { history.replaceState = this.prevReplaceState; this.prevReplaceState = null; }
  }

  private on(target: EventTarget, type: string, handler: EventListener): void {
    target.addEventListener(type, handler, { capture: true });
    this.listeners.push({ target, type, handler });
  }

  private handlePointer = (e: Event): void => {
    const pe = e as PointerEvent;
    const path = pe.composedPath();
    const raw = path.length > 0 ? path[0] : pe.target;
    if (!(raw instanceof Element)) return;
    emit({ type: 'pointer', kind: pe.type as 'pointerdown' | 'pointermove' | 'pointerup',
           targetNodeId: nodeRegistry.getId(raw), retargeted: raw !== pe.target, ts: pe.timeStamp });
  };

  private handleKeyboard = (e: Event): void => {
    const ke = e as KeyboardEvent;
    emit({ type: 'keyboard', kind: ke.type as 'keydown' | 'keyup', key: ke.key, ts: ke.timeStamp });
  };

  private handleInput = (e: Event): void => {
    const target = e.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    if (!target) return;
    const value = shouldMaskValue(target, this.config.privacy.maskInputs, this.config.privacy.maskSelectors) ? '***' : (target.value ?? '');
    emit({ type: 'input', targetNodeId: nodeRegistry.getId(target), value, ts: (e as InputEvent).timeStamp });
  };

  private handleFocus = (e: Event): void => {
    const fe = e as FocusEvent;
    if (!(fe.target instanceof Element)) return;
    emit({ type: 'focus', kind: fe.type as 'focusin' | 'focusout',
           targetNodeId: nodeRegistry.getId(fe.target), ts: fe.timeStamp });
  };

  private handleScroll = (e: Event): void => {
    const now = performance.now();
    const elapsed = now - this.lastScrollTs;
    this.lastScrollTs = now;
    if (elapsed < 16) return;
    const isPage = e.target === document;
    const targetNode = isPage ? document.documentElement : (e.target as Element);
    const x = isPage ? window.scrollX : targetNode.scrollLeft;
    const y = isPage ? window.scrollY : targetNode.scrollTop;
    emit({ type: 'scroll', targetNodeId: nodeRegistry.getId(targetNode), x, y, ts: now });
  };

  private handleResize = (_e: Event): void => {
    emit({ type: 'resize', width: window.innerWidth, height: window.innerHeight, ts: performance.now() });
  };

  private handleVisibility = (_e: Event): void => {
    emit({ type: 'visibility', hidden: document.hidden, ts: performance.now() });
  };

  private handleSelection = (_e: Event): void => {
    const text = window.getSelection()?.toString() ?? '';
    emit({ type: 'selection', text, ts: performance.now() });
  };

  private handlePopstate = (e: Event): void => {
    emit({ type: 'navigation', url: location.href, method: 'pop', ts: (e as PopStateEvent).timeStamp });
  };

  private handleClipboard = (e: Event): void => {
    const ce = e as ClipboardEvent;
    if (!(ce.target instanceof Element)) return;
    const content = this.config.privacy.captureClipboardContent
      ? ce.clipboardData?.getData('text/plain') ?? ''
      : '<elided>';
    emit({ type: 'clipboard', kind: ce.type as 'paste' | 'copy' | 'cut',
           targetNodeId: nodeRegistry.getId(ce.target), content, ts: ce.timeStamp });
  };

  private handleDrag = (e: Event): void => {
    const de = e as DragEvent;
    if (!(de.target instanceof Element)) return;
    const content = this.config.privacy.captureDragContent
      ? de.dataTransfer?.getData('text/plain') ?? ''
      : '<elided>';
    emit({ type: 'drag', kind: de.type as 'dragstart' | 'drop',
           targetNodeId: nodeRegistry.getId(de.target), content, ts: de.timeStamp });
  };
}
