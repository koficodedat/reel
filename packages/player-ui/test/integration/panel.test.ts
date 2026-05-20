import { describe, it, expect, afterEach, vi } from 'vitest';
import { buildPanel } from '../../src/hud/panel.js';

afterEach(() => { document.body.innerHTML = ''; vi.clearAllMocks(); });

function makePanel(dock: 'left' | 'right' | 'bottom' = 'right') {
  const shell = document.createElement('div');
  document.body.appendChild(shell);
  const handle = buildPanel(shell, dock);
  return { shell, handle };
}

describe('buildPanel', () => {
  it('appends .reel-panel to shell with initial dock class', () => {
    const { shell } = makePanel('right');
    const panel = shell.querySelector('.reel-panel');
    expect(panel).not.toBeNull();
    expect(panel?.classList.contains('reel-dock-right')).toBe(true);
  });

  it('renders 4 tabs with role=tab', () => {
    const { shell } = makePanel();
    const tabs = shell.querySelectorAll('[role="tab"]');
    expect(tabs).toHaveLength(4);
  });

  it('clicking a tab makes it aria-selected=true', () => {
    const { shell } = makePanel();
    const consoleTab = Array.from(shell.querySelectorAll('[role="tab"]')).find(
      el => el.getAttribute('aria-label') === 'Console',
    ) as HTMLButtonElement;
    consoleTab.click();
    expect(consoleTab.getAttribute('aria-selected')).toBe('true');
  });

  it('setDock switches dock class', () => {
    const { shell, handle } = makePanel('right');
    handle.setDock('left');
    const panel = shell.querySelector('.reel-panel');
    expect(panel?.classList.contains('reel-dock-left')).toBe(true);
    expect(panel?.classList.contains('reel-dock-right')).toBe(false);
  });

  it('pin button toggles reel-pinned and aria-pressed', () => {
    const { shell } = makePanel();
    const pinBtn = shell.querySelector('[aria-label="Pin panel"]') as HTMLButtonElement;
    pinBtn.click();
    const panel = shell.querySelector('.reel-panel');
    expect(panel?.classList.contains('reel-pinned')).toBe(true);
    expect(pinBtn.getAttribute('aria-pressed')).toBe('true');
    pinBtn.click();
    expect(panel?.classList.contains('reel-pinned')).toBe(false);
  });

  it('exposes content containers for each tab', () => {
    const { handle } = makePanel();
    expect(handle.networkContent).toBeDefined();
    expect(handle.consoleContent).toBeDefined();
    expect(handle.eventsContent).toBeDefined();
    expect(handle.notesContent).toBeDefined();
  });
});
