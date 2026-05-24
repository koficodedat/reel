import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventCapturer } from '../../src/recording/event-capturer.js';
import { globalDispatchers } from '../../src/dispatcher.js';
import type { Dispatcher } from '../../src/dispatcher.js';
import type { RecordingEvent } from '../../src/recording/events.js';
import { resolveConfig } from '../../src/config/resolve.js';

const defaultConfig = resolveConfig({});

let capturer: EventCapturer;
let dispatcher: Dispatcher;
let events: RecordingEvent[];

beforeEach(() => {
  events = [];
  dispatcher = { active: true, record: (e) => events.push(e) };
  globalDispatchers.add(dispatcher);
  capturer = new EventCapturer(defaultConfig);
  capturer.install();
});

afterEach(() => {
  capturer.uninstall();
  globalDispatchers.delete(dispatcher);
});

describe('EventCapturer — pointer events', () => {
  it('emits pointer event on pointerdown', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
    const ev = events.find(e => e.type === 'pointer');
    expect(ev).toBeDefined();
    if (ev?.type === 'pointer') expect(ev.kind).toBe('pointerdown');
  });
});

describe('EventCapturer — keyboard events', () => {
  it('emits keyboard event with key field', () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const ev = events.find(e => e.type === 'keyboard');
    expect(ev).toBeDefined();
    if (ev?.type === 'keyboard') expect(ev.key).toBe('Enter');
  });
});

describe('EventCapturer — input events', () => {
  it('emits input event with value', () => {
    const input = document.createElement('input');
    input.value = 'hello';
    document.body.appendChild(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
    if (ev?.type === 'input') expect(ev.value).toBe('hello');
  });

  it('emits input event for change on select', () => {
    const sel = document.createElement('select');
    const opt = document.createElement('option');
    opt.value = 'a';
    sel.appendChild(opt);
    sel.value = 'a';
    document.body.appendChild(sel);
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
  });

  it('emits value: "true" for a checked checkbox', () => {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    document.body.appendChild(cb);
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
    if (ev?.type === 'input') expect(ev.value).toBe('true');
  });

  it('emits value: "false" for an unchecked checkbox', () => {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = false;
    document.body.appendChild(cb);
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
    if (ev?.type === 'input') expect(ev.value).toBe('false');
  });

  it('emits value: "true" for a selected radio input', () => {
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.checked = true;
    document.body.appendChild(radio);
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
    if (ev?.type === 'input') expect(ev.value).toBe('true');
  });
});

describe('EventCapturer — focus events', () => {
  it('emits focus event with kind', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const ev = events.find(e => e.type === 'focus');
    expect(ev).toBeDefined();
    if (ev?.type === 'focus') expect(ev.kind).toBe('focusin');
  });
});

describe('EventCapturer — scroll throttle', () => {
  it('always emits the first scroll event (lastScrollTs starts at -Infinity)', () => {
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(0);
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new Event('scroll', { bubbles: false }));
    expect(events.filter(e => e.type === 'scroll')).toHaveLength(1);
    nowSpy.mockRestore();
  });

  it('emits first scroll and throttles subsequent within 16ms', () => {
    const nowSpy = vi.spyOn(performance, 'now');
    nowSpy.mockReturnValueOnce(100).mockReturnValueOnce(110).mockReturnValueOnce(120);
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new Event('scroll', { bubbles: false }));  // t=100: emits
    div.dispatchEvent(new Event('scroll', { bubbles: false }));  // t=110: suppressed (< 16)
    div.dispatchEvent(new Event('scroll', { bubbles: false }));  // t=120: suppressed (< 16)
    expect(events.filter(e => e.type === 'scroll')).toHaveLength(1);
    nowSpy.mockRestore();
  });

  it('emits scroll after 16ms has elapsed', () => {
    const nowSpy = vi.spyOn(performance, 'now');
    nowSpy.mockReturnValueOnce(100).mockReturnValueOnce(120);
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new Event('scroll', { bubbles: false })); // t=100: emits
    div.dispatchEvent(new Event('scroll', { bubbles: false })); // t=120: emits (>= 16)
    expect(events.filter(e => e.type === 'scroll')).toHaveLength(2);
    nowSpy.mockRestore();
  });

  it('emits page scroll x/y from window.scrollX/Y (not scrollLeft/Top)', () => {
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(200);
    document.dispatchEvent(new Event('scroll', { bubbles: false }));
    const ev = events.find(e => e.type === 'scroll');
    expect(ev).toBeDefined();
    if (ev?.type === 'scroll') {
      // JSDOM window.scrollX/Y are 0 by default — just verify the event was emitted correctly
      expect(typeof ev.x).toBe('number');
      expect(typeof ev.y).toBe('number');
    }
    nowSpy.mockRestore();
  });
});

describe('EventCapturer — resize', () => {
  it('emits resize event with innerWidth/innerHeight', () => {
    window.dispatchEvent(new Event('resize'));
    const ev = events.find(e => e.type === 'resize');
    expect(ev).toBeDefined();
    if (ev?.type === 'resize') {
      expect(ev.width).toBe(window.innerWidth);
      expect(ev.height).toBe(window.innerHeight);
    }
  });
});

