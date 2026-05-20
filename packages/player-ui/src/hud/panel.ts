import { icon } from '../icons.js';
import type { TabId } from '../events/tab-views.js';

export type { TabId };

export interface PanelHandle {
  networkContent: HTMLElement;
  consoleContent: HTMLElement;
  eventsContent: HTMLElement;
  notesContent: HTMLElement;
  setDock(dock: 'left' | 'right' | 'bottom'): void;
  destroy(): void;
}

export function buildPanel(
  shell: HTMLElement,
  initialDock: 'left' | 'right' | 'bottom',
): PanelHandle {
  const panel = document.createElement('div');
  panel.className = `reel-hud reel-panel reel-dock-${initialDock}`;

  // Header
  const header = document.createElement('div');
  header.className = 'reel-panel-header';

  const tabList = document.createElement('div');
  tabList.className = 'reel-tab-list';
  tabList.setAttribute('role', 'tablist');

  const TABS: { id: TabId; label: string }[] = [
    { id: 'network', label: 'Network' },
    { id: 'console', label: 'Console' },
    { id: 'events',  label: 'Events' },
    { id: 'notes',   label: 'Notes' },
  ];

  let activeTab: TabId = 'network';
  const tabButtons: Record<TabId, HTMLButtonElement> = {} as Record<TabId, HTMLButtonElement>;
  const tabPanels:  Record<TabId, HTMLElement>       = {} as Record<TabId, HTMLElement>;

  for (const { id, label } of TABS) {
    const btn = document.createElement('button');
    btn.className = 'reel-tab';
    btn.textContent = label;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-selected', id === activeTab ? 'true' : 'false');
    btn.addEventListener('click', () => switchTab(id));
    tabList.appendChild(btn);
    tabButtons[id] = btn;
  }

  // Dock / pin / hide controls
  const dockLeft = document.createElement('button');
  dockLeft.className = 'reel-btn';
  dockLeft.setAttribute('aria-label', 'Dock left');
  dockLeft.appendChild(icon('reel-ic-dock-left', 16));
  dockLeft.addEventListener('click', () => setDock('left'));

  const dockRight = document.createElement('button');
  dockRight.className = 'reel-btn';
  dockRight.setAttribute('aria-label', 'Dock right');
  dockRight.appendChild(icon('reel-ic-dock-right', 16));
  dockRight.addEventListener('click', () => setDock('right'));

  const dockBottom = document.createElement('button');
  dockBottom.className = 'reel-btn';
  dockBottom.setAttribute('aria-label', 'Dock bottom');
  dockBottom.appendChild(icon('reel-ic-dock-bottom', 16));
  dockBottom.addEventListener('click', () => setDock('bottom'));

  const pinBtn = document.createElement('button');
  pinBtn.className = 'reel-btn';
  pinBtn.setAttribute('aria-label', 'Pin panel');
  pinBtn.setAttribute('aria-pressed', 'false');
  pinBtn.appendChild(icon('reel-ic-pin', 16));
  pinBtn.addEventListener('click', () => {
    const pinned = panel.classList.toggle('reel-pinned');
    pinBtn.setAttribute('aria-pressed', String(pinned));
  });

  const hideBtn = document.createElement('button');
  hideBtn.className = 'reel-btn';
  hideBtn.setAttribute('aria-label', 'Hide panel');
  hideBtn.appendChild(icon('reel-ic-chevron-up', 16));
  hideBtn.addEventListener('click', () => panel.classList.add('reel-hidden-panel'));

  header.append(tabList, dockLeft, dockRight, dockBottom, pinBtn, hideBtn);

  // Content area
  const contentArea = document.createElement('div');
  contentArea.className = 'reel-panel-content';

  for (const { id } of TABS) {
    const tp = document.createElement('div');
    tp.className = 'reel-tab-panel';
    tp.setAttribute('role', 'tabpanel');
    tp.hidden = id !== activeTab;
    contentArea.appendChild(tp);
    tabPanels[id] = tp;
  }

  panel.append(header, contentArea);
  shell.appendChild(panel);

  function switchTab(id: TabId): void {
    tabButtons[activeTab]!.setAttribute('aria-selected', 'false');
    tabPanels[activeTab]!.hidden = true;
    activeTab = id;
    tabButtons[activeTab]!.setAttribute('aria-selected', 'true');
    tabPanels[activeTab]!.hidden = false;
  }

  function setDock(dock: 'left' | 'right' | 'bottom'): void {
    panel.classList.remove('reel-dock-left', 'reel-dock-right', 'reel-dock-bottom');
    panel.classList.add(`reel-dock-${dock}`);
  }

  return {
    networkContent: tabPanels['network']!,
    consoleContent: tabPanels['console']!,
    eventsContent:  tabPanels['events']!,
    notesContent:   tabPanels['notes']!,
    setDock,
    destroy(): void {
      // Event listeners on child buttons are cleaned up by shell.remove() in PlayerUI.destroy()
    },
  };
}
