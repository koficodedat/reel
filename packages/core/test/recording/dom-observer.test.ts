import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DOMObserver } from '../../src/recording/dom-observer.js';
import { globalDispatchers } from '../../src/dispatcher.js';
import type { Dispatcher } from '../../src/dispatcher.js';
import type { RecordingEvent } from '../../src/recording/events.js';

let observer: DOMObserver;
let dispatcher: Dispatcher;
let events: RecordingEvent[];
let onSheetAdded: ReturnType<typeof vi.fn>;

beforeEach(() => {
  events = [];
  dispatcher = { active: true, record: (e) => events.push(e) };
  globalDispatchers.add(dispatcher);
  onSheetAdded = vi.fn();
  observer = new DOMObserver(onSheetAdded, [], false, []);
  observer.install();
});

afterEach(() => {
  observer.disconnect();
  globalDispatchers.delete(dispatcher);
});

describe('DOMObserver — childList', () => {
  it('emits node-added when an element is appended', async () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();
    expect(events.some(e => e.type === 'node-added')).toBe(true);
    const ev = events.find(e => e.type === 'node-added')!;
    expect(ev.type).toBe('node-added');
  });

  it('emits node-removed for elements that had a prior ID', async () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();
    events.length = 0; // clear node-added
    document.body.removeChild(div);
    await Promise.resolve();
    expect(events.some(e => e.type === 'node-removed')).toBe(true);
  });

  it('does NOT emit node-removed for elements never seen by the registry', async () => {
    // element removed without ever being observed/added
    const div = document.createElement('div');
    // add it directly to JSDOM without triggering the observer first
    // by disconnecting, inserting, then reconnecting
    observer.disconnect();
    document.body.appendChild(div);
    observer.install();
    events.length = 0;
    document.body.removeChild(div);
    await Promise.resolve();
    expect(events.filter(e => e.type === 'node-removed')).toHaveLength(0);
  });
});

describe('DOMObserver — attributes', () => {
  it('emits attr-change for clean attribute mutations', async () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();
    events.length = 0;
    div.setAttribute('class', 'new-class');
    await Promise.resolve();
    const ev = events.find(e => e.type === 'attr-change');
    expect(ev).toBeDefined();
    if (ev?.type === 'attr-change') expect(ev.name).toBe('class');
  });

  it('emits attr-change with neutralized value and patches live DOM for javascript: href mutation', async () => {
    const a = document.createElement('a');
    a.setAttribute('href', '/safe');
    document.body.appendChild(a);
    await Promise.resolve();
    events.length = 0;
    a.setAttribute('href', 'javascript:void(0)');
    await Promise.resolve();
    const ev = events.find(e => e.type === 'attr-change');
    expect(ev).toBeDefined();
    if (ev?.type === 'attr-change') {
      expect(ev.name).toBe('href');
      expect(ev.value).toBe('#');
    }
    expect(a.getAttribute('href')).toBe('#'); // live DOM must also be neutralized
  });

  it('does NOT emit attr-change for on* attributes (sanitizeAttribute drops them)', async () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();
    events.length = 0;
    div.setAttribute('onclick', 'x()');
    await Promise.resolve();
    expect(events.filter(e => e.type === 'attr-change')).toHaveLength(0);
  });
});

describe('DOMObserver — characterData', () => {
  it('emits char-data for text node changes', async () => {
    const p = document.createElement('p');
    const text = document.createTextNode('hello');
    p.appendChild(text);
    document.body.appendChild(p);
    await Promise.resolve();
    events.length = 0;
    text.data = 'world';
    await Promise.resolve();
    expect(events.some(e => e.type === 'char-data')).toBe(true);
  });

  it('does NOT emit char-data for text inside <script>', async () => {
    const script = document.createElement('script');
    const text = document.createTextNode('console.log(1)');
    script.appendChild(text);
    document.body.appendChild(script);
    await Promise.resolve();
    events.length = 0;
    text.data = 'alert(1)';
    await Promise.resolve();
    expect(events.filter(e => e.type === 'char-data')).toHaveLength(0);
  });

  it('does NOT emit char-data for text inside <style>', async () => {
    const style = document.createElement('style');
    const text = document.createTextNode('.a { color: red }');
    style.appendChild(text);
    document.body.appendChild(style);
    await Promise.resolve();
    events.length = 0;
    text.data = '.a { color: blue }';
    await Promise.resolve();
    expect(events.filter(e => e.type === 'char-data')).toHaveLength(0);
  });
});

