export interface TimelineHandle {
  track: HTMLElement;
  updatePosition(currentMs: number, durationMs: number, pendingMs: number | null): void;
  destroy(): void;
}

export function buildTimeline(
  bottomBar: HTMLElement,
  onSeek: (ms: number) => void,
): TimelineHandle {
  const timelineEl = document.createElement('div');
  timelineEl.className = 'reel-timeline';

  const markerLaneEl = document.createElement('div');
  markerLaneEl.className = 'reel-marker-lane';

  const track = document.createElement('div');
  track.className = 'reel-track';
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', 'Playback position');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '0');
  track.setAttribute('aria-valuenow', '0');
  track.setAttribute('aria-valuetext', '0:00');

  const fill = document.createElement('div');
  fill.className = 'reel-track-fill';

  const thumb = document.createElement('div');
  thumb.className = 'reel-thumb';

  track.append(fill, thumb);
  timelineEl.append(markerLaneEl, track);
  bottomBar.appendChild(timelineEl);

  let currentDuration = 0;
  let previewMs: number | null = null;
  let downX = 0;

  function pctFromX(clientX: number): number {
    const rect = track.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function msFromPct(pct: number): number {
    return Math.round(pct * currentDuration);
  }

  function setThumbPct(pct: number): void {
    thumb.style.left = `${pct * 100}%`;
    fill.style.width = `${pct * 100}%`;
  }

  function formatTime(ms: number): string {
    const s = Math.floor(ms / 1000);
    return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
  }

  function onPointerDown(e: PointerEvent): void {
    downX = e.clientX;
    thumb.setPointerCapture(e.pointerId);
    thumb.classList.add('reel-dragging');
    previewMs = msFromPct(pctFromX(e.clientX));
    setThumbPct(pctFromX(e.clientX));
  }

  function onPointerMove(e: PointerEvent): void {
    if (!thumb.hasPointerCapture(e.pointerId)) return;
    const pct = pctFromX(e.clientX);
    previewMs = msFromPct(pct);
    setThumbPct(pct);
    track.setAttribute('aria-valuenow', String(previewMs));
    track.setAttribute('aria-valuetext', formatTime(previewMs));
  }

  function onPointerUp(e: PointerEvent): void {
    thumb.releasePointerCapture(e.pointerId);
    thumb.classList.remove('reel-dragging');
    const pct = pctFromX(e.clientX);
    previewMs = null;
    onSeek(msFromPct(pct));
  }

  function onPointerCancel(e: PointerEvent): void {
    thumb.releasePointerCapture(e.pointerId);
    thumb.classList.remove('reel-dragging');
    previewMs = null;
    // restore thumb to last committed position — no seek
  }

  thumb.addEventListener('pointerdown', onPointerDown);
  thumb.addEventListener('pointermove', onPointerMove);
  thumb.addEventListener('pointerup', onPointerUp);
  thumb.addEventListener('pointercancel', onPointerCancel);

  // Click on track body (not on thumb) also seeks
  function onTrackClick(e: MouseEvent): void {
    if (e.target === thumb) return;
    onSeek(msFromPct(pctFromX(e.clientX)));
  }
  track.addEventListener('click', onTrackClick);

  return {
    track,
    updatePosition(currentMs: number, durationMs: number, pendingMs: number | null): void {
      currentDuration = durationMs;
      track.setAttribute('aria-valuemax', String(Math.floor(durationMs)));
      const displayMs = pendingMs ?? currentMs;
      const pct = durationMs > 0 ? displayMs / durationMs : 0;
      setThumbPct(pct);
      track.setAttribute('aria-valuenow', String(Math.floor(displayMs)));
      track.setAttribute('aria-valuetext', formatTime(displayMs));
    },
    destroy(): void {
      thumb.removeEventListener('pointerdown', onPointerDown);
      thumb.removeEventListener('pointermove', onPointerMove);
      thumb.removeEventListener('pointerup', onPointerUp);
      thumb.removeEventListener('pointercancel', onPointerCancel);
      track.removeEventListener('click', onTrackClick);
    },
  };
}
