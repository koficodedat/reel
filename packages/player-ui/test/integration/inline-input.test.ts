import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import type { Annotation, AnnotationStore } from '../../src/annotations/store.js';
import { buildInlineInput } from '../../src/annotations/inline-input.js';

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

// Stub crypto.randomUUID
let uuidCounter = 0;
beforeEach(() => {
  uuidCounter = 0;
  vi.stubGlobal('crypto', {
    randomUUID: vi.fn(() => `uuid-${++uuidCounter}`),
  });
});

function makeStore(overrides: Partial<AnnotationStore> = {}): AnnotationStore {
  return {
    save: vi.fn().mockResolvedValue(undefined),
    getAll: vi.fn().mockResolvedValue([]),
    close: vi.fn(),
    ...overrides,
  };
}

function makeTrack() {
  const track = document.createElement('div');
  track.style.width = '1000px';
  // jsdom sets clientWidth to 0 by default; override with offsetWidth trick via Object.defineProperty
  Object.defineProperty(track, 'clientWidth', { get: () => 1000, configurable: true });
  document.body.appendChild(track);
  return track;
}

describe('buildInlineInput', () => {
  it('returns a handle with destroy()', () => {
    const track = makeTrack();
    const handle = buildInlineInput(
      track,
      () => null,
      () => 60000,
      () => 'sess-1',
      vi.fn(),
    );
    expect(typeof handle.destroy).toBe('function');
  });

  it('clicking track creates a text input in the DOM', () => {
    const track = makeTrack();
    buildInlineInput(track, () => null, () => 60000, () => 'sess-1', vi.fn());

    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 500 } as MouseEventInit));
    const input = document.body.querySelector('input[type="text"]');
    expect(input).not.toBeNull();
  });

  it('only one input visible at a time — second click replaces first', () => {
    const track = makeTrack();
    buildInlineInput(track, () => null, () => 60000, () => 'sess-1', vi.fn());

    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 100 } as MouseEventInit));
    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 400 } as MouseEventInit));
    const inputs = document.body.querySelectorAll('input[type="text"]');
    expect(inputs).toHaveLength(1);
  });

  it('pressing Escape removes the input without saving', () => {
    const store = makeStore();
    const track = makeTrack();
    buildInlineInput(track, () => store, () => 60000, () => 'sess-1', vi.fn());

    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 200 } as MouseEventInit));
    const input = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.body.querySelector('input[type="text"]')).toBeNull();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('pressing Enter with empty text does not save', async () => {
    const store = makeStore();
    const track = makeTrack();
    buildInlineInput(track, () => store, () => 60000, () => 'sess-1', vi.fn());

    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 200 } as MouseEventInit));
    const input = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = '';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    await Promise.resolve(); // flush microtasks
    expect(store.save).not.toHaveBeenCalled();
  });

  it('pressing Enter with text saves annotation and calls onSave', async () => {
    const store = makeStore();
    const onSave = vi.fn();
    const track = makeTrack();
    buildInlineInput(track, () => store, () => 60000, () => 'sess-X', onSave);

    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 300 } as MouseEventInit));
    const input = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = 'my note';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    await Promise.resolve(); // flush microtask for store.save()
    await Promise.resolve(); // flush .then() after save

    expect(store.save).toHaveBeenCalledOnce();
    const saved = (store.save as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Annotation;
    expect(saved.text).toBe('my note');
    expect(saved.sessionId).toBe('sess-X');
    expect(saved.ts).toBeGreaterThanOrEqual(0);
    expect(saved.id).toBe('uuid-1');
    expect(onSave).toHaveBeenCalledWith(saved);
  });

  it('pressing Enter with text removes the input from DOM', async () => {
    const store = makeStore();
    const track = makeTrack();
    buildInlineInput(track, () => store, () => 60000, () => 'sess-1', vi.fn());

    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 300 } as MouseEventInit));
    const input = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = 'note';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.querySelector('input[type="text"]')).toBeNull();
  });

  it('pressing Enter when store is null does not throw and does not call save', async () => {
    const track = makeTrack();
    buildInlineInput(track, () => null, () => 60000, () => 'sess-1', vi.fn());

    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 300 } as MouseEventInit));
    const input = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = 'note when null';
    expect(() =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    ).not.toThrow();
  });

  it('input left position is clamped to [0, clientWidth - 200]', () => {
    const track = makeTrack();
    buildInlineInput(track, () => null, () => 60000, () => 'sess-1', vi.fn());

    // Click near right edge: offsetX = 950 → raw left = 950, clamped to 1000 - 200 = 800
    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 950 } as MouseEventInit));
    const input = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    const left = parseFloat(input.style.left);
    expect(left).toBeLessThanOrEqual(800);
    expect(left).toBeGreaterThanOrEqual(0);
  });

  it('destroy() removes the click listener (no input after destroy)', () => {
    const track = makeTrack();
    const handle = buildInlineInput(track, () => null, () => 60000, () => 'sess-1', vi.fn());
    handle.destroy();
    track.dispatchEvent(new MouseEvent('click', { bubbles: true, offsetX: 200 } as MouseEventInit));
    expect(document.body.querySelector('input[type="text"]')).toBeNull();
  });
});
