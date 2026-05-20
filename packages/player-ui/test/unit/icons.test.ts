import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { injectSprite, icon } from '../../src/icons.js';

beforeEach(() => { document.body.innerHTML = ''; });
afterEach(() => { document.body.innerHTML = ''; });

describe('injectSprite', () => {
  it('inserts sprite SVG into the document exactly once even when called multiple times', () => {
    injectSprite();
    injectSprite();
    injectSprite();
    const sprites = document.querySelectorAll('#reel-sprite-root');
    expect(sprites).toHaveLength(1);
  });
});

describe('icon', () => {
  it('returns an SVG element with correct width and height', () => {
    const el = icon('reel-ic-play', 20);
    expect(el.tagName.toLowerCase()).toBe('svg');
    expect(el.getAttribute('width')).toBe('20');
    expect(el.getAttribute('height')).toBe('20');
  });

  it('sets aria-hidden on the svg element', () => {
    const el = icon('reel-ic-pause');
    expect(el.getAttribute('aria-hidden')).toBe('true');
  });

  it('appends a <use> child with the correct href', () => {
    const el = icon('reel-ic-play', 20);
    const use = el.querySelector('use');
    expect(use).not.toBeNull();
    expect(use?.getAttribute('href')).toBe('#reel-ic-play');
  });

  it('defaults size to 16 when omitted', () => {
    const el = icon('reel-ic-globe');
    expect(el.getAttribute('width')).toBe('16');
    expect(el.getAttribute('height')).toBe('16');
  });
});
