import { icon } from '../icons.js';

export interface BottomBarCallbacks {
  onPlay: () => void;
  onPause: () => void;
  onRewind: () => void;
  onForward: () => void;
  onSpeedChange: (rate: number) => void;
  onFullscreen: () => void;
}

export interface BottomBarHandle {
  updatePlayState(playing: boolean): void;
  setCurrentTime(ms: number): void;
  setDuration(ms: number): void;
  destroy(): void;
}

function formatTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toString().padStart(2, '0')}`;
}

export function buildBottomBar(
  bottomBar: HTMLElement,
  cbs: BottomBarCallbacks,
): BottomBarHandle {
  const inner = document.createElement('div');
  inner.className = 'reel-hud-inner';

  const transport = document.createElement('div');
  transport.className = 'reel-transport';

  const rewindBtn = document.createElement('button');
  rewindBtn.className = 'reel-btn';
  rewindBtn.setAttribute('aria-label', 'Rewind 10 seconds');
  rewindBtn.appendChild(icon('reel-ic-rewind', 20));

  const playBtn = document.createElement('button');
  playBtn.className = 'reel-btn';
  playBtn.setAttribute('aria-label', 'Play');
  playBtn.appendChild(icon('reel-ic-play', 24));

  const forwardBtn = document.createElement('button');
  forwardBtn.className = 'reel-btn';
  forwardBtn.setAttribute('aria-label', 'Skip forward 10 seconds');
  forwardBtn.appendChild(icon('reel-ic-forward', 20));

  const timeDisplay = document.createElement('span');
  timeDisplay.className = 'reel-time-display';
  timeDisplay.textContent = '0:00 / 0:00';

  const speedSelect = document.createElement('select');
  speedSelect.className = 'reel-speed-select';
  speedSelect.setAttribute('aria-label', 'Playback speed');
  for (const rate of [0.5, 1, 1.5, 2] as const) {
    const opt = document.createElement('option');
    opt.value = String(rate);
    opt.textContent = `${rate}×`;
    if (rate === 1) opt.selected = true;
    speedSelect.appendChild(opt);
  }

  const fullscreenBtn = document.createElement('button');
  fullscreenBtn.className = 'reel-btn';
  fullscreenBtn.setAttribute('aria-label', 'Toggle fullscreen');
  if (!document.fullscreenEnabled) fullscreenBtn.hidden = true;

  transport.append(rewindBtn, playBtn, forwardBtn, timeDisplay, speedSelect, fullscreenBtn);
  inner.appendChild(transport);
  bottomBar.appendChild(inner);

  let isPlaying = false;
  let duration = 0;

  function syncPlayBtn(): void {
    playBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
    playBtn.innerHTML = '';
    playBtn.appendChild(icon(isPlaying ? 'reel-ic-pause' : 'reel-ic-play', 24));
  }

  function onPlayClick(): void { if (isPlaying) cbs.onPause(); else cbs.onPlay(); }
  function onSpeedChange(): void { cbs.onSpeedChange(parseFloat(speedSelect.value)); }

  rewindBtn.addEventListener('click', cbs.onRewind);
  forwardBtn.addEventListener('click', cbs.onForward);
  playBtn.addEventListener('click', onPlayClick);
  speedSelect.addEventListener('change', onSpeedChange);
  fullscreenBtn.addEventListener('click', cbs.onFullscreen);

  return {
    updatePlayState(playing: boolean): void {
      isPlaying = playing;
      syncPlayBtn();
    },
    setCurrentTime(ms: number): void {
      timeDisplay.textContent = `${formatTime(ms)} / ${formatTime(duration)}`;
    },
    setDuration(d: number): void {
      duration = d;
      timeDisplay.textContent = `${formatTime(0)} / ${formatTime(duration)}`;
    },
    destroy(): void {
      rewindBtn.removeEventListener('click', cbs.onRewind);
      forwardBtn.removeEventListener('click', cbs.onForward);
      playBtn.removeEventListener('click', onPlayClick);
      speedSelect.removeEventListener('change', onSpeedChange);
      fullscreenBtn.removeEventListener('click', cbs.onFullscreen);
    },
  };
}
