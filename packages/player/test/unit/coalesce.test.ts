import { describe, it, expect } from 'vitest';
import { CoalesceBuffer, applyCoalesceOrder } from '../../src/coalesce.js';
import type { RecordingEvent } from '@reel/core';

describe('CoalesceBuffer', () => {
  it('structural events are kept in stream order', () => {
    const buf = new CoalesceBuffer();
    const e1: RecordingEvent = { type: 'node-removed', nodeId: 1 };
    const e2: RecordingEvent = { type: 'attr-change', nodeId: 2, name: 'id', value: 'x', ts: 100 };
    buf.push(e1);
    buf.push(e2);
    expect(applyCoalesceOrder(buf)).toEqual([e1, e2]);
  });

  it('input on same targetNodeId — only last survives', () => {
    const buf = new CoalesceBuffer();
    const e1: RecordingEvent = { type: 'input', targetNodeId: 5, value: 'a', ts: 100 };
    const e2: RecordingEvent = { type: 'input', targetNodeId: 5, value: 'ab', ts: 200 };
    buf.push(e1);
    buf.push(e2);
    const out = applyCoalesceOrder(buf);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(e2);
  });

  it('input on different targetNodeIds — both survive', () => {
    const buf = new CoalesceBuffer();
    const e1: RecordingEvent = { type: 'input', targetNodeId: 1, value: 'a', ts: 100 };
    const e2: RecordingEvent = { type: 'input', targetNodeId: 2, value: 'b', ts: 200 };
    buf.push(e1);
    buf.push(e2);
    expect(applyCoalesceOrder(buf)).toHaveLength(2);
  });

  it('scroll on same target — last x/y survives', () => {
    const buf = new CoalesceBuffer();
    buf.push({ type: 'scroll', targetNodeId: 3, x: 0, y: 0, ts: 100 });
    const last: RecordingEvent = { type: 'scroll', targetNodeId: 3, x: 100, y: 200, ts: 200 };
    buf.push(last);
    expect(applyCoalesceOrder(buf)).toEqual([last]);
  });

  it('resize — only last dimensions survive', () => {
    const buf = new CoalesceBuffer();
    buf.push({ type: 'resize', width: 800, height: 600, ts: 100 });
    const last: RecordingEvent = { type: 'resize', width: 1920, height: 1080, ts: 200 };
    buf.push(last);
    expect(applyCoalesceOrder(buf)).toEqual([last]);
  });

  it('css-replace on same sheetId — last text survives', () => {
    const buf = new CoalesceBuffer();
    buf.push({ type: 'css-replace', sheetId: 2, text: 'a {}', ts: 100 });
    const last: RecordingEvent = { type: 'css-replace', sheetId: 2, text: 'b {}', ts: 200 };
    buf.push(last);
    expect(applyCoalesceOrder(buf)).toEqual([last]);
  });

  it('css-replace on different sheetIds — both survive', () => {
    const buf = new CoalesceBuffer();
    buf.push({ type: 'css-replace', sheetId: 1, text: 'a {}', ts: 100 });
    buf.push({ type: 'css-replace', sheetId: 2, text: 'b {}', ts: 200 });
    expect(applyCoalesceOrder(buf)).toHaveLength(2);
  });

  it('output order: structural events before coalesced bucket values', () => {
    const buf = new CoalesceBuffer();
    const scroll: RecordingEvent = { type: 'scroll', targetNodeId: 1, x: 0, y: 100, ts: 300 };
    const nav: RecordingEvent = { type: 'navigation', url: 'https://x.com', method: 'push', ts: 100 };
    buf.push(scroll);
    buf.push(nav);
    const out = applyCoalesceOrder(buf);
    expect(out.indexOf(nav)).toBeLessThan(out.indexOf(scroll));
  });

  it('no-op events (pointer, keyboard, focus, visibility, etc.) are kept as structural', () => {
    const buf = new CoalesceBuffer();
    const ptr: RecordingEvent = { type: 'pointer', kind: 'pointermove', targetNodeId: 1, x: 0, y: 0, retargeted: false, ts: 100 };
    const vis: RecordingEvent = { type: 'visibility', hidden: true, ts: 200 };
    buf.push(ptr);
    buf.push(vis);
    expect(applyCoalesceOrder(buf)).toEqual([ptr, vis]);
  });

  it('reset() clears all state', () => {
    const buf = new CoalesceBuffer();
    buf.push({ type: 'resize', width: 800, height: 600, ts: 100 });
    buf.reset();
    expect(applyCoalesceOrder(buf)).toEqual([]);
  });
});