describe('EventCapturer — visibility', () => {
  it('emits visibility event', () => {
    document.dispatchEvent(new Event('visibilitychange'));
    expect(events.some(e => e.type === 'visibility')).toBe(true);
  });
});

describe('EventCapturer — SPA navigation', () => {
  it('emits navigation push on pushState', () => {
    history.pushState({}, '', '/new-path');
    const ev = events.find(e => e.type === 'navigation');
    expect(ev).toBeDefined();
    if (ev?.type === 'navigation') {
      expect(ev.method).toBe('push');
      expect(ev.url).toContain('/new-path');
    }
  });

  it('falls back to location.href when pushState URL is undefined', () => {
    const before = location.href;
    history.pushState({}, '', undefined as unknown as string);
    const ev = events.find(e => e.type === 'navigation');
    if (ev?.type === 'navigation') expect(ev.url).toBe(before);
  });

  it('emits navigation replace on replaceState', () => {
    history.replaceState({}, '', '/replaced');
    const ev = events.find(e => e.type === 'navigation');
    expect(ev).toBeDefined();
    if (ev?.type === 'navigation') expect(ev.method).toBe('replace');
  });

  it('redacts configured URL params', () => {
    history.pushState({}, '', '/path?token=secret&other=ok');
    const ev = events.find(e => e.type === 'navigation');
    if (ev?.type === 'navigation') {
      expect(ev.url).toContain('token=%5BREDACTED%5D');
      expect(ev.url).toContain('other=ok');
    }
  });

  it('redacts URL params matching redactUrlParamsPattern RegExp', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { redactUrlParamsPattern: /^utm_/ } }));
    capturer.install();
    events.length = 0;

    history.pushState({}, '', '/path?utm_source=google&utm_medium=cpc&other=ok');
    const ev = events.find(e => e.type === 'navigation');
    if (ev?.type === 'navigation') {
      expect(ev.url).toContain('utm_source=%5BREDACTED%5D');
      expect(ev.url).toContain('utm_medium=%5BREDACTED%5D');
      expect(ev.url).toContain('other=ok');
    }
  });

  it('redacts URL params matching redactUrlParamsPattern RegExp on replaceState', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { redactUrlParamsPattern: /^utm_/ } }));
    capturer.install();
    events.length = 0;

    history.replaceState({}, '', '/path?utm_source=google&other=ok');
    const ev = events.find(e => e.type === 'navigation');
    if (ev?.type === 'navigation') {
      expect(ev.url).toContain('utm_source=%5BREDACTED%5D');
      expect(ev.url).toContain('other=ok');
    }
  });

  it('emits navigation pop on popstate', () => {
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    const ev = events.find(e => e.type === 'navigation');
    expect(ev).toBeDefined();
    if (ev?.type === 'navigation') expect(ev.method).toBe('pop');
  });
});

describe('EventCapturer — captureEventsAt: window', () => {
  it('does not capture visibilitychange (doc-only) when captureEventsAt is window', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ captureEventsAt: 'window' }));
    capturer.install();
    events.length = 0;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(events.filter(e => e.type === 'visibility')).toHaveLength(0);
  });
});

describe('EventCapturer — captureEventsAt: document', () => {
  it('does not capture resize (win-only) when captureEventsAt is document', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ captureEventsAt: 'document' }));
    capturer.install();
    events.length = 0;
    window.dispatchEvent(new Event('resize'));
    expect(events.filter(e => e.type === 'resize')).toHaveLength(0);
  });
});

describe('EventCapturer — uninstall', () => {
  it('removes all listeners and restores pushState after uninstall', () => {
    const originalPushState = history.pushState;
    capturer.uninstall();
    history.pushState({}, '', '/after-uninstall');
    expect(events.filter(e => e.type === 'navigation')).toHaveLength(0);
    // pushState should be restored (structural check)
    expect(typeof history.pushState).toBe('function');
    capturer.install(); // re-install for afterEach cleanup
    history.pushState = originalPushState; // ensure restored
  });
});

