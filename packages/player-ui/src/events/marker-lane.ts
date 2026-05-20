export type MarkerType = 'navigation' | 'network' | 'interaction' | 'custom' | 'warning' | 'error' | 'annotation';

export interface MarkerEntry { sessionTime: number; type: MarkerType; }

export interface MarkerLaneHandle {
  addMarker(sessionTime: number, type: MarkerType, duration: number): void;
  onDurationReady(duration: number): void;
  clearMarkers(): void;
  getAllMarkers(): MarkerEntry[];
  destroy(): void;
}

export function markerLeft(sessionTime: number, duration: number, trackWidth: number): number | null {
  if (duration <= 0) return null;
  return Math.max(0, Math.min((sessionTime / duration) * trackWidth, trackWidth));
}

const MAX_MARKERS = 500;

export function buildMarkerLane(
  track: HTMLElement,
  ROCtor: typeof ResizeObserver = window.ResizeObserver,
): MarkerLaneHandle {
  // marker-lane sits INSIDE the track's parent; get or create the lane
  const lane = track.parentElement!.querySelector('.reel-marker-lane') as HTMLElement;

  const committed: MarkerEntry[] = [];
  const deferred: MarkerEntry[] = [];
  let duration = 0;
  let capLabel: HTMLElement | null = null;

  function trackWidth(): number { return track.offsetWidth || track.getBoundingClientRect().width || 1; }

  function placeMarker(entry: MarkerEntry): void {
    const left = markerLeft(entry.sessionTime, duration, trackWidth());
    if (left === null) return;
    const el = document.createElement('div');
    el.className = `reel-marker reel-marker-${entry.type}`;
    el.style.left = `${left}px`;
    lane.appendChild(el);
  }

  function updateCapLabel(): void {
    if (committed.length <= MAX_MARKERS) {
      capLabel?.remove();
      capLabel = null;
      return;
    }
    if (!capLabel) {
      capLabel = document.createElement('span');
      capLabel.className = 'reel-marker-overflow';
      lane.appendChild(capLabel);
    }
    capLabel.textContent = `… and ${committed.length - MAX_MARKERS} more`;
  }

  function recalcPositions(): void {
    const w = trackWidth();
    const markers = lane.querySelectorAll<HTMLElement>('.reel-marker');
    markers.forEach((el, i) => {
      const entry = committed[i];
      if (!entry) return;
      const left = markerLeft(entry.sessionTime, duration, w);
      if (left !== null) el.style.left = `${left}px`;
    });
  }

  const ro = new ROCtor(() => recalcPositions());
  ro.observe(track);

  return {
    addMarker(sessionTime: number, type: MarkerType, dur: number): void {
      const entry: MarkerEntry = { sessionTime, type };
      if (dur <= 0) { deferred.push(entry); return; }
      duration = Math.max(duration, dur);
      committed.push(entry);
      if (committed.length <= MAX_MARKERS) placeMarker(entry);
      updateCapLabel();
    },

    onDurationReady(dur: number): void {
      duration = dur;
      for (const entry of deferred) {
        committed.push(entry);
        if (committed.length <= MAX_MARKERS) placeMarker(entry);
      }
      deferred.length = 0;
      updateCapLabel();
    },

    clearMarkers(): void {
      committed.length = 0;
      deferred.length = 0;
      lane.querySelectorAll('.reel-marker').forEach(el => el.remove());
      capLabel?.remove();
      capLabel = null;
    },

    getAllMarkers(): MarkerEntry[] { return [...committed]; },

    destroy(): void { ro.disconnect(); },
  };
}
