import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { inlineStylesheets } from '../../src/recording/stylesheet-inliner.js';
import { globalDispatchers } from '../../src/dispatcher.js';
import type { Dispatcher } from '../../src/dispatcher.js';
import type { RecordingEvent } from '../../src/recording/events.js';

let dispatcher: Dispatcher;
let events: RecordingEvent[];
let root: HTMLElement;

beforeEach(() => {
  events = [];
  dispatcher = { active: true, record: (e) => events.push(e) };
  globalDispatchers.add(dispatcher);
  root = document.createElement('div');
});

afterEach(() => {
  globalDispatchers.delete(dispatcher);
  vi.unstubAllGlobals();
});

function makeLink(href: string): HTMLLinkElement {
  const link = document.createElement('link') as HTMLLinkElement;
  link.setAttribute('rel', 'stylesheet');
  link.setAttribute('href', href);
  return link;
}

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<unknown>): void {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(handler));
}

function okResponse(cssText: string) {
  return Promise.resolve({ ok: true, text: async () => cssText });
}

describe('inlineStylesheets — no sheets', () => {
  it('emits no event when root has no <link rel="stylesheet"> elements', async () => {
    mockFetch(() => okResponse('.a {}'));
    await inlineStylesheets(root);
    expect(events.filter(e => e.type === 'css-inline')).toHaveLength(0);
  });
});

describe('inlineStylesheets — successful fetches', () => {
  it('emits css-inline with correct href and cssText for a single sheet', async () => {
    root.appendChild(makeLink('https://example.com/styles.css'));
    mockFetch(() => okResponse('.body { margin: 0 }'));
    await inlineStylesheets(root);
    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') {
      expect(ev.sheets).toHaveLength(1);
      expect(ev.sheets[0]!.href).toBe('https://example.com/styles.css');
      expect(ev.sheets[0]!.cssText).toBe('.body { margin: 0 }');
    }
  });

  it('includes all sheets when multiple fetches succeed', async () => {
    root.appendChild(makeLink('https://example.com/a.css'));
    root.appendChild(makeLink('https://example.com/b.css'));
    let call = 0;
    mockFetch(() => {
      call++;
      return okResponse(call === 1 ? '.a {}' : '.b {}');
    });
    await inlineStylesheets(root);
    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') {
      expect(ev.sheets).toHaveLength(2);
      expect(ev.sheets[0]!.cssText).toBe('.a {}');
      expect(ev.sheets[1]!.cssText).toBe('.b {}');
    }
  });

  it('ts field is a finite number', async () => {
    root.appendChild(makeLink('https://example.com/styles.css'));
    mockFetch(() => okResponse('.a {}'));
    await inlineStylesheets(root);
    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') expect(Number.isFinite(ev.ts)).toBe(true);
  });
});

describe('inlineStylesheets — failure handling', () => {
  it('omits failed sheet; emits event with successful sheets', async () => {
    root.appendChild(makeLink('https://example.com/bad.css'));
    root.appendChild(makeLink('https://example.com/good.css'));
    mockFetch((url) =>
      url.includes('bad')
        ? Promise.reject(new Error('network error'))
        : okResponse('.good {}')
    );
    await inlineStylesheets(root);
    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') {
      expect(ev.sheets).toHaveLength(1);
      expect(ev.sheets[0]!.href).toBe('https://example.com/good.css');
    }
  });

  it('emits no event when all fetches fail', async () => {
    root.appendChild(makeLink('https://example.com/styles.css'));
    mockFetch(() => Promise.reject(new Error('network error')));
    await inlineStylesheets(root);
    expect(events.filter(e => e.type === 'css-inline')).toHaveLength(0);
  });

  it('omits sheet with 404 response; emits event for successful sheets', async () => {
    root.appendChild(makeLink('https://example.com/missing.css'));
    root.appendChild(makeLink('https://example.com/found.css'));
    mockFetch((url) =>
      url.includes('missing')
        ? Promise.resolve({ ok: false, text: async () => 'Not Found' })
        : okResponse('.found {}')
    );
    await inlineStylesheets(root);
    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') {
      expect(ev.sheets).toHaveLength(1);
      expect(ev.sheets[0]!.href).toBe('https://example.com/found.css');
    }
  });

  it('omits sheet when response.text() rejects; emits event for others', async () => {
    root.appendChild(makeLink('https://example.com/corrupt.css'));
    root.appendChild(makeLink('https://example.com/good.css'));
    mockFetch((url) =>
      url.includes('corrupt')
        ? Promise.resolve({ ok: true, text: async () => { throw new Error('truncated'); } })
        : okResponse('.good {}')
    );
    await inlineStylesheets(root);
    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') {
      expect(ev.sheets).toHaveLength(1);
      expect(ev.sheets[0]!.href).toBe('https://example.com/good.css');
    }
  });
});

describe('inlineStylesheets — href filtering', () => {
  it('skips <link href=""> and emits no event', async () => {
    const link = document.createElement('link') as HTMLLinkElement;
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('href', ''); // resolves to document.baseURI — must be skipped
    root.appendChild(link);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await inlineStylesheets(root);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events.filter(e => e.type === 'css-inline')).toHaveLength(0);
  });

  it('deduplicates identical hrefs — fetches once, appears once in sheets[]', async () => {
    root.appendChild(makeLink('https://example.com/styles.css'));
    root.appendChild(makeLink('https://example.com/styles.css'));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => '.a {}' });
    vi.stubGlobal('fetch', fetchMock);
    await inlineStylesheets(root);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('https://example.com/styles.css', expect.objectContaining({ credentials: 'omit' }));
    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') {
      expect(ev.sheets).toHaveLength(1);
    }
  });

  it('ignores <link> without rel="stylesheet"', async () => {
    const link = document.createElement('link') as HTMLLinkElement;
    link.setAttribute('rel', 'preload');
    link.setAttribute('href', 'https://example.com/styles.css');
    root.appendChild(link);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await inlineStylesheets(root);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events.filter(e => e.type === 'css-inline')).toHaveLength(0);
  });
});

describe('inlineStylesheets — timeout', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('omits timed-out sheet; emits event with sheets that resolved in time', async () => {
    vi.useFakeTimers();

    root.appendChild(makeLink('https://example.com/slow.css'));
    root.appendChild(makeLink('https://example.com/fast.css'));

    vi.stubGlobal('fetch', vi.fn().mockImplementation(
      (url: string, init?: RequestInit) => {
        if (url === 'https://example.com/slow.css') {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            );
          });
        }
        return Promise.resolve({ ok: true, text: async () => '.fast {}' } as unknown as Response);
      }
    ));

    const promise = inlineStylesheets(root);

    // At 4999ms the abort must NOT have fired — slow sheet still pending, no event yet
    await vi.advanceTimersByTimeAsync(4999);
    expect(events.filter(e => e.type === 'css-inline')).toHaveLength(0);

    // Cross the 5000ms boundary — abort fires, allSettled resolves
    await vi.advanceTimersByTimeAsync(2);
    await promise;

    const ev = events.find(e => e.type === 'css-inline');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-inline') {
      expect(ev.sheets).toHaveLength(1);
      expect(ev.sheets[0]!.href).toBe('https://example.com/fast.css');
      expect(ev.sheets[0]!.cssText).toBe('.fast {}');
    }
  });
});
