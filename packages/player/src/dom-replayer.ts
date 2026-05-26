import type { RecordingEvent, FullSnapshotEvent, SerializedNode, FormState, NetworkRequestEvent, ConsoleEvent, ErrorEvent_, CustomEvent_, CanvasRecordingEvent } from '@reel/core';
import { applyLetterbox, initDoc } from './iframe.js';
import { CanvasReplayer } from './canvas-replayer.js';
import type { BlobFetcher } from './canvas-replayer.js';

export interface DomReplayerOptions {
  iframe: HTMLIFrameElement;
  container: HTMLElement;
  onNavigation?: (url: string, method: 'push' | 'replace' | 'pop', ts: number) => void;
  onNetworkRequest?: (event: NetworkRequestEvent) => void;
  onConsole?: (event: ConsoleEvent) => void;
  onAppError?: (event: ErrorEvent_) => void;
  onCustom?: (event: CustomEvent_) => void;
  onInteraction?: (type: 'click' | 'scroll' | 'input', target: string, ts: number) => void;
  ResizeObserverCtor?: typeof ResizeObserver;
  blobFetcher?: BlobFetcher;
}

export class DomReplayer {
  readonly #iframe: HTMLIFrameElement;
  readonly #container: HTMLElement;
  readonly #onNavigation: (url: string, method: 'push' | 'replace' | 'pop', ts: number) => void;
  readonly #onNetworkRequest: ((event: NetworkRequestEvent) => void) | undefined;
  readonly #onConsole: ((event: ConsoleEvent) => void) | undefined;
  readonly #onAppError: ((event: ErrorEvent_) => void) | undefined;
  readonly #onCustom: ((event: CustomEvent_) => void) | undefined;
  readonly #onInteraction: ((type: 'click' | 'scroll' | 'input', target: string, ts: number) => void) | undefined;
  readonly #ResizeObserver: typeof ResizeObserver;
  readonly #canvasReplayer: CanvasReplayer;

  #nodeMap = new Map<number, Node>();
  #sheetMap = new Map<number, CSSStyleSheet>();
  #linkHrefToSheetId = new Map<string, number>();

