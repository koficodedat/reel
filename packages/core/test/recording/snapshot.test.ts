// packages/core/test/recording/snapshot.test.ts
import { describe, it, expect, afterEach } from 'vitest';
import { takeSnapshot, serializeNode } from '../../src/recording/snapshot.js';
import { nodeRegistry } from '../../src/recording/node-registry.js';
import type { FullSnapshotEvent } from '../../src/recording/events.js';

afterEach(() => {
  // Clean up any own-property adoptedStyleSheets set during adopted-sheet tests
  try { delete (document as unknown as Record<string, unknown>).adoptedStyleSheets; } catch { /* ignore */ }
});

// ─── Element tree ────────────────────────────────────────────────────────────

describe('takeSnapshot — basic element tree', () => {
  it('serializes root tagName, attributes, and childNodes', () => {
    const root = document.createElement('div');
    root.setAttribute('id', 'root');
    const child = document.createElement('p');
    root.appendChild(child);

    const event = takeSnapshot(root, []);

    expect(event.type).toBe('full-snapshot');
    expect(event.node.nodeType).toBe(1);
    expect(event.node.tagName).toBe('div');
    expect(event.node.attributes).toMatchObject({ id: 'root' });
    expect(event.node.childNodes).toHaveLength(1);
    expect(event.node.childNodes![0]!.tagName).toBe('p');
  });
});

// ─── Text nodes ──────────────────────────────────────────────────────────────

describe('takeSnapshot — text nodes', () => {
  it('captures a text node child as nodeType 3 with textContent', () => {
    const root = document.createElement('div');
    root.appendChild(document.createTextNode('hello'));

    const event = takeSnapshot(root, []);

    expect(event.node.childNodes).toHaveLength(1);
    const text = event.node.childNodes![0]!;
    expect(text.nodeType).toBe(3);
    expect(text.textContent).toBe('hello');
  });

  it('includes text nodes inside non-script, non-style elements by default', () => {
    const root = document.createElement('div');
    const p = document.createElement('p');
    p.appendChild(document.createTextNode('visible'));
    root.appendChild(p);

    const event = takeSnapshot(root, []);

    const pNode = event.node.childNodes![0]!;
    expect(pNode.childNodes).toHaveLength(1);
    expect(pNode.childNodes![0]!.textContent).toBe('visible');
  });

  it('skips text nodes inside <script>', () => {
    const root = document.createElement('div');
    const script = document.createElement('script');
    script.textContent = 'console.log(1)';
    root.appendChild(script);

    const event = takeSnapshot(root, []);

    // script element is replaced with a blocked placeholder that has no children
    expect(event.node.childNodes).toHaveLength(1);
    const placeholder = event.node.childNodes![0]!;
    expect(placeholder.blocked).toBe(true);
    expect(placeholder.childNodes).toBeUndefined();
  });

  it('includes text nodes inside <style>', () => {
    const root = document.createElement('div');
    const style = document.createElement('style');
    style.textContent = '.a { color: red }';
    root.appendChild(style);

    const event = takeSnapshot(root, []);

    const styleNode = event.node.childNodes?.find(n => n.tagName === 'style');
    expect(styleNode).toBeDefined();
    expect(styleNode!.childNodes).toHaveLength(1);
    expect(styleNode!.childNodes![0]!.textContent).toBe('.a { color: red }');
  });
});

// ─── Sanitization ─────────────────────────────────────────────────────────────

describe('takeSnapshot — sanitization', () => {
  it('replaces blockSelectors match with blocked placeholder, no children', () => {
    const root = document.createElement('div');
    const secret = document.createElement('div');
    secret.className = 'secret';
    secret.appendChild(document.createTextNode('sensitive'));
    root.appendChild(secret);

    const event = takeSnapshot(root, ['.secret']);

    expect(event.node.childNodes).toHaveLength(1);
    const placeholder = event.node.childNodes![0]!;
    expect(placeholder.blocked).toBe(true);
    expect(placeholder.childNodes).toBeUndefined();
  });

  it('omits <meta http-equiv="refresh"> entirely from the tree', () => {
    const root = document.createElement('div');
    const meta = document.createElement('meta');
    meta.setAttribute('http-equiv', 'refresh');
    meta.setAttribute('content', '0; url=https://evil.com');
    root.appendChild(meta);

    const event = takeSnapshot(root, []);

    expect(event.node.childNodes).toHaveLength(0);
  });

  it('replaces <script> element with blocked placeholder span, no children', () => {
    const root = document.createElement('div');
    const script = document.createElement('script');
    script.src = 'app.js';
    root.appendChild(script);

    const event = takeSnapshot(root, []);

    expect(event.node.childNodes).toHaveLength(1);
    const placeholder = event.node.childNodes![0]!;
    expect(placeholder.tagName).toBe('span');
    expect(placeholder.blocked).toBe(true);
    expect(placeholder.childNodes).toBeUndefined();
  });

  it('replaces <noscript> element with blocked placeholder span, no children', () => {
    const root = document.createElement('div');
    const noscript = document.createElement('noscript');
    noscript.textContent = 'Enable JavaScript';
    root.appendChild(noscript);

    const event = takeSnapshot(root, []);

    expect(event.node.childNodes).toHaveLength(1);
    const placeholder = event.node.childNodes![0]!;
    expect(placeholder.tagName).toBe('span');
    expect(placeholder.blocked).toBe(true);
    expect(placeholder.childNodes).toBeUndefined();
  });
});

