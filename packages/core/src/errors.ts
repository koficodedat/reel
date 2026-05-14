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
