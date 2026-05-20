import { describe, it, expect, afterEach, vi } from 'vitest';
import { buildTimeline } from '../../src/hud/timeline.js';

afterEach(() => { document.body.innerHTML = ''; vi.clearAllMocks(); });

function makeTimeline(onSeek = vi.fn()) {
  const bottomBar = document.createElement('div');
  document.body.appendChild(bottomBar);
  const handle = buildTimeline(bottomBar, onSeek);
  return { bottomBar, handle, onSeek };
}

describe('buildTimeline', () => {
  it('renders .reel-track with role=slider', () => {
    const { handle } = makeTimeline();
    expect(handle.track.getAttribute('role')).toBe('slider');
  });

  it('updatePosition sets aria-valuenow and aria-valuemax', () => {
    const { handle } = makeTimeline();
    handle.updatePosition(30000, 60000, null);
    expect(handle.track.getAttribute('aria-valuenow')).toBe('30000');
    expect(handle.track.getAttribute('aria-valuemax')).toBe('60000');
  });

  it('updatePosition uses pendingMs over currentMs for display', () => {
    const { handle } = makeTimeline();
    handle.updatePosition(0, 60000, 45000);
    expect(handle.track.getAttribute('aria-valuenow')).toBe('45000');
  });

  it('pointercancel does not call onSeek', () => {
    const { bottomBar, onSeek } = makeTimeline();
    const thumb = bottomBar.querySelector('.reel-thumb')!;
    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    const hasPointerCapture = vi.fn().mockReturnValue(true);
    Object.assign(thumb, { setPointerCapture, releasePointerCapture, hasPointerCapture });

    thumb.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 100 }));
    thumb.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }));
    expect(onSeek).not.toHaveBeenCalled();
  });

  it('destroy removes event listeners (no seek after destroy)', () => {
    const { bottomBar, handle, onSeek } = makeTimeline();
    handle.destroy();
    const thumb = bottomBar.querySelector('.reel-thumb')!;
    thumb.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 50 }));
    thumb.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 50 }));
    expect(onSeek).not.toHaveBeenCalled();
  });
});
