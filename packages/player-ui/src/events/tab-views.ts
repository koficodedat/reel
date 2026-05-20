export const ROW_H = 40;
export const OVERSCAN = 5;

export interface RowData { id: string; sessionTime: number; el: HTMLElement; }

export type TabId = 'network' | 'console' | 'events' | 'notes';

export function renderWindow(
  scrollTop: number,
  viewportHeight: number,
  rows: RowData[],
): { visible: RowData[]; aboveHeight: number; belowHeight: number } {
  if (!Number.isFinite(scrollTop) || rows.length === 0) {
    return { visible: [], aboveHeight: 0, belowHeight: 0 };
  }
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const end   = Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / ROW_H) + OVERSCAN);
  return {
    visible:     rows.slice(start, end),
    aboveHeight: start * ROW_H,
    belowHeight: (rows.length - end) * ROW_H,
  };
}

export interface TabViewsHandle {
  append(tab: TabId, row: RowData): void;
  clear(): void;     // clears network, console, events; preserves notes
  destroy(): void;
}

export function buildTabViews(
  contents: Record<TabId, HTMLElement>,
  onSeek: (sessionTime: number) => void,
): TabViewsHandle {
  const rows: Record<TabId, RowData[]> = { network: [], console: [], events: [], notes: [] };
  const spacerAbove: Record<TabId, HTMLElement> = {} as Record<TabId, HTMLElement>;
  const spacerBelow: Record<TabId, HTMLElement> = {} as Record<TabId, HTMLElement>;
  // Track which row elements are currently in the DOM to avoid querySelectorAll on every scroll
  const renderedEls: Record<TabId, Map<string, HTMLElement>> = {
    network: new Map(), console: new Map(), events: new Map(), notes: new Map(),
  };

  const scrollHandlers: Record<TabId, () => void> = {} as Record<TabId, () => void>;

  for (const tab of ['network', 'console', 'events', 'notes'] as TabId[]) {
    const above = document.createElement('div');
    const below = document.createElement('div');
    spacerAbove[tab] = above;
    spacerBelow[tab] = below;
    contents[tab].appendChild(above);
    contents[tab].appendChild(below);

    const handler = (): void => rerenderTab(tab);
    scrollHandlers[tab] = handler;
    contents[tab].addEventListener('scroll', handler);
  }

  function rerenderTab(tab: TabId): void {
    const container = contents[tab];
    const { visible, aboveHeight, belowHeight } = renderWindow(
      container.scrollTop, container.clientHeight, rows[tab],
    );
    spacerAbove[tab]!.style.height = `${aboveHeight}px`;
    spacerBelow[tab]!.style.height = `${belowHeight}px`;

    const rendered = renderedEls[tab];
    const visibleSet = new Set(visible.map(r => r.id));

    // Remove rows that have scrolled out of the window
    for (const [id, el] of rendered) {
      if (!visibleSet.has(id)) {
        el.remove();
        rendered.delete(id);
      }
    }

    // Insert rows that have scrolled into the window
    for (const row of visible) {
      if (rendered.has(row.id)) continue;
      row.el.dataset['rowId'] = row.id;
      row.el.classList.add('reel-row');
      container.insertBefore(row.el, spacerBelow[tab]!);
      rendered.set(row.id, row.el);
    }
  }

  return {
    append(tab: TabId, row: RowData): void {
      const container = contents[tab];
      const wasAtBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - ROW_H;
      rows[tab].push(row);
      row.el.addEventListener('click', () => onSeek(row.sessionTime));
      rerenderTab(tab);
      if (wasAtBottom) container.scrollTop = container.scrollHeight;
    },

    clear(): void {
      for (const tab of ['network', 'console', 'events'] as TabId[]) {
        rows[tab].length = 0;
        for (const el of renderedEls[tab].values()) el.remove();
        renderedEls[tab].clear();
        spacerAbove[tab]!.style.height = '0px';
        spacerBelow[tab]!.style.height = '0px';
      }
    },

    destroy(): void {
      for (const tab of ['network', 'console', 'events', 'notes'] as TabId[]) {
        contents[tab].removeEventListener('scroll', scrollHandlers[tab]!);
      }
    },
  };
}