describe('DOMObserver — sheet detection', () => {
  it('calls onSheetAdded after microtask when <style> is appended', async () => {
    const style = document.createElement('style');
    document.head.appendChild(style);
    // MutationObserver fires in first microtask, queueMicrotask fires in second
    await Promise.resolve();
    await Promise.resolve();
    expect(onSheetAdded).toHaveBeenCalledWith(style);
  });
});

describe('DOMObserver — attachShadow patch', () => {
  it('emits shadow-root event when attachShadow is called for an open shadow root after install()', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    host.attachShadow({ mode: 'open' });
    await Promise.resolve();

    const ev = events.find(e => e.type === 'shadow-root');
    expect(ev).toBeDefined();
    expect(ev!.type).toBe('shadow-root');

    document.body.removeChild(host);
  });

  it('does NOT emit shadow-root event for closed shadow roots', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    host.attachShadow({ mode: 'closed' });
    await Promise.resolve();

    expect(events.filter(e => e.type === 'shadow-root')).toHaveLength(0);

    document.body.removeChild(host);
  });

  it('disconnect() restores Element.prototype.attachShadow', () => {
    // beforeEach already called install(), so the current fn is the patched (anonymous) version.
    // After disconnect(), the original named fn should be restored.
    const patchedFn = Element.prototype.attachShadow;
    observer.disconnect();
    expect(Element.prototype.attachShadow).not.toBe(patchedFn);
    // reinstall for other tests
    observer = new DOMObserver(onSheetAdded, [], false, []);
    observer.install();
  });
});

describe('DOMObserver — attachShadow before DOM insertion', () => {
  it('includes shadowRoot in node-added when attachShadow called before DOM insertion', async () => {
    // Create element and attach shadow BEFORE appending to DOM
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' });
    const span = document.createElement('span');
    host.shadowRoot!.appendChild(span);

    // Now add host to the DOM — this triggers handleNodeAdded
    const container = document.createElement('div');
    document.body.appendChild(container);
    container.appendChild(host);
    await Promise.resolve();

    // Find the node-added event for the host (the one with a shadowRoot)
    const nodeAddedForHost = events.find(
      e => e.type === 'node-added' && e.serialized?.tagName === 'div' && e.serialized?.shadowRoot
    );
    expect(nodeAddedForHost).toBeDefined();
    expect(nodeAddedForHost!.type).toBe('node-added');
    if (nodeAddedForHost?.type === 'node-added') {
      expect(nodeAddedForHost.serialized.shadowRoot).toBeDefined();
      expect(nodeAddedForHost.serialized.shadowRoot!.nodeType).toBe(11);
    }

    document.body.removeChild(container);
  });
});

describe('DOMObserver — shadow mutation observation', () => {
  it('mutations inside a shadow root are observed after attachShadow', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: 'open' });
    await Promise.resolve();
    events.length = 0;

    const inner = document.createElement('p');
    sr.appendChild(inner);
    await Promise.resolve();

    expect(events.some(e => e.type === 'node-added')).toBe(true);

    document.body.removeChild(host);
  });
});

describe('DOMObserver — pendingShadowHosts stale reference cleanup', () => {
  it('clears pendingShadowHosts on insertion (normal path: attach before insert, then insert, then remove)', async () => {
    // Create element and attach shadow BEFORE appending to DOM — goes into pendingShadowHosts.
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' });

    // Insert into DOM — handleNodeAdded should remove from pendingShadowHosts and include shadow root.
    document.body.appendChild(host);
    await Promise.resolve();

    const nodeAddedForHost = events.find(
      e => e.type === 'node-added' && e.serialized?.tagName === 'div' && e.serialized?.shadowRoot,
    );
    expect(nodeAddedForHost).toBeDefined();

    // Remove from DOM.
    events.length = 0;
    document.body.removeChild(host);
    await Promise.resolve();

    expect(events.some(e => e.type === 'node-removed')).toBe(true);

    // Re-insert the same element; no second shadow-root event should be emitted
    // because pendingShadowHosts was already cleared on first insertion.
    events.length = 0;
    document.body.appendChild(host);
    await Promise.resolve();

    const shadowEvents = events.filter(e => e.type === 'shadow-root');
    expect(shadowEvents).toHaveLength(0);

    document.body.removeChild(host);
  });

  it('disconnect() clears pendingShadowHosts for elements that were never inserted', () => {
    // Attach shadow before insertion — element goes into pendingShadowHosts.
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' });

    // Call disconnect() without ever inserting the element into the DOM.
    // This should not throw and should clear the pending set.
    expect(() => observer.disconnect()).not.toThrow();

    // Reinstall so afterEach cleanup does not break.
    observer = new DOMObserver(onSheetAdded, [], false, []);
    observer.install();
  });
});
