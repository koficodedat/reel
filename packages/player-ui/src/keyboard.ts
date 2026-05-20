import type { MarkerEntry } from './events/marker-lane.js';

export interface KeyboardOpts {
  getDuration:       () => number;
  getCurrentTime:    () => number;
  getPendingSeekMs:  () => number | null;
  setPendingSeekMs:  (ms: number | null) => void;
  getAllMarkers:      () => MarkerEntry[];
  onPlay:            () => void;
  onPause:           () => void;
  onSeek:            (ms: number) => void;
  onTogglePanel:     () => void;
  onFullscreen:      () => void;
}

export interface KeyboardHandle {
  destroy(): void;
}

const DIGIT_KEYS = new Set(['0','1','2','3','4','5','6','7','8','9']);

export function attachKeyboard(shell: HTMLElement, opts: KeyboardOpts): KeyboardHandle {
  function onKeydown(event: KeyboardEvent): void {
    const target = event.target as Element | null;
    if (target && target.tagName) {
      const tag = target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (target.getAttribute('contenteditable') !== null) return;
    }

    const key = event.key;

    if (key === ' ' || key === 'k') {
      event.preventDefault();
      opts.onPlay();
      return;
    }

    if (key === 'ArrowLeft' || key === 'j') {
      opts.onSeek(Math.max(0, opts.getCurrentTime() - 5000));
      return;
    }

    if (key === 'ArrowRight' || key === 'l') {
      opts.onSeek(Math.min(opts.getDuration(), opts.getCurrentTime() + 5000));
      return;
    }

    if (DIGIT_KEYS.has(key)) {
      const duration = opts.getDuration();
      if (duration <= 0) return;
      const digit = parseInt(key, 10);
      opts.onSeek(duration * digit / 10);
      return;
    }

    if (key === '[') {
      const currentTime = opts.getCurrentTime();
      const threshold = currentTime - 250;
      const markers = opts.getAllMarkers();
      // rightmost marker with sessionTime < threshold
      let best: MarkerEntry | null = null;
      for (const m of markers) {
        if (m.sessionTime < threshold) {
          if (best === null || m.sessionTime > best.sessionTime) {
            best = m;
          }
        }
      }
      if (best !== null) opts.onSeek(best.sessionTime);
      return;
    }

    if (key === ']') {
      const currentTime = opts.getCurrentTime();
      const threshold = currentTime + 250;
      const markers = opts.getAllMarkers();
      // leftmost marker with sessionTime > threshold
      let best: MarkerEntry | null = null;
      for (const m of markers) {
        if (m.sessionTime > threshold) {
          if (best === null || m.sessionTime < best.sessionTime) {
            best = m;
          }
        }
      }
      if (best !== null) opts.onSeek(best.sessionTime);
      return;
    }

    if (key === 'p') {
      opts.onTogglePanel();
      return;
    }

    if (key === 'f') {
      opts.onFullscreen();
      return;
    }
  }

  document.addEventListener('keydown', onKeydown, { capture: true });

  return {
    destroy(): void {
      document.removeEventListener('keydown', onKeydown, { capture: true });
    },
  };
}
