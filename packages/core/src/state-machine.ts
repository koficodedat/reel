import { RecorderError } from './errors.js';

export type RecorderState =
  | 'idle' | 'starting' | 'recording'
  | 'stopping' | 'stopped'
  | 'discarding' | 'discarded';

export const VALID_TRANSITIONS: Record<RecorderState, RecorderState[]> = {
  idle:       ['starting'],
  starting:   ['recording', 'stopped'],
  recording:  ['stopping', 'discarding'],
  stopping:   ['stopped'],
  stopped:    [],
  discarding: ['discarded'],
  discarded:  [],
};

export function assertTransition(from: RecorderState, to: RecorderState): void {
  if (!VALID_TRANSITIONS[from].includes(to)) {
    throw new RecorderError('invalid-transition', { from, to });
  }
}
