export type RecorderErrorCode =
  | 'invalid-config'
  | 'invalid-transition'
  | 'invalid-state'
  | 'worker-init-timeout'
  | 'worker-stop-timeout'
  | 'worker-crash'
  | 'recorder-terminated';

export class RecorderError extends Error {
  constructor(
    public readonly code: RecorderErrorCode,
    public readonly detail?: Record<string, unknown>,
  ) {
    super(`RecorderError: ${code}`);
    this.name = 'RecorderError';
  }
}

export type ReelErrorCode =
  | 'session-not-found'
  | 'session-not-stopped'
  | 'upload-not-configured'
  | 'storage-unavailable';

export class ReelError extends Error {
  constructor(
    public readonly code: ReelErrorCode,
  ) {
    super(`ReelError: ${code}`);
    this.name = 'ReelError';
  }
}
