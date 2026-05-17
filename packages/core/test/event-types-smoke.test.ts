import { describe, it, expect } from 'vitest';
import type {
  NetworkRequestEvent, ConsoleEvent, ErrorEvent_, CustomEvent_, PointerEvent_,
} from '../src/recording/events.js';

describe('new event type shapes (compile-check)', () => {
  it('NetworkRequestEvent has required fields', () => {
    const e: NetworkRequestEvent = {
      type: 'network-request', method: 'GET', url: 'https://a.com', status: 200,
      ts: 100, durationMs: 42,
    };
    expect(e.type).toBe('network-request');
  });

  it('ConsoleEvent has required fields', () => {
    const e: ConsoleEvent = { type: 'console', level: 'log', args: ['hello'], ts: 200 };
    expect(e.type).toBe('console');
  });

  it('ErrorEvent_ has required fields', () => {
    const e: ErrorEvent_ = { type: 'error', kind: 'onerror', message: 'oops', ts: 300 };
    expect(e.type).toBe('error');
  });

  it('CustomEvent_ has required fields', () => {
    const e: CustomEvent_ = { type: 'custom', name: 'myEvent', ts: 400 };
    expect(e.type).toBe('custom');
  });

  it('PointerEvent_ has x and y fields', () => {
    const e: PointerEvent_ = {
      type: 'pointer', kind: 'pointerdown', targetNodeId: 1,
      x: 100, y: 200, retargeted: false, ts: 500,
    };
    expect(e.x).toBe(100);
  });
});
