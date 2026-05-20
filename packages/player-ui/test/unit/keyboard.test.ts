import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { attachKeyboard } from '../../src/keyboard.js';
import type { KeyboardOpts, KeyboardHandle } from '../../src/keyboard.js';
import type { MarkerEntry } from '../../src/events/marker-lane.js';

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

function makeOpts(overrides: Partial<KeyboardOpts> = {}): KeyboardOpts {
  return {
    getDuration:       vi.fn(() => 60000),
    getCurrentTime:    vi.fn(() => 10000),
    getPendingSeekMs:  vi.fn(() => null),
    setPendingSeekMs:  vi.fn(),
    getAllMarkers:      vi.fn(() => [] as MarkerEntry[]),
    onPlay:            vi.fn(),
    onPause:           vi.fn(),
    onSeek:            vi.fn(),
    onTogglePanel:     vi.fn(),
    onFullscreen:      vi.fn(),
    ...overrides,
  };
}

function press(key: string, target: EventTarget = document, extra: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  target.dispatchEvent(event);
  return event;
}

describe('attachKeyboard', () => {
  let shell: HTMLElement;
  let handle: KeyboardHandle;
  let opts: KeyboardOpts;

  beforeEach(() => {
    shell = document.createElement('div');
    document.body.appendChild(shell);
    opts = makeOpts();
    handle = attachKeyboard(shell, opts);
  });

  afterEach(() => {
    handle.destroy();
  });

  // ── Space / k ──────────────────────────────────────────────────────────────

  it('Space calls onPlay', () => {
    press(' ');
    expect(opts.onPlay).toHaveBeenCalledOnce();
  });

  it('k calls onPlay', () => {
    press('k');
    expect(opts.onPlay).toHaveBeenCalledOnce();
  });

  it('Space prevents default (no page scroll)', () => {
    const event = press(' ');
    expect(event.defaultPrevented).toBe(true);
  });

  it('k prevents default', () => {
    const event = press('k');
    expect(event.defaultPrevented).toBe(true);
  });

  // ── Arrow keys / j / l ────────────────────────────────────────────────────

  it('ArrowLeft seeks back 5000ms from currentTime', () => {
    press('ArrowLeft');
    expect(opts.onSeek).toHaveBeenCalledWith(5000); // 10000 - 5000
  });

  it('ArrowLeft clamps to 0', () => {
    (opts.getCurrentTime as ReturnType<typeof vi.fn>).mockReturnValue(2000);
    press('ArrowLeft');
    expect(opts.onSeek).toHaveBeenCalledWith(0);
  });

  it('ArrowRight seeks forward 5000ms', () => {
    press('ArrowRight');
    expect(opts.onSeek).toHaveBeenCalledWith(15000); // 10000 + 5000
  });

  it('ArrowRight clamps to duration', () => {
    (opts.getCurrentTime as ReturnType<typeof vi.fn>).mockReturnValue(58000);
    press('ArrowRight');
    expect(opts.onSeek).toHaveBeenCalledWith(60000);
  });

  it('j behaves like ArrowLeft', () => {
    press('j');
    expect(opts.onSeek).toHaveBeenCalledWith(5000);
  });

  it('l behaves like ArrowRight', () => {
    press('l');
    expect(opts.onSeek).toHaveBeenCalledWith(15000);
  });

  // ── Digit seek ────────────────────────────────────────────────────────────

  it('0 seeks to 0% of duration', () => {
    press('0');
    expect(opts.onSeek).toHaveBeenCalledWith(0);
  });

  it('5 seeks to 50% of duration', () => {
    press('5');
    expect(opts.onSeek).toHaveBeenCalledWith(30000); // 60000 * 5 / 10
  });

  it('9 seeks to 90% of duration', () => {
    press('9');
    expect(opts.onSeek).toHaveBeenCalledWith(54000); // 60000 * 9 / 10
  });

  it('digit key no-ops when duration <= 0', () => {
    (opts.getDuration as ReturnType<typeof vi.fn>).mockReturnValue(0);
    press('5');
    expect(opts.onSeek).not.toHaveBeenCalled();
  });

  // ── Marker navigation ─────────────────────────────────────────────────────

  it('[ seeks to previous marker', () => {
    const markers: MarkerEntry[] = [
      { sessionTime: 2000, type: 'navigation' },
      { sessionTime: 6000, type: 'network' },
      { sessionTime: 12000, type: 'interaction' },
    ];
    (opts.getAllMarkers as ReturnType<typeof vi.fn>).mockReturnValue(markers);
    // currentTime = 10000; previous = rightmost with sessionTime < 10000 - 250 = 9750
    // → 6000 qualifies
    press('[');
    expect(opts.onSeek).toHaveBeenCalledWith(6000);
  });

  it('[ is no-op when no previous marker exists', () => {
    const markers: MarkerEntry[] = [{ sessionTime: 15000, type: 'navigation' }];
    (opts.getAllMarkers as ReturnType<typeof vi.fn>).mockReturnValue(markers);
    press('[');
    expect(opts.onSeek).not.toHaveBeenCalled();
  });

  it('] seeks to next marker', () => {
    const markers: MarkerEntry[] = [
      { sessionTime: 5000,  type: 'navigation' },
      { sessionTime: 12000, type: 'network' },
      { sessionTime: 20000, type: 'interaction' },
    ];
    (opts.getAllMarkers as ReturnType<typeof vi.fn>).mockReturnValue(markers);
    // currentTime = 10000; next = leftmost with sessionTime > 10000 + 250 = 10250
    // → 12000 qualifies
    press(']');
    expect(opts.onSeek).toHaveBeenCalledWith(12000);
  });

  it('] is no-op when no next marker exists', () => {
    const markers: MarkerEntry[] = [{ sessionTime: 5000, type: 'navigation' }];
    (opts.getAllMarkers as ReturnType<typeof vi.fn>).mockReturnValue(markers);
    press(']');
    expect(opts.onSeek).not.toHaveBeenCalled();
  });

  // ── Panel / Fullscreen ────────────────────────────────────────────────────

  it('p calls onTogglePanel', () => {
    press('p');
    expect(opts.onTogglePanel).toHaveBeenCalledOnce();
  });

  it('f calls onFullscreen', () => {
    press('f');
    expect(opts.onFullscreen).toHaveBeenCalledOnce();
  });

  // ── Input element guard ───────────────────────────────────────────────────

  it('ignores keydown when target is an <input> element', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    press(' ', input);
    expect(opts.onPlay).not.toHaveBeenCalled();
  });

  it('ignores keydown when target is a <textarea>', () => {
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    press(' ', textarea);
    expect(opts.onPlay).not.toHaveBeenCalled();
  });

  it('ignores keydown when target is contenteditable', () => {
    const div = document.createElement('div');
    div.setAttribute('contenteditable', 'true');
    document.body.appendChild(div);
    press(' ', div);
    expect(opts.onPlay).not.toHaveBeenCalled();
  });

  // ── destroy ───────────────────────────────────────────────────────────────

  it('destroy() removes listener — no actions fired after destroy', () => {
    handle.destroy();
    press(' ');
    press('ArrowLeft');
    press('p');
    expect(opts.onPlay).not.toHaveBeenCalled();
    expect(opts.onSeek).not.toHaveBeenCalled();
    expect(opts.onTogglePanel).not.toHaveBeenCalled();
    // re-create so afterEach .destroy() does not throw
    handle = attachKeyboard(shell, opts);
  });
});
