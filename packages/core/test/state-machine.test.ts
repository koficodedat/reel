import { describe, it, expect } from 'vitest';
import { VALID_TRANSITIONS, assertTransition } from '../src/state-machine.js';
import { RecorderError } from '../src/errors.js';

describe('VALID_TRANSITIONS', () => {
  it('terminal states have empty arrays', () => {
    expect(VALID_TRANSITIONS['stopped']).toEqual([]);
    expect(VALID_TRANSITIONS['discarded']).toEqual([]);
  });
});

describe('assertTransition', () => {
  it('does not throw for every valid transition', () => {
    expect(() => assertTransition('idle', 'starting')).not.toThrow();
    expect(() => assertTransition('starting', 'recording')).not.toThrow();
    expect(() => assertTransition('starting', 'stopped')).not.toThrow();
    expect(() => assertTransition('recording', 'stopping')).not.toThrow();
    expect(() => assertTransition('recording', 'discarding')).not.toThrow();
    expect(() => assertTransition('stopping', 'stopped')).not.toThrow();
    expect(() => assertTransition('discarding', 'discarded')).not.toThrow();
  });

  it('throws RecorderError invalid-transition for invalid transition', () => {
    let err: unknown;
    try { assertTransition('idle', 'recording'); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(RecorderError);
    expect((err as RecorderError).code).toBe('invalid-transition');
    expect((err as RecorderError).detail).toMatchObject({ from: 'idle', to: 'recording' });
  });

  it('throws for every transition not in the table', () => {
    expect(() => assertTransition('stopped', 'idle')).toThrow(RecorderError);
    expect(() => assertTransition('discarded', 'idle')).toThrow(RecorderError);
    expect(() => assertTransition('recording', 'idle')).toThrow(RecorderError);
  });
});
