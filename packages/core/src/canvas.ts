import { createRecorder as _create } from './recorder.js';
import type { SessionRecorderConfigInput, Recorder, RecorderStats } from './index.js';

export function createRecorder(config: Omit<SessionRecorderConfigInput, 'mode'>): Recorder {
  return _create({ ...config, mode: 'standard' });
}
export type { Recorder, RecorderStats };