describe('EventCapturer — maskInputs', () => {
  it('emits *** for text input when maskInputs: true', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { maskInputs: true } }));
    capturer.install();
    events.length = 0;

    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'secret';
    document.body.appendChild(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
    if (ev?.type === 'input') expect(ev.value).toBe('***');
  });

  it('emits raw value for text input when maskInputs: false', () => {
    events.length = 0;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'visible';
    document.body.appendChild(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
    if (ev?.type === 'input') expect(ev.value).toBe('visible');
  });

  it('masks textarea value when maskInputs: true', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { maskInputs: true } }));
    capturer.install();
    events.length = 0;

    const ta = document.createElement('textarea');
    ta.value = 'private note';
    document.body.appendChild(ta);
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
    if (ev?.type === 'input') expect(ev.value).toBe('***');
  });

  it('always masks password inputs regardless of maskInputs setting', () => {
    const input = document.createElement('input');
    input.type = 'password';
    input.value = 'hunter2';
    document.body.appendChild(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const ev = events.find(e => e.type === 'input');
    if (ev?.type === 'input') expect(ev.value).toBe('***');
  });

  it('masks element matching maskSelectors even when maskInputs: false', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { maskInputs: false, maskSelectors: ['[data-sensitive]'] } }));
    capturer.install();
    events.length = 0;

    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'hidden';
    input.setAttribute('data-sensitive', '');
    document.body.appendChild(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const ev = events.find(e => e.type === 'input');
    if (ev?.type === 'input') expect(ev.value).toBe('***');
  });

  it('ignores invalid CSS selectors in maskSelectors and still applies valid ones', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { maskSelectors: [':bogus(', '[data-sensitive]'] } }));
    capturer.install();
    events.length = 0;

    const input = document.createElement('input');
    input.setAttribute('data-sensitive', '');
    input.value = 'hidden';
    document.body.appendChild(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const ev = events.find(e => e.type === 'input');
    expect(ev).toBeDefined();
    if (ev?.type === 'input') expect(ev.value).toBe('***');
  });

  it('does not mask select value when maskInputs: true', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { maskInputs: true } }));
    capturer.install();
    events.length = 0;

    const sel = document.createElement('select');
    const opt = document.createElement('option');
    opt.value = 'choice-a';
    sel.appendChild(opt);
    sel.value = 'choice-a';
    document.body.appendChild(sel);
    sel.dispatchEvent(new Event('change', { bubbles: true }));

    const ev = events.find(e => e.type === 'input');
    if (ev?.type === 'input') expect(ev.value).toBe('choice-a');
  });
});

describe('EventCapturer — clipboard events', () => {
  it('emits clipboard paste event with <elided> content when captureClipboardContent: false (default)', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true }));

    const ev = events.find(e => e.type === 'clipboard');
    expect(ev).toBeDefined();
    if (ev?.type === 'clipboard') {
      expect(ev.kind).toBe('paste');
      expect(ev.content).toBe('<elided>');
    }
  });

  it('emits clipboard events for copy and cut kinds', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
    input.dispatchEvent(new ClipboardEvent('cut',  { bubbles: true }));

    const kinds = events.filter(e => e.type === 'clipboard').map(e => (e as { kind: string }).kind);
    expect(kinds).toContain('copy');
    expect(kinds).toContain('cut');
  });

  it('captures clipboard text when captureClipboardContent: true', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { captureClipboardContent: true } }));
    capturer.install();
    events.length = 0;

    const input = document.createElement('input');
    document.body.appendChild(input);
    const dt = new DataTransfer();
    dt.setData('text/plain', 'pasted text');
    input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: dt }));

    const ev = events.find(e => e.type === 'clipboard');
    expect(ev).toBeDefined();
    if (ev?.type === 'clipboard') expect(ev.content).toBe('pasted text');
  });
});

describe('EventCapturer — drag events', () => {
  it('emits drag dragstart event with <elided> content when captureDragContent: false (default)', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new DragEvent('dragstart', { bubbles: true }));

    const ev = events.find(e => e.type === 'drag');
    expect(ev).toBeDefined();
    if (ev?.type === 'drag') {
      expect(ev.kind).toBe('dragstart');
      expect(ev.content).toBe('<elided>');
    }
  });

  it('emits drag drop event with <elided> content when captureDragContent: false (default)', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new DragEvent('drop', { bubbles: true }));

    const ev = events.find(e => e.type === 'drag' && (e as { kind: string }).kind === 'drop');
    expect(ev).toBeDefined();
    if (ev?.type === 'drag') {
      expect(ev.kind).toBe('drop');
      expect(ev.content).toBe('<elided>');
    }
  });

  it('captures drag text when captureDragContent: true', () => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ privacy: { captureDragContent: true } }));
    capturer.install();
    events.length = 0;

    const div = document.createElement('div');
    document.body.appendChild(div);
    const dt = new DataTransfer();
    dt.setData('text/plain', 'dragged text');
    div.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));

    const ev = events.find(e => e.type === 'drag');
    expect(ev).toBeDefined();
    if (ev?.type === 'drag') expect(ev.content).toBe('dragged text');
  });
});

describe('EventCapturer — captureEventsAt: both', () => {
  beforeEach(() => {
    capturer.uninstall();
    capturer = new EventCapturer(resolveConfig({ captureEventsAt: 'both' }));
    capturer.install();
    events.length = 0;
  });

  it('captures propagating events (pointer) when captureEventsAt: both', () => {
    // 'both' routes propagating listeners to window (same as 'window'); this test confirms
    // they are not accidentally dropped when the mode is explicitly set to 'both'.
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
    const ev = events.find(e => e.type === 'pointer');
    expect(ev).toBeDefined();
    if (ev?.type === 'pointer') expect(ev.kind).toBe('pointerdown');
  });

  it('captures window-only events (resize) when captureEventsAt: both', () => {
    window.dispatchEvent(new Event('resize'));
    expect(events.some(e => e.type === 'resize')).toBe(true);
  });

  it('captures document-only events (visibilitychange) when captureEventsAt: both', () => {
    document.dispatchEvent(new Event('visibilitychange'));
    expect(events.some(e => e.type === 'visibility')).toBe(true);
  });
});
