import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DomReplayer } from '../../src/dom-replayer.js';
import { initDoc } from '../../src/iframe.js';
import type { RecordingEvent, FullSnapshotEvent, SerializedNode } from '@reel/core';
import type { NetworkRequestEvent, ConsoleEvent, ErrorEvent_, CustomEvent_ } from '@reel/core';

function makeContainer() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

function makeIframe(container: HTMLElement): HTMLIFrameElement {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-same-origin');
  container.appendChild(iframe);
  initDoc(iframe);
  return iframe;
}

function makeReplayer(iframe: HTMLIFrameElement, container: HTMLElement) {
  const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
  return new DomReplayer({ iframe, container, ResizeObserverCtor: NoopRO as unknown as typeof ResizeObserver });
}

const minSnapshot = (): FullSnapshotEvent => ({
  type: 'full-snapshot',
  node: {
    nodeType: 1, nodeId: 1, tagName: 'html',
    childNodes: [
      { nodeType: 1, nodeId: 2, tagName: 'head', childNodes: [] },
      { nodeType: 1, nodeId: 3, tagName: 'body', childNodes: [] },
    ],
  },
  adoptedSheets: [],
  scrollX: 0, scrollY: 0,
  viewportWidth: 800, viewportHeight: 600,
});

describe('DomReplayer — full-snapshot', () => {
  let replayer: DomReplayer;
  let iframe: HTMLIFrameElement;

  beforeEach(() => {
    const container = makeContainer();
    iframe = makeIframe(container);
    replayer = makeReplayer(iframe, container);
  });

  it('reconstructs DOM structure from snapshot', () => {
    replayer.apply(minSnapshot());
    const doc = iframe.contentDocument!;
    expect(doc.documentElement.tagName.toLowerCase()).toBe('html');
    expect(doc.head.tagName.toLowerCase()).toBe('head');
    expect(doc.body.tagName.toLowerCase()).toBe('body');
  });

  it('populates nodeMap for all serialized nodes', () => {
    replayer.apply(minSnapshot());
    // nodeMap is internal; verify via subsequent mutations
    const ev: RecordingEvent = { type: 'attr-change', nodeId: 3, name: 'class', value: 'test', ts: 100 };
    replayer.apply(ev);
    expect(iframe.contentDocument!.body.getAttribute('class')).toBe('test');
  });

  it('applies adoptedStyleSheets using 1-based sheetIds', () => {
    const ev: FullSnapshotEvent = {
      ...minSnapshot(),
      adoptedSheets: ['body { color: red; }'],
    };
    replayer.apply(ev);
    const doc = iframe.contentDocument!;
    expect(doc.adoptedStyleSheets).toHaveLength(1);
  });

  it('injects <base href> from url into <head>', () => {
    replayer.apply(minSnapshot(), 'https://example.com/page');
    const base = iframe.contentDocument!.head.querySelector('base');
    expect(base?.getAttribute('href')).toContain('example.com');
  });

  it('applies scroll from snapshot', () => {
    const ev: FullSnapshotEvent = { ...minSnapshot(), scrollX: 10, scrollY: 20 };
    // jsdom does not throw on scrollTo — just verify no errors
    expect(() => replayer.apply(ev)).not.toThrow();
  });
});

