import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installRecording, uninstallRecording } from '../../src/recording/index.js';
import { globalDispatchers } from '../../src/dispatcher.js';
import type { Dispatcher } from '../../src/dispatcher.js';
import type { RecordingEvent } from '../../src/recording/events.js';
import { resolveConfig } from '../../src/config/resolve.js';

const defaultConfig = resolveConfig({});

let dispatcher: Dispatcher;
let events: RecordingEvent[];

beforeEach(() => {
  events = [];
  dispatcher = { active: true, record: (e) => events.push(e) };
  globalDispatchers.add(dispatcher);
  installRecording(defaultConfig);
});

afterEach(() => {
  uninstallRecording();
  globalDispatchers.delete(dispatcher);
});

describe('Recording coordinator — lifecycle', () => {
  it('records node-added after install', async () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();
    expect(events.some(e => e.type === 'node-added')).toBe(true);
    document.body.removeChild(div);
  });

  it('stops recording after uninstall', async () => {
    uninstallRecording(); // brings refCount to 0
    events.length = 0;
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();
    expect(events.filter(e => e.type === 'node-added')).toHaveLength(0);
    document.body.removeChild(div);
    installRecording(defaultConfig); // restore for afterEach
  });

  it('uninstallRecording before installRecording is a no-op', () => {
    uninstallRecording(); // count → 0
    uninstallRecording(); // count would go negative — must clamp at 0
    expect(() => uninstallRecording()).not.toThrow();
    installRecording(defaultConfig); // restore for afterEach
  });
});

describe('Recording coordinator — reference counting', () => {
  it('second installRecording does not reset patches; first uninstall keeps recording', async () => {
    const events2: RecordingEvent[] = [];
    const d2: Dispatcher = { active: true, record: (e) => events2.push(e) };
    globalDispatchers.add(d2);
    installRecording(defaultConfig); // refCount → 2

    uninstallRecording(); // refCount → 1 — should still record
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();
    expect(events.some(e => e.type === 'node-added')).toBe(true);
    document.body.removeChild(div);

    uninstallRecording(); // refCount → 0 — actually disconnects
    globalDispatchers.delete(d2);
  });
});

describe('Recording coordinator — SSR guard', () => {
  it('installRecording is a no-op when document is undefined', () => {
    vi.stubGlobal('document', undefined);
    expect(() => installRecording(defaultConfig)).not.toThrow();
    vi.unstubAllGlobals();
  });
});

describe('Recording coordinator — multi-dispatcher fan-out', () => {
  it('delivers the same events to all active dispatchers simultaneously', async () => {
    const events2: RecordingEvent[] = [];
    const d2: Dispatcher = { active: true, record: (e) => events2.push(e) };
    globalDispatchers.add(d2);

    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();

    expect(events.some(e => e.type === 'node-added')).toBe(true);
    expect(events2.some(e => e.type === 'node-added')).toBe(true);

    document.body.removeChild(div);
    globalDispatchers.delete(d2);
  });
});

describe('Recording coordinator — dispatcher active gate', () => {
  it('inactive dispatcher receives no events even while observer is connected', async () => {
    dispatcher.active = false;
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();
    expect(events.filter(e => e.type === 'node-added')).toHaveLength(0);
    dispatcher.active = true;
    document.body.removeChild(div);
  });
});

describe('Recording coordinator — snapshot', () => {
  it('first emitted event is full-snapshot', () => {
    expect(events[0]?.type).toBe('full-snapshot');
  });

  it('snapshot root is the html element', () => {
    const snapshot = events[0];
    if (snapshot?.type !== 'full-snapshot') throw new Error('expected full-snapshot');
    expect(snapshot.node.tagName).toBe('html');
  });

  it('subsequent node-added parentId matches the body nodeId from the snapshot', async () => {
    const snapshot = events[0];
    if (snapshot?.type !== 'full-snapshot') throw new Error('expected full-snapshot');

    // Find the body node in the snapshot tree (html → body)
    const bodyNode = snapshot.node.childNodes?.find(n => n.tagName === 'body');
    expect(bodyNode).toBeDefined();

    // Append a div — DOMObserver emits node-added with parentId = body's nodeId
    const div = document.createElement('div');
    document.body.appendChild(div);
    await Promise.resolve();

    const nodeAdded = events.find(e => e.type === 'node-added');
    expect(nodeAdded).toBeDefined();
    if (nodeAdded?.type === 'node-added') {
      expect(nodeAdded.parentId).toBe(bodyNode!.nodeId);
    }

    document.body.removeChild(div);
  });
});

describe('Recording coordinator — css-inline', () => {
  it('emits css-inline after installRecording when fetch succeeds', async () => {
    // The global beforeEach already called installRecording (refCount → 1).
    // We must uninstall first so we can stub fetch before re-installing.
    uninstallRecording(); // 1 → 0
    events.length = 0;    // clear noise from global beforeEach's full-snapshot

    const link = document.createElement('link') as HTMLLinkElement;
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('href', 'https://example.com/styles.css');
    document.head.appendChild(link);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      text: async () => '.body { color: red }',
    }));

    installRecording(defaultConfig); // 0 → 1: inlineStylesheets fires with mock in place

    // inlineStylesheets is async fire-and-forget; wait for it to settle
    await new Promise(resolve => setTimeout(resolve, 0));

    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') {
      expect(ev.sheets).toHaveLength(1);
      expect(ev.sheets[0]!.href).toBe('https://example.com/styles.css');
      expect(ev.sheets[0]!.cssText).toBe('.body { color: red }');
    }

    document.head.removeChild(link);
    vi.unstubAllGlobals();
    // global afterEach calls uninstallRecording() → 1 → 0 ✓
  });

  it('does not emit css-inline when all fetches fail', async () => {
    uninstallRecording(); // 1 → 0
    events.length = 0;    // clear noise from global beforeEach's full-snapshot

    const link = document.createElement('link') as HTMLLinkElement;
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('href', 'https://example.com/styles.css');
    document.head.appendChild(link);

    const fetchMock = vi.fn().mockRejectedValue(new Error('network error'));
    vi.stubGlobal('fetch', fetchMock);

    installRecording(defaultConfig); // 0 → 1

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events.filter(e => e.type === 'css-inline')).toHaveLength(0);

    document.head.removeChild(link);
    vi.unstubAllGlobals();
    // global afterEach handles final uninstallRecording() ✓
  });
});