// ─── Form state ──────────────────────────────────────────────────────────────

describe('takeSnapshot — form state', () => {
  it('captures liveValue for text input', () => {
    const root = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'hello';
    root.appendChild(input);

    const event = takeSnapshot(root, []);

    expect(event.node.childNodes![0]!.formState?.liveValue).toBe('hello');
  });

  it('captures liveChecked for checkbox', () => {
    const root = document.createElement('div');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    root.appendChild(checkbox);

    const event = takeSnapshot(root, []);

    expect(event.node.childNodes![0]!.formState?.liveChecked).toBe(true);
  });

  it('captures liveSelectedIndex for select', () => {
    const root = document.createElement('div');
    const select = document.createElement('select');
    select.appendChild(document.createElement('option'));
    select.appendChild(document.createElement('option'));
    select.selectedIndex = 1;
    root.appendChild(select);

    const event = takeSnapshot(root, []);

    expect(event.node.childNodes![0]!.formState?.liveSelectedIndex).toBe(1);
  });
});

// ─── Node ID consistency ──────────────────────────────────────────────────────

describe('takeSnapshot — nodeId consistency', () => {
  it('nodeId in serialized output matches nodeRegistry.getId after snapshot', () => {
    const root = document.createElement('div');
    const child = document.createElement('span');
    root.appendChild(child);

    const event = takeSnapshot(root, []);

    const childNode = event.node.childNodes![0]!;
    expect(childNode.nodeId).toBe(nodeRegistry.getId(child));
  });

  it('blocked placeholder carries the original node ID, not a new registry entry', () => {
    const root = document.createElement('div');
    const script = document.createElement('script');
    root.appendChild(script);

    const event = takeSnapshot(root, []);

    const placeholder = event.node.childNodes![0]!;
    expect(placeholder.nodeId).toBe(nodeRegistry.getId(script));
  });
});

// ─── Adopted stylesheets ──────────────────────────────────────────────────────

describe('takeSnapshot — adoptedSheets', () => {
  it('captures cssText from document.adoptedStyleSheets', () => {
    const sheet = new CSSStyleSheet();
    sheet.insertRule('.test { color: red }', 0);
    (document as unknown as Record<string, unknown>).adoptedStyleSheets = [sheet];

    const root = document.createElement('div');
    const event = takeSnapshot(root, []);

    expect(event.adoptedSheets).toHaveLength(1);
    expect(event.adoptedSheets[0]).toContain('.test');
  });

  it('produces empty string for a cross-origin sheet that throws on cssRules, no throw', () => {
    const badSheet = {
      get cssRules(): CSSRuleList { throw new DOMException('SecurityError'); },
    } as unknown as CSSStyleSheet;
    (document as unknown as Record<string, unknown>).adoptedStyleSheets = [badSheet];

    const root = document.createElement('div');
    let event: FullSnapshotEvent | undefined;
    expect(() => { event = takeSnapshot(root, []); }).not.toThrow();
    expect(event!.adoptedSheets).toHaveLength(1);
    expect(event!.adoptedSheets[0]).toBe('');
  });

  it('returns empty adoptedSheets when adoptedStyleSheets is not supported', () => {
    // document.adoptedStyleSheets own-property not set → reads undefined → caught by outer try
    const root = document.createElement('div');
    const event = takeSnapshot(root, []);
    expect(event.adoptedSheets).toHaveLength(0);
  });
});

// ─── Viewport and scroll ─────────────────────────────────────────────────────

describe('takeSnapshot — viewport and scroll', () => {
  it('scrollX, scrollY, viewportWidth, viewportHeight are all numbers', () => {
    const root = document.createElement('div');
    const event = takeSnapshot(root, []);

    expect(Number.isFinite(event.scrollX)).toBe(true);
    expect(Number.isFinite(event.scrollY)).toBe(true);
    expect(Number.isFinite(event.viewportWidth)).toBe(true);
    expect(Number.isFinite(event.viewportHeight)).toBe(true);
  });
});