describe('DomReplayer — mutations', () => {
  let replayer: DomReplayer;
  let iframe: HTMLIFrameElement;

  beforeEach(() => {
    const container = makeContainer();
    iframe = makeIframe(container);
    replayer = makeReplayer(iframe, container);
    replayer.apply(minSnapshot());
  });

  it('node-added inserts node at correct sibling position', () => {
    const childNode: SerializedNode = { nodeType: 1, nodeId: 10, tagName: 'div' };
    replayer.apply({ type: 'node-added', nodeId: 10, parentId: 3, nextSiblingId: null, serialized: childNode });
    expect(iframe.contentDocument!.body.querySelector('div')).toBeTruthy();
  });

  it('node-removed removes node and deregisters from nodeMap', () => {
    const child: SerializedNode = { nodeType: 1, nodeId: 20, tagName: 'span' };
    replayer.apply({ type: 'node-added', nodeId: 20, parentId: 3, nextSiblingId: null, serialized: child });
    replayer.apply({ type: 'node-removed', nodeId: 20 });
    expect(iframe.contentDocument!.body.querySelector('span')).toBeNull();
    // Warn on second remove (node gone from map)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    replayer.apply({ type: 'node-removed', nodeId: 20 });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('attr-change sets/removes attribute', () => {
    replayer.apply({ type: 'attr-change', nodeId: 3, name: 'id', value: 'main', ts: 100 });
    expect(iframe.contentDocument!.body.id).toBe('main');
    replayer.apply({ type: 'attr-change', nodeId: 3, name: 'id', value: null, ts: 200 });
    expect(iframe.contentDocument!.body.hasAttribute('id')).toBe(false);
  });

  it('char-data updates text node .data', () => {
    const text: SerializedNode = { nodeType: 3, nodeId: 30, textContent: 'hello' };
    replayer.apply({ type: 'node-added', nodeId: 30, parentId: 3, nextSiblingId: null, serialized: text });
    replayer.apply({ type: 'char-data', nodeId: 30, text: 'world', ts: 100 });
    expect(iframe.contentDocument!.body.firstChild?.textContent).toBe('world');
  });

  it('css-inline: warns on unknown href', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    replayer.apply({ type: 'css-inline', sheets: [{ href: 'https://nope.com/a.css', cssText: 'a {}' }], ts: 100 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no sheetId'), 'https://nope.com/a.css');
    warn.mockRestore();
  });

  it('navigation updates <base href> and fires callback', () => {
    const onNav = vi.fn();
    const container = makeContainer();
    const iframe2 = makeIframe(container);
    const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
    const r = new DomReplayer({ iframe: iframe2, container, onNavigation: onNav, ResizeObserverCtor: NoopRO as unknown as typeof ResizeObserver });
    r.apply(minSnapshot(), 'https://a.com');
    r.apply({ type: 'navigation', url: 'https://b.com', method: 'push', ts: 100 });
    expect(onNav).toHaveBeenCalledWith('https://b.com', 'push', 100);
  });

  it('blocked node: has data-reel-blocked attr, registered in nodeMap', () => {
    const blocked: SerializedNode = { nodeType: 1, nodeId: 40, tagName: 'div', blocked: true };
    replayer.apply({ type: 'node-added', nodeId: 40, parentId: 3, nextSiblingId: null, serialized: blocked });
    const el = iframe.contentDocument!.body.querySelector('[data-reel-blocked]');
    expect(el).toBeTruthy();
  });

  it('missing nodeId: skip and warn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    replayer.apply({ type: 'attr-change', nodeId: 9999, name: 'x', value: 'y', ts: 100 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown nodeId'), 9999);
    warn.mockRestore();
  });

  it('resize: does not throw', () => {
    expect(() => replayer.apply({ type: 'resize', width: 1280, height: 720, ts: 100 })).not.toThrow();
  });

  it('scroll: sets scrollLeft/scrollTop on a non-root element', () => {
    const div: SerializedNode = { nodeType: 1, nodeId: 50, tagName: 'div' };
    replayer.apply({ type: 'node-added', nodeId: 50, parentId: 3, nextSiblingId: null, serialized: div });
    replayer.apply({ type: 'scroll', targetNodeId: 50, x: 10, y: 20, ts: 100 });
    const el = iframe.contentDocument!.body.querySelector('div') as HTMLElement;
    expect(el.scrollLeft).toBe(10);
    expect(el.scrollTop).toBe(20);
  });

  it('scroll: does not throw for root element (jsdom scrollTo is a no-op)', () => {
    // nodeId 1 = html root, which routes through doc.defaultView?.scrollTo()
    expect(() => replayer.apply({ type: 'scroll', targetNodeId: 1, x: 0, y: 100, ts: 100 })).not.toThrow();
  });

  it('input: sets value on a text input', () => {
    const input: SerializedNode = { nodeType: 1, nodeId: 60, tagName: 'input' };
    replayer.apply({ type: 'node-added', nodeId: 60, parentId: 3, nextSiblingId: null, serialized: input });
    replayer.apply({ type: 'input', targetNodeId: 60, value: 'hello', ts: 100 });
    const el = iframe.contentDocument!.body.querySelector('input') as HTMLInputElement;
    expect(el.value).toBe('hello');
  });

  it('input: sets checked on a checkbox', () => {
    const cb: SerializedNode = { nodeType: 1, nodeId: 61, tagName: 'input', attributes: { type: 'checkbox' } };
    replayer.apply({ type: 'node-added', nodeId: 61, parentId: 3, nextSiblingId: null, serialized: cb });
    replayer.apply({ type: 'input', targetNodeId: 61, value: 'true', ts: 100 });
    const el = iframe.contentDocument!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(el.checked).toBe(true);
    replayer.apply({ type: 'input', targetNodeId: 61, value: 'false', ts: 200 });
    expect(el.checked).toBe(false);
  });

  it('input: sets checked on a radio input', () => {
    const radio: SerializedNode = { nodeType: 1, nodeId: 67, tagName: 'input', attributes: { type: 'radio', name: 'plan' } };
    replayer.apply({ type: 'node-added', nodeId: 67, parentId: 3, nextSiblingId: null, serialized: radio });
    replayer.apply({ type: 'input', targetNodeId: 67, value: 'true', ts: 100 });
    const el = iframe.contentDocument!.querySelector('input[type="radio"]') as HTMLInputElement;
    expect(el.checked).toBe(true);
  });

  it('input: sets value on a select element (value-string contract)', () => {
    const select: SerializedNode = {
      nodeType: 1, nodeId: 62, tagName: 'select',
      childNodes: [
        { nodeType: 1, nodeId: 63, tagName: 'option', attributes: { value: 'opt-a' }, childNodes: [{ nodeType: 3, nodeId: 64, textContent: 'A' }] },
        { nodeType: 1, nodeId: 65, tagName: 'option', attributes: { value: 'opt-b' }, childNodes: [{ nodeType: 3, nodeId: 66, textContent: 'B' }] },
      ],
    };
    replayer.apply({ type: 'node-added', nodeId: 62, parentId: 3, nextSiblingId: null, serialized: select });
    replayer.apply({ type: 'input', targetNodeId: 62, value: 'opt-b', ts: 100 });
    const el = iframe.contentDocument!.querySelector('select') as HTMLSelectElement;
    expect(el.value).toBe('opt-b');
    expect(el.selectedIndex).toBe(1);
  });

  // css-insert/delete/replace: jsdom 24 does not support CSSStyleSheet.replaceSync(),
  // so cssRules assertions are not feasible; .not.toThrow() + adoptedStyleSheets guard is the limit.
  it('css-insert: inserts a rule into an adopted sheet (sheetId 1)', () => {
    const snap = { ...minSnapshot(), adoptedSheets: ['body { color: red; }'] };
    replayer.apply(snap);
    expect(iframe.contentDocument!.adoptedStyleSheets).toHaveLength(1);
    expect(() => replayer.apply({ type: 'css-insert', sheetId: 1, rule: 'p { margin: 0; }', index: 0, ts: 100 })).not.toThrow();
  });

  it('css-delete: deletes a rule from an adopted sheet (sheetId 1)', () => {
    const snap = { ...minSnapshot(), adoptedSheets: ['body { color: red; }'] };
    replayer.apply(snap);
    expect(iframe.contentDocument!.adoptedStyleSheets).toHaveLength(1);
    replayer.apply({ type: 'css-insert', sheetId: 1, rule: 'p { margin: 0; }', index: 0, ts: 100 });
    expect(() => replayer.apply({ type: 'css-delete', sheetId: 1, index: 0, ts: 200 })).not.toThrow();
  });

  it('css-replace: replaces sheet contents (sheetId 1)', () => {
    const snap = { ...minSnapshot(), adoptedSheets: ['body { color: red; }'] };
    replayer.apply(snap);
    expect(iframe.contentDocument!.adoptedStyleSheets).toHaveLength(1);
    expect(() => replayer.apply({ type: 'css-replace', sheetId: 1, text: 'body { color: blue; }', ts: 100 })).not.toThrow();
  });
});

