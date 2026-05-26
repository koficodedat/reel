export const MAGIC = new Uint8Array([0x53, 0x52, 0x45, 0x43]);
export const FORMAT_VERSION = 0x01;

export type ReelHeader = {
  sessionId: string; // UTF-8 bytes via TextEncoder; must not be empty; max 255 bytes
  startedAt: number; // ms epoch; must be <= stoppedAt
  stoppedAt: number; // ms epoch; required
  url:       string; // UTF-8 bytes via TextEncoder; must not be empty; max 65535 bytes
};

export type SessionData = {
  sessionId: string;
  startedAt: number;
  stoppedAt: number;
  url:       string;
  chunks:    Uint8Array[]; // raw encoded event bytes from IDB — NOT parsed event objects
};

export type ReelFormatError = Error & {
  code:     'invalid-magic' | 'unsupported-version' | 'corrupt-data';
  version?: number; // present when code === 'unsupported-version'
};

export function assembleReelFile(header: ReelHeader, chunks: Uint8Array[]): Uint8Array {
  // TODO: canvas blob pixel data (canvas_blobs IDB store) is not yet included in the assembled
  // reel file. Canvas event log entries reference blobs by hash, but the pixel bytes themselves
  // are omitted. Full canvas replay from an exported file is not yet supported.
  const enc = new TextEncoder();
  const sessionIdBytes = enc.encode(header.sessionId);
  const urlBytes = enc.encode(header.url);

  if (sessionIdBytes.byteLength === 0) throw new Error('session-id-empty');
  if (sessionIdBytes.byteLength > 255) throw new Error('session-id-too-long');
  if (urlBytes.byteLength === 0) throw new Error('url-empty');
  if (urlBytes.byteLength > 65535) throw new Error('url-too-long');
  if (header.stoppedAt < header.startedAt) throw new Error('invalid-timestamps');

  // Header layout:
  // 4 (magic) + 1 (version) + 1 (sessionIdLength) + N (sessionId)
  // + 8 (startedAt) + 8 (stoppedAt) + 2 (urlLength) + M (url) + 4 (chunkCount)
  const headerSize =
    4 + 1 + 1 + sessionIdBytes.byteLength + 8 + 8 + 2 + urlBytes.byteLength + 4;
  const chunksSize = chunks.reduce((acc, c) => acc + 4 + c.byteLength, 0);

  const output = new Uint8Array(headerSize + chunksSize);
  const view = new DataView(output.buffer);
  let offset = 0;

  output.set(MAGIC, offset); offset += 4;
  view.setUint8(offset, FORMAT_VERSION); offset += 1;
  view.setUint8(offset, sessionIdBytes.byteLength); offset += 1;
  output.set(sessionIdBytes, offset); offset += sessionIdBytes.byteLength;
  view.setBigInt64(offset, BigInt(header.startedAt)); offset += 8;
  view.setBigInt64(offset, BigInt(header.stoppedAt)); offset += 8;
  view.setUint16(offset, urlBytes.byteLength); offset += 2;
  output.set(urlBytes, offset); offset += urlBytes.byteLength;
  view.setUint32(offset, chunks.length); offset += 4;

  for (const chunk of chunks) {
    view.setUint32(offset, chunk.byteLength); offset += 4;
    output.set(chunk, offset); offset += chunk.byteLength;
  }

  return output;
}