// ─── Form state masking ───────────────────────────────────────────────────────

describe('takeSnapshot — form state masking', () => {
  it('masks text input liveValue to *** when maskInputs: true', () => {
    const root = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'secret';
    root.appendChild(input);

    const event = takeSnapshot(root, [], true, []);

    expect(event.node.childNodes![0]!.formState?.liveValue).toBe('***');
  });

  it('does not mask text input liveValue when maskInputs: false (default)', () => {
    const root = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'visible';
    root.appendChild(input);

    const event = takeSnapshot(root, []);

    expect(event.node.childNodes![0]!.formState?.liveValue).toBe('visible');
  });

  it('always masks password input liveValue regardless of maskInputs', () => {
    const root = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'password';
    input.value = 'hunter2';
    root.appendChild(input);

    const event = takeSnapshot(root, [], false, []);

    expect(event.node.childNodes![0]!.formState?.liveValue).toBe('***');
  });

  it('masks liveValue for element matching maskSelectors even when maskInputs: false', () => {
    const root = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'hidden';
    input.setAttribute('data-private', '');
    root.appendChild(input);

    const event = takeSnapshot(root, [], false, ['[data-private]']);

    expect(event.node.childNodes![0]!.formState?.liveValue).toBe('***');
  });

  it('does not mask liveChecked for checkbox when maskInputs: true', () => {
    const root = document.createElement('div');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    root.appendChild(cb);

    const event = takeSnapshot(root, [], true, []);

    expect(event.node.childNodes![0]!.formState?.liveChecked).toBe(true);
  });

  it('does not mask liveSelectedIndex for select when maskInputs: true', () => {
    const root = document.createElement('div');
    const select = document.createElement('select');
    select.appendChild(document.createElement('option'));
    select.appendChild(document.createElement('option'));
    select.selectedIndex = 1;
    root.appendChild(select);

    const event = takeSnapshot(root, [], true, []);

    expect(event.node.childNodes![0]!.formState?.liveSelectedIndex).toBe(1);
  });

  it('ignores invalid CSS selectors in maskSelectors and still applies valid ones', () => {
    const root = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'hidden';
    input.setAttribute('data-private', '');
    root.appendChild(input);

    const event = takeSnapshot(root, [], false, [':bogus(', '[data-private]']);

    expect(event.node.childNodes![0]!.formState?.liveValue).toBe('***');
  });

  it('masks textarea liveValue when maskInputs: true', () => {
    const root = document.createElement('div');
    const ta = document.createElement('textarea');
    ta.value = 'private note';
    root.appendChild(ta);

    const event = takeSnapshot(root, [], true, []);

    expect(event.node.childNodes![0]!.formState?.liveValue).toBe('***');
  });
});

describe('serializeNode export', () => {
  it('is exported from snapshot.ts', () => {
    expect(typeof serializeNode).toBe('function');
  });
});

describe('takeSnapshot — open shadow roots', () => {
  it('serializes open shadow root as nodeType 11 container on host element', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: 'open' });
    sr.appendChild(document.createElement('span'));

    const snap = takeSnapshot(host, []);
    expect(snap.node.shadowRoot).toBeDefined();
    expect(snap.node.shadowRoot!.nodeType).toBe(11);
    expect(snap.node.shadowRoot!.childNodes).toHaveLength(1);
    expect(snap.node.shadowRoot!.childNodes![0]!.tagName).toBe('span');

    document.body.removeChild(host);
  });

  it('assigns a nodeId to the shadow root container from the registry', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    host.attachShadow({ mode: 'open' });

    const snap = takeSnapshot(host, []);
    expect(typeof snap.node.shadowRoot!.nodeId).toBe('number');
    expect(snap.node.shadowRoot!.nodeId).toBeGreaterThan(0);

    document.body.removeChild(host);
  });

  it('omits shadowRoot field when element has no shadow root', () => {
    const host = document.createElement('div');
    const snap = takeSnapshot(host, []);
    expect(snap.node.shadowRoot).toBeUndefined();
  });

  it('includes adoptedSheets on shadowRoot when shadow root has adoptedStyleSheets', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: 'open' });

    const sheet = new CSSStyleSheet();
    sheet.insertRule('.shadow { color: blue }', 0);
    (sr as unknown as Record<string, unknown>).adoptedStyleSheets = [sheet];

    const snap = takeSnapshot(host, []);
    expect(snap.node.shadowRoot!.adoptedSheets).toHaveLength(1);
    expect(snap.node.shadowRoot!.adoptedSheets![0]).toContain('.shadow');

    document.body.removeChild(host);
  });
});
