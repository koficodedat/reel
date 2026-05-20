import { describe, it, expect, afterEach, vi } from 'vitest';
import { buildBottomBar } from '../../src/hud/bottom-bar.js';

afterEach(() => { document.body.innerHTML = ''; vi.clearAllMocks(); });

function makeBottomBar(overrides: Partial<Parameters<typeof buildBottomBar>[1]> = {}) {
  const bottomBar = document.createElement('div');
  document.body.appendChild(bottomBar);
  const cbs = {
    onPlay: vi.fn(), onPause: vi.fn(), onRewind: vi.fn(),
    onForward: vi.fn(), onSpeedChange: vi.fn(), onFullscreen: vi.fn(),
    ...overrides,
  };
  const handle = buildBottomBar(bottomBar, cbs);
  return { bottomBar, handle, cbs };
}

describe('buildBottomBar', () => {
  it('renders rewind, play, forward buttons with aria-labels', () => {
    const { bottomBar } = makeBottomBar();
    expect(bottomBar.querySelector('[aria-label="Rewind 10 seconds"]')).not.toBeNull();
    expect(bottomBar.querySelector('[aria-label="Play"]')).not.toBeNull();
    expect(bottomBar.querySelector('[aria-label="Skip forward 10 seconds"]')).not.toBeNull();
  });

  it('clicking play calls onPlay when not playing', () => {
    const { bottomBar, cbs } = makeBottomBar();
    (bottomBar.querySelector('[aria-label="Play"]') as HTMLButtonElement).click();
    expect(cbs.onPlay).toHaveBeenCalledOnce();
    expect(cbs.onPause).not.toHaveBeenCalled();
  });

  it('clicking play calls onPause when playing', () => {
    const { bottomBar, handle, cbs } = makeBottomBar();
    handle.updatePlayState(true);
    (bottomBar.querySelector('[aria-label="Pause"]') as HTMLButtonElement).click();
    expect(cbs.onPause).toHaveBeenCalledOnce();
  });

  it('setCurrentTime updates time display', () => {
    const { bottomBar, handle } = makeBottomBar();
    handle.setDuration(90000);
    handle.setCurrentTime(65000);
    const display = bottomBar.querySelector('.reel-time-display')!;
    expect(display.textContent).toBe('1:05 / 1:30');
  });

  it('speed selector calls onSpeedChange with parsed rate', () => {
    const { bottomBar, cbs } = makeBottomBar();
    const select = bottomBar.querySelector('select')!;
    select.value = '2';
    select.dispatchEvent(new Event('change'));
    expect(cbs.onSpeedChange).toHaveBeenCalledWith(2);
  });
});