describe('DomReplayer — shadow-root in snapshot (#buildNode)', () => {
  let replayer: DomReplayer;
  let iframe: HTMLIFrameElement;

  beforeEach(() => {
    const container = makeContainer();
    iframe = makeIframe(container);
    replayer = makeReplayer(iframe, container);
  });

  it('attaches open shadow root and populates nodeMap for shadow container nodeId', () => {
    const snap = minSnapshot();
    // Add a shadow host to body with a shadow root
    snap.node.childNodes![1]!.childNodes = [{
      nodeType: 1, nodeId: 10, tagName: 'div',
      shadowRoot: {
        nodeType: 11, nodeId: 20, tagName: '',
        childNodes: [{ nodeType: 1, nodeId: 21, tagName: 'span', childNodes: [] }],
      },
    }];

    replayer.apply(snap);

    const doc = iframe.contentDocument!;
    const host = doc.querySelector('div');
    expect(host?.shadowRoot).not.toBeNull();
    expect(host?.shadowRoot?.querySelector('span')).not.toBeNull();
  });
});

describe('DomReplayer — shadow-root event (apply)', () => {
  let replayer: DomReplayer;
  let iframe: HTMLIFrameElement;

  beforeEach(() => {
    const container = makeContainer();
    iframe = makeIframe(container);
    replayer = makeReplayer(iframe, container);
    replayer.apply(minSnapshot());
  });

  it('attaches shadow root on known host from shadow-root event', () => {
    // Add a host element to body via node-added first
    const addHost: RecordingEvent = {
      type: 'node-added',
      nodeId: 50, parentId: 3, nextSiblingId: null,
      serialized: { nodeType: 1, nodeId: 50, tagName: 'div', childNodes: [] },
    };
    replayer.apply(addHost);

    const srEvent: RecordingEvent = {
      type: 'shadow-root',
      hostId: 50,
      shadowRoot: {
        nodeType: 11, nodeId: 60, tagName: '',
        childNodes: [{ nodeType: 1, nodeId: 61, tagName: 'span', childNodes: [] }],
      },
      ts: 100,
    };
    replayer.apply(srEvent);

    const doc = iframe.contentDocument!;
    const host = doc.querySelector('div');
    expect(host?.shadowRoot).not.toBeNull();
    expect(host?.shadowRoot?.querySelector('span')).not.toBeNull();
  });

  it('applies adoptedSheets from shadow-root event', () => {
    // Add a host element to body first so it exists in nodeMap.
    const addHost: RecordingEvent = {
      type: 'node-added',
      nodeId: 70, parentId: 3, nextSiblingId: null,
      serialized: { nodeType: 1, nodeId: 70, tagName: 'div', childNodes: [] },
    };
    replayer.apply(addHost);

    // Apply a shadow-root event that carries adoptedSheets.
    const srEvent: RecordingEvent = {
      type: 'shadow-root',
      hostId: 70,
      shadowRoot: {
        nodeType: 11, nodeId: 80, tagName: '',
        childNodes: [],
        adoptedSheets: ['body { color: red; }'],
      },
      ts: 100,
    };

    // jsdom may silently ignore adoptedStyleSheets assignment on ShadowRoot —
    // the important assertions are: no throw, and the shadow root was created.
    expect(() => replayer.apply(srEvent)).not.toThrow();

    const doc = iframe.contentDocument!;
    const host = doc.querySelector('div');
    expect(host?.shadowRoot).not.toBeNull();
  });

  it('warns and does not throw for unknown hostId in shadow-root event', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const srEvent: RecordingEvent = {
      type: 'shadow-root',
      hostId: 9999,
      shadowRoot: { nodeType: 11, nodeId: 100, tagName: '', childNodes: [] },
      ts: 100,
    };
    expect(() => replayer.apply(srEvent)).not.toThrow();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe('DomReplayer — observability event callbacks', () => {
  it('calls onNetworkRequest when network-request event is applied', () => {
    const onNetworkRequest = vi.fn();
    const container = makeContainer();
    const iframeLocal = makeIframe(container);
    const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
    const r = new DomReplayer({ iframe: iframeLocal, container, onNetworkRequest, ResizeObserverCtor: NoopRO as unknown as typeof ResizeObserver });
    r.apply(minSnapshot());
    const ev: NetworkRequestEvent = { type: 'network-request', method: 'GET', url: 'https://api.example.com', status: 200, ts: 100, durationMs: 42 };
    r.apply(ev);
    expect(onNetworkRequest).toHaveBeenCalledWith(ev);
  });

  it('calls onConsole when console event is applied', () => {
    const onConsole = vi.fn();
    const container = makeContainer();
    const iframeLocal = makeIframe(container);
    const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
    const r = new DomReplayer({ iframe: iframeLocal, container, onConsole, ResizeObserverCtor: NoopRO as unknown as typeof ResizeObserver });
    r.apply(minSnapshot());
    const ev: ConsoleEvent = { type: 'console', level: 'log', args: ['hello'], ts: 200 };
    r.apply(ev);
    expect(onConsole).toHaveBeenCalledWith(ev);
  });

  it('calls onAppError when error event is applied', () => {
    const onAppError = vi.fn();
    const container = makeContainer();
    const iframeLocal = makeIframe(container);
    const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
    const r = new DomReplayer({ iframe: iframeLocal, container, onAppError, ResizeObserverCtor: NoopRO as unknown as typeof ResizeObserver });
    r.apply(minSnapshot());
    const ev: ErrorEvent_ = { type: 'error', kind: 'onerror', message: 'boom', ts: 300 };
    r.apply(ev);
    expect(onAppError).toHaveBeenCalledWith(ev);
  });

  it('calls onCustom when custom event is applied', () => {
    const onCustom = vi.fn();
    const container = makeContainer();
    const iframeLocal = makeIframe(container);
    const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
    const r = new DomReplayer({ iframe: iframeLocal, container, onCustom, ResizeObserverCtor: NoopRO as unknown as typeof ResizeObserver });
    r.apply(minSnapshot());
    const ev: CustomEvent_ = { type: 'custom', name: 'purchase', data: { items: 2 }, ts: 400 };
    r.apply(ev);
    expect(onCustom).toHaveBeenCalledWith(ev);
  });

  it('does not crash when no callbacks are provided', () => {
    const container = makeContainer();
    const iframeLocal = makeIframe(container);
    const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
    const r = new DomReplayer({ iframe: iframeLocal, container, ResizeObserverCtor: NoopRO as unknown as typeof ResizeObserver });
    r.apply(minSnapshot());
    const ev: NetworkRequestEvent = { type: 'network-request', method: 'GET', url: 'https://x.com', status: 200, ts: 500, durationMs: 10 };
    expect(() => r.apply(ev)).not.toThrow();
  });
});

// ── onInteraction + onNavigation ts ───────────────────────────────────────────

function makeReplayerWithCallbacks(iframe: HTMLIFrameElement, container: HTMLElement) {
  const onInteraction = vi.fn();
  const onNavigation = vi.fn();
  const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
  const replayer = new DomReplayer({
    iframe, container, onInteraction, onNavigation,
    ResizeObserverCtor: NoopRO as unknown as typeof ResizeObserver,
  });
  return { replayer, onInteraction, onNavigation };
}

describe('DomReplayer — onInteraction + onNavigation ts', () => {
  let iframe: HTMLIFrameElement;
  let container: HTMLElement;

  beforeEach(() => {
    container = makeContainer();
    iframe = makeIframe(container);
  });

  it('onNavigation is called with (url, method, ts)', () => {
    const { replayer, onNavigation } = makeReplayerWithCallbacks(iframe, container);
    replayer.apply(minSnapshot(), 'https://start.com');
    replayer.apply({ type: 'navigation', url: 'https://next.com', method: 'push', ts: 1234 });
    expect(onNavigation).toHaveBeenCalledWith('https://next.com', 'push', 1234);
  });

  it('onInteraction("click") fires for pointerup but NOT pointerdown or pointermove', () => {
    const { replayer, onInteraction } = makeReplayerWithCallbacks(iframe, container);
    replayer.apply(minSnapshot());

    // Add a target node
    replayer.apply({
      type: 'node-added', nodeId: 100, parentId: 3, nextSiblingId: null,
      serialized: { nodeType: 1, nodeId: 100, tagName: 'button', childNodes: [] },
    });

    replayer.apply({ type: 'pointer', kind: 'pointerdown', targetNodeId: 100, x: 10, y: 10, retargeted: false, ts: 100 });
    expect(onInteraction).not.toHaveBeenCalled();

    replayer.apply({ type: 'pointer', kind: 'pointermove', targetNodeId: 100, x: 12, y: 12, retargeted: false, ts: 110 });
    expect(onInteraction).not.toHaveBeenCalled();

    replayer.apply({ type: 'pointer', kind: 'pointerup', targetNodeId: 100, x: 10, y: 10, retargeted: false, ts: 120 });
    expect(onInteraction).toHaveBeenCalledTimes(1);
    expect(onInteraction).toHaveBeenCalledWith('click', expect.any(String), 120);
  });

  it('onInteraction("scroll") fires for scroll events', () => {
    const { replayer, onInteraction } = makeReplayerWithCallbacks(iframe, container);
    replayer.apply(minSnapshot());

    replayer.apply({
      type: 'node-added', nodeId: 101, parentId: 3, nextSiblingId: null,
      serialized: { nodeType: 1, nodeId: 101, tagName: 'div', childNodes: [] },
    });

    replayer.apply({ type: 'scroll', targetNodeId: 101, x: 0, y: 50, ts: 200 });
    expect(onInteraction).toHaveBeenCalledTimes(1);
    expect(onInteraction).toHaveBeenCalledWith('scroll', expect.any(String), 200);
  });

  it('onInteraction("input") fires for input events', () => {
    const { replayer, onInteraction } = makeReplayerWithCallbacks(iframe, container);
    replayer.apply(minSnapshot());

    replayer.apply({
      type: 'node-added', nodeId: 102, parentId: 3, nextSiblingId: null,
      serialized: { nodeType: 1, nodeId: 102, tagName: 'input', childNodes: [] },
    });

    replayer.apply({ type: 'input', targetNodeId: 102, value: 'hello', ts: 300 });
    expect(onInteraction).toHaveBeenCalledTimes(1);
    expect(onInteraction).toHaveBeenCalledWith('input', expect.any(String), 300);
  });
});

describe('DomReplayer — canvas event routing', () => {
  let replayer: DomReplayer;
  let iframe: HTMLIFrameElement;

  beforeEach(() => {
    const container = makeContainer();
    iframe = makeIframe(container);
    replayer = makeReplayer(iframe, container);
  });

  it('routes canvas-2d-init, canvas-2d-prop, and canvas-2d-call through apply() without throwing', () => {
    // Apply a full-snapshot that includes a canvas element (nodeId=1, canvasId=1)
    const snap: FullSnapshotEvent = {
      ...minSnapshot(),
      node: {
        nodeType: 1, nodeId: 1, tagName: 'html',
        childNodes: [
          { nodeType: 1, nodeId: 2, tagName: 'head', childNodes: [] },
          {
            nodeType: 1, nodeId: 3, tagName: 'body',
            childNodes: [
              { nodeType: 1, nodeId: 4, tagName: 'canvas', attributes: { width: '100', height: '100' }, childNodes: [] },
            ],
          },
        ],
      },
    };
    replayer.apply(snap);

    // canvas-2d-init: register canvasId=1 mapped to nodeId=4
    expect(() => replayer.apply({
      type: 'canvas-2d-init', canvasId: 1, nodeId: 4, width: 100, height: 100, ts: 100,
    })).not.toThrow();

    // canvas-2d-prop: set fillStyle
    expect(() => replayer.apply({
      type: 'canvas-2d-prop', canvasId: 1, epoch: 0, prop: 'fillStyle', value: { k: 's', v: 'red' }, ts: 110,
    })).not.toThrow();

    // canvas-2d-call: fillRect
    expect(() => replayer.apply({
      type: 'canvas-2d-call', canvasId: 1, epoch: 0, method: 'fillRect',
      args: [{ k: 'n', v: 0 }, { k: 'n', v: 0 }, { k: 'n', v: 100 }, { k: 'n', v: 100 }],
      ts: 120,
    })).not.toThrow();
  });
});
