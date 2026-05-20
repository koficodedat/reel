import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderWindow, buildTabViews, ROW_H, OVERSCAN } from '../../src/events/tab-views.js';
import type { RowData, TabId } from '../../src/events/tab-views.js';

afterEach(() => { document.body.innerHTML = ''; });

function makeRow(id: string, sessionTime = 0): RowData {
  const el = document.createElement('div');
  return { id, sessionTime, el };
}

function makeTabViews(onSeek = vi.fn()) {
  const contents: Record<TabId, HTMLElement> = {
    network: document.createElement('div'),
    console: document.createElement('div'),
    events: document.createElement('div'),
    notes: document.createElement('div'),
  };
  for (const el of Object.values(contents)) document.body.appendChild(el);
  const handle = buildTabViews(contents, onSeek);
  return { contents, handle, onSeek };
}

describe('renderWindow', () => {
  const rows: RowData[] = Array.from({ length: 100 }, (_, i) => makeRow(`r${i}`, i * 100));

  it('returns empty for NaN scrollTop', () => {
    expect(renderWindow(NaN, 400, rows).visible).toHaveLength(0);
  });

  it('returns empty for empty rows', () => {
    expect(renderWindow(0, 400, []).visible).toHaveLength(0);
  });

  it('includes OVERSCAN rows beyond viewport', () => {
    const r = renderWindow(0, ROW_H * 5, rows);
    expect(r.visible.length).toBe(5 + OVERSCAN);
  });

  it('computes above/below spacer heights', () => {
    const r = renderWindow(ROW_H * 10, ROW_H * 5, rows);
    const start = Math.max(0, 10 - OVERSCAN);
    expect(r.aboveHeight).toBe(start * ROW_H);
  });
});

describe('buildTabViews', () => {
  it('append adds row element to container', () => {
    const { contents, handle } = makeTabViews();
    handle.append('network', makeRow('r1'));
    expect(contents.network.querySelectorAll('.reel-row')).toHaveLength(1);
  });

  it('clear removes rows from network/console/events but not notes', () => {
    const { contents, handle } = makeTabViews();
    handle.append('network', makeRow('n1'));
    handle.append('notes', makeRow('note1'));
    handle.clear();
    expect(contents.network.querySelectorAll('.reel-row')).toHaveLength(0);
    expect(contents.notes.querySelectorAll('.reel-row')).toHaveLength(1);
  });

  it('row click calls onSeek with sessionTime', () => {
    const { contents, handle, onSeek } = makeTabViews();
    handle.append('events', makeRow('e1', 5000));
    (contents.events.querySelector('.reel-row') as HTMLElement).click();
    expect(onSeek).toHaveBeenCalledWith(5000);
  });
});
