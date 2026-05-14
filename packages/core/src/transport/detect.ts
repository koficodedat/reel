export type Transport = 'sab' | 'message-channel';

export function resolveTransport(): Transport {
  try {
    new SharedArrayBuffer(1);
    return 'sab';
  } catch {
    return 'message-channel';
  }
}
