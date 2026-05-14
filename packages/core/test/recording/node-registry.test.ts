import { describe, it, expect } from 'vitest';
import { NodeRegistry, sanitizeAttribute, sanitizeSvgTree, sanitizeNode, serializeFormState } from '../../src/recording/node-registry.js';

describe('NodeRegistry', () => {
  it('getId assigns a new ID on first call and returns the same ID on repeat calls', () => {
    const reg = new NodeRegistry();
    const div = document.createElement('div');
    const id1 = reg.getId(div);
    const id2 = reg.getId(div);
    expect(typeof id1).toBe('number');
    expect(id1).toBe(id2);
  });

  it('different nodes get different IDs', () => {
    const reg = new NodeRegistry();
    const a = document.createElement('div');
    const b = document.createElement('span');
    expect(reg.getId(a)).not.toBe(reg.getId(b));
  });

  it('has() returns false before getId, true after', () => {
    const reg = new NodeRegistry();
    const el = document.createElement('p');
    expect(reg.has(el)).toBe(false);
    reg.getId(el);
    expect(reg.has(el)).toBe(true);
  });
});

describe('sanitizeAttribute', () => {
  it('drops event handler attributes (onclick, onmouseover, etc.)', () => {
    expect(sanitizeAttribute('onclick', 'alert(1)')).toBeNull();
    expect(sanitizeAttribute('onmouseover', 'x()')).toBeNull();
    expect(sanitizeAttribute('ONCLICK', 'x')).toBeNull();
  });

  it('neutralizes javascript: in URL attributes to #', () => {
    expect(sanitizeAttribute('href', 'javascript:void(0)')).toEqual({ name: 'href', value: '#' });
    expect(sanitizeAttribute('src', '  javascript:alert(1)')).toEqual({ name: 'src', value: '#' });
    expect(sanitizeAttribute('action', 'JAVASCRIPT:x')).toEqual({ name: 'action', value: '#' });
  });

  it('neutralizes data:text/html in URL attributes to #', () => {
    expect(sanitizeAttribute('href', 'data:text/html,<script>x</script>')).toEqual({ name: 'href', value: '#' });
  });

  it('passes clean attributes unchanged', () => {
    expect(sanitizeAttribute('class', 'foo')).toEqual({ name: 'class', value: 'foo' });
    expect(sanitizeAttribute('href', 'https://example.com')).toEqual({ name: 'href', value: 'https://example.com' });
    expect(sanitizeAttribute('data-x', 'value')).toEqual({ name: 'data-x', value: 'value' });
  });
});

describe('sanitizeSvgTree', () => {
  it('removes <script> descendants', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
    script.textContent = 'alert(1)';
    svg.appendChild(script);
    sanitizeSvgTree(svg);
    expect(svg.querySelector('script')).toBeNull();
  });

  it('neutralizes xlink:href javascript: attributes', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('xlink:href', 'javascript:alert(1)');
    svg.appendChild(use);
    sanitizeSvgTree(svg);
    expect(use.getAttribute('xlink:href')).toBe('#');
  });

  it('neutralizes href javascript: attributes', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const a = document.createElementNS('http://www.w3.org/2000/svg', 'a');
    a.setAttribute('href', 'javascript:void(0)');
    svg.appendChild(a);
    sanitizeSvgTree(svg);
    expect(a.getAttribute('href')).toBe('#');
  });
});

describe('sanitizeNode', () => {
  it('returns a placeholder span for <script>', () => {
    const script = document.createElement('script');
    script.textContent = 'alert(1)';
    const result = sanitizeNode(script, []);
    expect(result).not.toBeNull();
    expect(result).not.toBe(script);
    expect((result as Element).getAttribute('data-sr-placeholder')).toBe('script');
  });

  it('returns a placeholder span for <noscript>', () => {
    const noscript = document.createElement('noscript');
    const result = sanitizeNode(noscript, []);
    expect(result).not.toBeNull();
    expect((result as Element).getAttribute('data-sr-placeholder')).toBe('script');
  });

  it('returns null for <meta http-equiv="refresh">', () => {
    const meta = document.createElement('meta');
    meta.setAttribute('http-equiv', 'refresh');
    expect(sanitizeNode(meta, [])).toBeNull();
  });

  it('returns a blocked placeholder for elements matching blockSelectors', () => {
    const div = document.createElement('div');
    div.className = 'secret';
    const result = sanitizeNode(div, ['.secret']);
    expect(result).not.toBeNull();
    expect(result).not.toBe(div);
    expect((result as Element).hasAttribute('data-sr-blocked')).toBe(true);
    expect((result as Element).getAttribute('data-sr-original-tag')).toBe('div');
  });

  it('returns the original element after stripping bad attributes', () => {
    const div = document.createElement('div');
    div.setAttribute('onclick', 'x()');
    div.setAttribute('class', 'ok');
    const result = sanitizeNode(div, []);
    expect(result).toBe(div);
    expect(div.hasAttribute('onclick')).toBe(false);
    expect(div.getAttribute('class')).toBe('ok');
  });

  it('skips invalid blockSelectors without throwing', () => {
    const div = document.createElement('div');
    expect(() => sanitizeNode(div, [':::invalid'])).not.toThrow();
  });

  it('neutralizes javascript: href to # in the live DOM', () => {
    const a = document.createElement('a');
    a.setAttribute('href', 'javascript:void(0)');
    a.setAttribute('class', 'link');
    const result = sanitizeNode(a, []);
    expect(result).toBe(a);
    expect(a.getAttribute('href')).toBe('#');     // neutralized, not dropped
    expect(a.getAttribute('class')).toBe('link'); // unaffected
  });
});

describe('serializeFormState', () => {
  it('returns liveValue for text input', () => {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'hello';
    expect(serializeFormState(input)).toEqual({ liveValue: 'hello' });
  });

  it('returns liveChecked for checkbox', () => {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    expect(serializeFormState(cb)).toEqual({ liveChecked: true });
  });

  it('returns liveSelectedIndex for select', () => {
    const sel = document.createElement('select');
    const opt = document.createElement('option');
    sel.appendChild(opt);
    sel.selectedIndex = 0;
    expect(serializeFormState(sel)).toEqual({ liveSelectedIndex: 0 });
  });

  it('returns liveValue for textarea', () => {
    const ta = document.createElement('textarea');
    ta.value = 'text';
    expect(serializeFormState(ta)).toEqual({ liveValue: 'text' });
  });

  it('returns null for non-form elements', () => {
    expect(serializeFormState(document.createElement('div'))).toBeNull();
  });
});
