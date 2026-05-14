export { createRecorder } from './recorder.js';
export type { Recorder, RecorderState, RecorderStats } from './recorder.js';
export type { SessionRecorderConfigInput } from './config/types.js';
export { resolveTransport } from './transport/detect.js';
export type { Transport } from './transport/detect.js';
export { encodeEvent } from './worker/serializer.js';
