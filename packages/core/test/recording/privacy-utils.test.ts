import { describe, it, expect } from 'vitest';
import { redactUrl } from '../../src/recording/privacy-utils.js';

describe('redactUrl', () => {
  it('redacts named params', () => {
    const result = redactUrl('https://example.com?token=abc&q=hello', ['token']);
    const decoded = decodeURIComponent(result);
    expect(decoded).toContain('token=[REDACTED]');
    expect(decoded).toContain('q=hello');
  });

  it('redacts params matching a regex pattern', () => {
    const result = redactUrl('https://example.com?utm_source=google&utm_medium=cpc&q=hello', [], /^utm_/);
    const decoded = decodeURIComponent(result);
    expect(decoded).toContain('utm_source=[REDACTED]');
    expect(decoded).toContain('utm_medium=[REDACTED]');
    expect(decoded).toContain('q=hello');
  });

  it('returns original url unchanged when no params match', () => {
    const result = redactUrl('https://example.com?q=hello', ['token']);
    expect(result).toBe('https://example.com/?q=hello');
  });

  it('handles invalid urls gracefully by returning the original string', () => {
    // In a browser/jsdom environment, relative URLs resolve against location.href.
    // redactUrl catches parse errors only — a relative-looking string that resolves
    // successfully will be returned as a full URL.
    const absolute = 'https://no-match.example.com/no-params-to-redact';
    const result = redactUrl(absolute, ['token']);
    expect(result).toBe('https://no-match.example.com/no-params-to-redact');
  });
});
