import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { markerLeft, buildMarkerLane } from '../../src/events/marker-lane.js';

const NoopRO = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect: vi.fn() }));

afterEach(() => { document.body.innerHTML = ''; vi.clearAllMocks(); });

function makeLane() {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const lane = document.createElement('div');
  lane.className = 'reel-marker-lane';
  const track = document.createElement('div');
  track.className = 'reel-track';
  parent.append(lane, track);
  const handle = buildMarkerLane(track, NoopRO as unknown as typeof ResizeObserver);
  return { parent, lane, track, handle };
}

describe('markerLeft', () => {
  it('returns null when duration <= 0', () => {
    expect(markerLeft(1000, 0, 800)).toBeNull();
    expect(markerLeft(1000, -5, 800)).toBeNull();
  });

  it('returns correct pixel offset', () => {
    expect(markerLeft(5000, 10000, 800)).toBe(400);
  });

  it('clamps negative sessionTime to 0', () => {
    expect(markerLeft(-500, 10000, 800)).toBe(0);
  });

  it('clamps sessionTime > duration to trackWidth', () => {
    expect(markerLeft(15000, 10000, 800)).toBe(800);
  });
});

describe('buildMarkerLane', () => {
  it('defers markers added before duration is known', () => {
    const { lane, handle } = makeLane();
    handle.addMarker(3000, 'network', 0);
    expect(lane.querySelectorAll('.reel-marker')).toHaveLength(0);
    handle.onDurationReady(10000);
    expect(lane.querySelectorAll('.reel-marker')).toHaveLength(1);
  });

  it('places marker immediately when duration > 0', () => {
    const { lane, handle } = makeLane();
    handle.addMarker(5000, 'navigation', 10000);
    expect(lane.querySelectorAll('.reel-marker')).toHaveLength(1);
    expect(lane.querySelector('.reel-marker-navigation')).not.toBeNull();
  });

  it('clearMarkers removes all marker elements', () => {
    const { lane, handle } = makeLane();
    handle.addMarker(1000, 'error', 10000);
    handle.addMarker(2000, 'warning', 10000);
    handle.clearMarkers();
    expect(lane.querySelectorAll('.reel-marker')).toHaveLength(0);
  });

  it('getAllMarkers returns committed entries', () => {
    const { handle } = makeLane();
    handle.addMarker(1000, 'network', 10000);
    handle.addMarker(2000, 'interaction', 10000);
    const all = handle.getAllMarkers();
    expect(all).toHaveLength(2);
    expect(all[0]!.sessionTime).toBe(1000);
    expect(all[1]!.type).toBe('interaction');
  });

  it('shows overflow label above 500 markers', () => {
    const { lane, handle } = makeLane();
    for (let i = 0; i < 502; i++) handle.addMarker(i * 10, 'network', 10000);
    expect(lane.querySelector('.reel-marker-overflow')?.textContent).toBe('… and 2 more');
    expect(lane.querySelectorAll('.reel-marker')).toHaveLength(500);
  });
});
