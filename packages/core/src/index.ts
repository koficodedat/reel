export { createRecorder } from './recorder.js';
export type { Recorder, RecorderState, RecorderStats, UploadErrorEvent, LogEvent } from './recorder.js';
export type { UploadResult } from '@reel/session';
export { UploadError } from '@reel/session';
export { RecorderError } from './errors.js';
export type { RecorderErrorCode } from './errors.js';
export { ReelError } from './errors.js';
export type { ReelErrorCode } from './errors.js';
export type { SessionRecorderConfigInput, SessionRecorderConfig } from './config/types.js';
export { ts, at, ms } from './types/timestamps.js';
export type { Ts, At, Ms } from './types/timestamps.js';

export { encode, decode, decodeChunk } from './transport/codec.js';
export { openDB, readSessionChunks, listSessions, readChunk, getSession, getLastChunkIndex, setShareUrl, upsertSession, writeChunk, readCanvasBlobsByHashes } from './storage/idb.js';
export type { SessionHeader } from './storage/idb.js';
export type { RecordingEvent, FullSnapshotEvent, SerializedNode, FormState, NetworkRequestEvent, ConsoleEvent, ErrorEvent_, CustomEvent_, CanvasRecordingEvent, SerializedArg } from './recording/events.js';
