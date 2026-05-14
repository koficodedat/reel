import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CSSObserver } from '../../src/recording/css-observer.js';
import { globalDispatchers } from '../../src/dispatcher.js';
import type { Dispatcher } from '../../src/dispatcher.js';
import type { RecordingEvent } from '../../src/recording/events.js';

let cssObserver: CSSObserver;
let dispatcher: Dispatcher;
let events: RecordingEvent[];

beforeEach(() => {
  events = [];
  dispatcher = { active: true, record: (e) => events.push(e) };
  globalDispatchers.add(dispatcher);
  cssObserver = new CSSObserver();
  cssObserver.install();
});

afterEach(() => {
  cssObserver.restore();
  globalDispatchers.delete(dispatcher);
  // Remove any own-property adoptedStyleSheets that a test may have set when no accessor was active,
  // and clear the backing store so the synthetic accessor starts clean for the next test.
  try { delete (document as unknown as Record<string, unknown>).adoptedStyleSheets; } catch { /* ignore */ }
  try { delete (document as unknown as Record<string, unknown>).__reel_adoptedStyleSheets__; } catch { /* ignore */ }
});

describe('CSSObserver — wrapDocumentStyleSheets', () => {
  it('wraps sheets already in document.styleSheets at install time', () => {
    const style = document.createElement('style');
    style.textContent = '.a {}';
    document.head.appendChild(style);
    // reinstall so wrapDocumentStyleSheets picks up the style
    cssObserver.restore();
    cssObserver = new CSSObserver();
    cssObserver.install();
    const sheet = style.sheet!;
    sheet.insertRule('.b { color: red }', 0);
    expect(events.some(e => e.type === 'css-insert')).toBe(true);
    document.head.removeChild(style);
  });
});

describe('CSSObserver — insertRule / deleteRule', () => {
  it('emits css-insert with the actual insertion index (return value)', () => {
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [sheet];
    const idx = sheet.insertRule('.x { color: red }', 0);
    const ev = events.find(e => e.type === 'css-insert');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-insert') {
      expect(ev.rule).toBe('.x { color: red }');
      expect(ev.index).toBe(idx);
    }
  });

  it('emits css-delete', () => {
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [sheet];
    sheet.insertRule('.x { color: red }', 0);
    events.length = 0;
    sheet.deleteRule(0);
    const ev = events.find(e => e.type === 'css-delete');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-delete') expect(ev.index).toBe(0);
  });
});

describe('CSSObserver — double-wrap guard', () => {
  it('insertRule fires only one event when sheet is in both adoptedStyleSheets and styleSheets', () => {
    // install wraps existing styleSheets; adoptedStyleSheets setter also wraps
    const style = document.createElement('style');
    document.head.appendChild(style);
    cssObserver.restore();
    cssObserver = new CSSObserver();
    cssObserver.install();
    // Now manually trigger adoptedStyleSheets set with the same sheet — guard must stop double-wrap
    const sheet = style.sheet!;
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    events.length = 0;
    sheet.insertRule('.z {}', 0);
    expect(events.filter(e => e.type === 'css-insert')).toHaveLength(1);
    document.head.removeChild(style);
  });
});

describe('CSSObserver — adoptedStyleSheets proxy', () => {
  it('wraps sheets set via adoptedStyleSheets and emits css-insert on insertRule', () => {
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [sheet];
    sheet.insertRule('.test { color: blue }', 0);
    expect(events.some(e => e.type === 'css-insert')).toBe(true);
  });

  it('after restore(), setting adoptedStyleSheets produces no events', () => {
    cssObserver.restore();
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [sheet];
    sheet.insertRule('.x {}', 0);
    expect(events.filter(e => e.type === 'css-insert')).toHaveLength(0);
  });
});

describe('CSSObserver — replaceSync', () => {
  it('emits css-replace when replaceSync is called on a wrapped sheet', () => {
    const sheet = new CSSStyleSheet();
    // JSDOM 24 does not implement replaceSync. Polyfill must be added before
    // document.adoptedStyleSheets = [sheet] so wrapCSSStyleSheet reads it at wrap time.
    if (!(sheet as unknown as Record<string, unknown>).replaceSync) {
      (sheet as unknown as { replaceSync(text: string): void }).replaceSync = () => {};
    }
    document.adoptedStyleSheets = [sheet]; // triggers wrapCSSStyleSheet
    (sheet as unknown as { replaceSync(text: string): void }).replaceSync('.a { color: red }');
    const ev = events.find(e => e.type === 'css-replace');
    expect(ev).toBeDefined();
    if (ev?.type === 'css-replace') expect(ev.text).toBe('.a { color: red }');
  });
});

describe('CSSObserver — handleSheetAdded', () => {
  it('wraps a <style> sheet and emits css-insert on subsequent insertRule', () => {
    const style = document.createElement('style');
    document.head.appendChild(style);
    cssObserver.handleSheetAdded(style);
    style.sheet!.insertRule('.a {}', 0);
    expect(events.some(e => e.type === 'css-insert')).toBe(true);
    document.head.removeChild(style);
  });
});
