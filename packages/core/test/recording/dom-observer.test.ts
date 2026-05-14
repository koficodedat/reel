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
  observer = new DOMObserver(onSheetAdded, []);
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
