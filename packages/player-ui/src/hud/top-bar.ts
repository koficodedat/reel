import { icon } from '../icons.js';

export interface TopBarHandle {
  updateRouteBadge(url: string): void;
}

export function buildTopBar(topBar: HTMLElement): TopBarHandle {
  const badge = document.createElement('div');
  badge.className = 'reel-hud-inner reel-route-badge';
  badge.setAttribute('aria-label', 'Current route');
  badge.setAttribute('aria-live', 'polite');
  badge.appendChild(icon('reel-ic-globe', 14));

  const text = document.createElement('span');
  text.className = 'reel-route-text';
  badge.appendChild(text);
  topBar.appendChild(badge);

  return {
    updateRouteBadge(url: string): void {
      let display = url.slice(0, 60);
      try {
        const u = new URL(url);
        display = u.hostname + u.pathname + u.hash;
      } catch { /* use raw string truncated to 60 chars */ }
      text.textContent = display;
    },
  };
}
