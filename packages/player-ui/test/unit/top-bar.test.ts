import { describe, it, expect, afterEach } from 'vitest';
import { buildTopBar } from '../../src/hud/top-bar.js';

afterEach(() => { document.body.innerHTML = ''; });

function makeTopBar(): { topBar: HTMLElement; updateRouteBadge: (url: string) => void } {
  const topBar = document.createElement('div');
  document.body.appendChild(topBar);
  const handle = buildTopBar(topBar);
  return { topBar, ...handle };
}

describe('buildTopBar', () => {
  it('renders .reel-route-badge inside the topBar element', () => {
    const { topBar } = makeTopBar();
    expect(topBar.querySelector('.reel-route-badge')).not.toBeNull();
  });

  it('badge contains a <use> element with href #reel-ic-globe', () => {
    const { topBar } = makeTopBar();
    const badge = topBar.querySelector('.reel-route-badge');
    expect(badge?.querySelector('use')?.getAttribute('href')).toBe('#reel-ic-globe');
  });

  it('updateRouteBadge shows hostname + pathname + hash for a full URL', () => {
    const { topBar, updateRouteBadge } = makeTopBar();
    updateRouteBadge('https://app.example.com/dashboard#/overview');
    expect(topBar.querySelector('.reel-route-text')?.textContent)
      .toBe('app.example.com/dashboard#/overview');
  });

  it('updateRouteBadge omits search params', () => {
    const { topBar, updateRouteBadge } = makeTopBar();
    updateRouteBadge('https://example.com/page?foo=bar');
    expect(topBar.querySelector('.reel-route-text')?.textContent).toBe('example.com/page');
  });

  it('updateRouteBadge falls back to truncated raw string for an invalid URL', () => {
    const { topBar, updateRouteBadge } = makeTopBar();
    updateRouteBadge('not-a-valid-url');
    expect(topBar.querySelector('.reel-route-text')?.textContent).toBe('not-a-valid-url');
  });

  it('badge has aria-label="Current route"', () => {
    const { topBar } = makeTopBar();
    expect(topBar.querySelector('.reel-route-badge')?.getAttribute('aria-label'))
      .toBe('Current route');
  });

  it('badge has aria-live="polite"', () => {
    const { topBar } = makeTopBar();
    expect(topBar.querySelector('.reel-route-badge')?.getAttribute('aria-live'))
      .toBe('polite');
  });
});