  constructor(opts: DomReplayerOptions) {
    this.#iframe = opts.iframe;
    this.#container = opts.container;
    this.#onNavigation = opts.onNavigation ?? (() => {});
    this.#onNetworkRequest = opts.onNetworkRequest;
    this.#onConsole = opts.onConsole;
    this.#onAppError = opts.onAppError;
    this.#onCustom = opts.onCustom;
    this.#onInteraction = opts.onInteraction;
    this.#ResizeObserver = opts.ResizeObserverCtor ?? window.ResizeObserver;
    this.#canvasReplayer = new CanvasReplayer(
      (nodeId) => this.#nodeMap.get(nodeId),
      opts.blobFetcher,
    );
  }

  apply(event: RecordingEvent, url?: string): void {
    if (event.type === 'full-snapshot') { this.#applySnapshot(event, url ?? ''); return; }
    const doc = this.#iframe.contentDocument!;
    switch (event.type) {
      case 'node-added': {
        const parent = this.#nodeMap.get(event.parentId);
        if (!parent) { this.#warn(event.parentId); return; }
        const newNode = this.#buildNode(event.serialized, doc, []);
        const sibling = event.nextSiblingId !== null ? (this.#nodeMap.get(event.nextSiblingId) ?? null) : null;
        parent.insertBefore(newNode, sibling);
        break;
      }
      case 'node-removed': {
        const node = this.#nodeMap.get(event.nodeId);
        if (!node) { this.#warn(event.nodeId); return; }
        node.parentNode?.removeChild(node);
        this.#nodeMap.delete(event.nodeId);
        break;
      }
      case 'attr-change': {
        const el = this.#nodeMap.get(event.nodeId) as Element | undefined;
        if (!el) { this.#warn(event.nodeId); return; }
        if (event.value === null) el.removeAttribute(event.name);
        else el.setAttribute(event.name, event.value);
        break;
      }
      case 'char-data': {
        const node = this.#nodeMap.get(event.nodeId);
        if (!node) { this.#warn(event.nodeId); return; }
        (node as Text).data = event.text;
        break;
      }
      case 'css-inline': {
        for (const { href, cssText } of event.sheets) {
          const sheetId = this.#linkHrefToSheetId.get(href);
          if (sheetId === undefined) {
            console.warn('[reel] no sheetId', href);
            continue;
          }
          const sheet = this.#sheetMap.get(sheetId);
          if (!sheet) continue;
          try { sheet.replaceSync(cssText); } catch { /* jsdom may not support replaceSync */ }
        }
        break;
      }
      case 'css-insert': {
        try { this.#sheetMap.get(event.sheetId)?.insertRule(event.rule, event.index); } catch { /* ignore */ }
        break;
      }
      case 'css-delete': {
        try { this.#sheetMap.get(event.sheetId)?.deleteRule(event.index); } catch { /* ignore */ }
        break;
      }
      case 'css-replace': {
        try { this.#sheetMap.get(event.sheetId)?.replaceSync(event.text); } catch { /* ignore */ }
        break;
      }
      case 'resize': {
        applyLetterbox(this.#iframe, this.#container, event.width, event.height);
        break;
      }
      case 'scroll': {
        const node = this.#nodeMap.get(event.targetNodeId);
        if (!node) return;
        if (node === doc.documentElement || node === doc.body) {
          doc.defaultView?.scrollTo(event.x, event.y);
        } else {
          (node as Element).scrollLeft = event.x;
          (node as Element).scrollTop = event.y;
        }
        this.#onInteraction?.('scroll', describeNode(node), event.ts);
        break;
      }
      case 'input': {
        const el = this.#nodeMap.get(event.targetNodeId) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | undefined;
        if (!el) return;
        const tagName = (el as Element).tagName?.toLowerCase();
        const inputType = tagName === 'input' ? (el as HTMLInputElement).type?.toLowerCase() : '';
        const isCheckbox = inputType === 'checkbox';
        const isRadio = inputType === 'radio';
        const isSelect = tagName === 'select';

        if (isCheckbox || isRadio) {
          (el as HTMLInputElement).checked = event.value === 'true';
        } else if (isSelect) {
          (el as HTMLSelectElement).value = event.value;
        } else {
          (el as HTMLInputElement | HTMLTextAreaElement).value = event.value;
        }
        this.#onInteraction?.('input', describeNode(el as Node), event.ts);
        break;
      }
      case 'navigation': {
        const base = doc.head.querySelector('base');
        if (base) base.setAttribute('href', event.url);
        this.#onNavigation(event.url, event.method, event.ts);
        break;
      }
      case 'network-request': { this.#onNetworkRequest?.(event); break; }
      case 'console':         { this.#onConsole?.(event); break; }
      case 'error':           { this.#onAppError?.(event); break; }
      case 'custom':          { this.#onCustom?.(event); break; }
      case 'shadow-root': {
        const host = this.#nodeMap.get(event.hostId) as Element | undefined;
        if (!host) { this.#warn(event.hostId); return; }
        const sr = host.attachShadow({ mode: 'open' });
        this.#nodeMap.set(event.shadowRoot.nodeId, sr);
        for (const child of event.shadowRoot.childNodes ?? []) {
          sr.appendChild(this.#buildNode(child, doc, []));
        }
        if (event.shadowRoot.adoptedSheets?.length) {
          const sheets = event.shadowRoot.adoptedSheets.map(css => {
            const s = new CSSStyleSheet();
            try { s.replaceSync(css); } catch { /* jsdom */ }
            return s;
          });
          try { sr.adoptedStyleSheets = sheets; } catch { /* jsdom */ }
        }
        break;
      }
      case 'pointer': {
        if (event.kind !== 'pointerup') break;
        const target = this.#nodeMap.get(event.targetNodeId);
        if (!target) break;
        this.#onInteraction?.('click', describeNode(target), event.ts);
        break;
      }
      case 'canvas-2d-init':
      case 'canvas-epoch':
      case 'canvas-2d-call':
      case 'canvas-2d-prop':
      case 'canvas-path2d-init':
      case 'canvas-gradient-init':
      case 'canvas-gradient-stop':
      case 'canvas-pattern-init':
      case 'canvas-offscreen-init':
        this.#canvasReplayer.apply(event as CanvasRecordingEvent);
        break;
      // Not yet replayed: keyboard, focus, selection, clipboard, drag, visibility
      default: break;
    }
  }

  async preload(events: RecordingEvent[], sessionId: string): Promise<void> {
    await this.#canvasReplayer.preloadBlobs(events, sessionId);
  }

  cacheBlob(key: string, imageData: ImageData): void {
    this.#canvasReplayer.cacheBlob(key, imageData);
  }

  #applySnapshot(event: FullSnapshotEvent, url: string): void {
    this.#canvasReplayer.reset();
    const doc = this.#iframe.contentDocument!;
    this.#nodeMap.clear();
    this.#sheetMap.clear();
    this.#linkHrefToSheetId.clear();

    const formStateQueue: Array<{ el: Element; fs: FormState }> = [];
    const root = this.#buildNode(event.node, doc, formStateQueue);
    doc.documentElement.replaceWith(root);

    // Apply live form state after tree is fully built
    for (const { el, fs } of formStateQueue) {
      if (fs.liveValue !== undefined) (el as HTMLInputElement).value = fs.liveValue;
      if (fs.liveChecked !== undefined) (el as HTMLInputElement).checked = fs.liveChecked;
      if (fs.liveSelectedIndex !== undefined) (el as HTMLSelectElement).selectedIndex = fs.liveSelectedIndex;
    }

    // Adopted sheets — 1-based sheetIds
    const N = event.adoptedSheets.length;
    const adopted: CSSStyleSheet[] = [];
    for (let i = 0; i < event.adoptedSheets.length; i++) {
      const cssText = event.adoptedSheets[i]!;
      const sheet = new CSSStyleSheet();
      try { sheet.replaceSync(cssText); } catch { /* jsdom may not support replaceSync */ }
      this.#sheetMap.set(i + 1, sheet);
      adopted.push(sheet);
    }
    try { doc.adoptedStyleSheets = adopted; } catch { /* jsdom may not support adoptedStyleSheets assignment */ }

    // Non-adopted sheets: walk doc.styleSheets in DOM order (ids N+1..N+M)
    for (let j = 0; j < doc.styleSheets.length; j++) {
      const sheet = doc.styleSheets[j];
      if (sheet) this.#sheetMap.set(N + 1 + j, sheet);
    }
    for (let j = 0; j < doc.styleSheets.length; j++) {
      const owner = doc.styleSheets[j]?.ownerNode;
      if (owner instanceof HTMLLinkElement && owner.href) {
        this.#linkHrefToSheetId.set(owner.href, N + 1 + j);
      }
    }

    // Inject <base href> after replaceWith (old head was destroyed)
    if (url) {
      const base = doc.createElement('base');
      base.setAttribute('href', url);
      doc.head.insertBefore(base, doc.head.firstChild);
    }

    try { doc.defaultView?.scrollTo(event.scrollX, event.scrollY); } catch { /* jsdom may not support */ }
    applyLetterbox(this.#iframe, this.#container, event.viewportWidth, event.viewportHeight);
    this.#iframe.style.visibility = 'visible';
  }

  #buildNode(node: SerializedNode, doc: Document, formStateQueue: Array<{ el: Element; fs: FormState }>): Node {
    if (node.nodeType === 3) {
      const text = doc.createTextNode(node.textContent ?? '');
      this.#nodeMap.set(node.nodeId, text);
      return text;
    }
    const el = doc.createElement(node.tagName ?? 'div');
    this.#nodeMap.set(node.nodeId, el);
    if (node.blocked) { el.setAttribute('data-reel-blocked', ''); return el; }
    for (const [k, v] of Object.entries(node.attributes ?? {})) el.setAttribute(k, v);
    if (node.formState) formStateQueue.push({ el, fs: node.formState });
    for (const child of node.childNodes ?? []) el.appendChild(this.#buildNode(child, doc, formStateQueue));
    if (node.shadowRoot) {
      const sr = el.attachShadow({ mode: 'open' });
      this.#nodeMap.set(node.shadowRoot.nodeId, sr);
      for (const child of node.shadowRoot.childNodes ?? []) {
        sr.appendChild(this.#buildNode(child, doc, formStateQueue));
      }
      if (node.shadowRoot.adoptedSheets?.length) {
        const sheets = node.shadowRoot.adoptedSheets.map(css => {
          const s = new CSSStyleSheet();
          try { s.replaceSync(css); } catch { /* jsdom */ }
          return s;
        });
        try { sr.adoptedStyleSheets = sheets; } catch { /* jsdom */ }
      }
    }
    return el;
  }

  #warn(nodeId: number): void {
    console.warn('[reel] unknown nodeId:', nodeId);
  }
}

function describeNode(node: Node): string {
  if (node.nodeType !== 1) return node.nodeName.toLowerCase();
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : '';
  const cls = el.classList[0] ? `.${el.classList[0]}` : '';
  return `${tag}${id}${cls}`;
}
