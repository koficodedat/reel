import { MAGIC, FORMAT_VERSION } from './format.js';
import type { SessionData, ReelFormatError } from './format.js';

function makeFormatError(
  code: ReelFormatError['code'],
  message: string,
  version?: number,
): ReelFormatError {
  const err = new Error(message) as ReelFormatError;
  err.code = code;
  if (version !== undefined) err.version = version;
  return err;
}

export function decodeReelFile(data: Uint8Array | ArrayBuffer): SessionData {
  const buf = data instanceof ArrayBuffer ? new Uint8Array(data) : data;

  if (buf.byteLength < 4) {
    throw makeFormatError('invalid-magic', 'Buffer too short to contain magic bytes');
  }

  for (let i = 0; i < 4; i++) {
    if (buf[i] !== MAGIC[i]) {
      throw makeFormatError('invalid-magic', 'Invalid magic bytes — not a .reel file');
    }
  }

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 4;

  if (offset + 1 > buf.byteLength) throw makeFormatError('corrupt-data', 'Truncated at format_version');
  const version = view.getUint8(offset); offset += 1;
  if (version !== FORMAT_VERSION) {
    throw makeFormatError('unsupported-version', `Unsupported format version: ${version}`, version);
  }

  if (offset + 1 > buf.byteLength) throw makeFormatError('corrupt-data', 'Truncated at sessionIdLength');
  const sessionIdLength = view.getUint8(offset); offset += 1;
  if (offset + sessionIdLength > buf.byteLength) {
    throw makeFormatError('corrupt-data', 'sessionIdLength exceeds buffer');
  }
  const dec = new TextDecoder();
  const sessionId = dec.decode(buf.subarray(offset, offset + sessionIdLength)); offset += sessionIdLength;

  if (offset + 16 > buf.byteLength) throw makeFormatError('corrupt-data', 'Truncated at timestamps');
  const startedAt = Number(view.getBigInt64(offset)); offset += 8;
  const stoppedAt = Number(view.getBigInt64(offset)); offset += 8;

  if (offset + 2 > buf.byteLength) throw makeFormatError('corrupt-data', 'Truncated at urlLength');
  const urlLength = view.getUint16(offset); offset += 2;
  if (offset + urlLength > buf.byteLength) {
    throw makeFormatError('corrupt-data', 'urlLength exceeds buffer');
  }
  const url = dec.decode(buf.subarray(offset, offset + urlLength)); offset += urlLength;

  if (offset + 4 > buf.byteLength) throw makeFormatError('corrupt-data', 'Truncated at chunkCount');
  const chunkCount = view.getUint32(offset); offset += 4;

  const chunks: Uint8Array[] = [];
  for (let i = 0; i < chunkCount; i++) {
    if (offset + 4 > buf.byteLength) {
      throw makeFormatError('corrupt-data', `Truncated at chunk ${i} length`);
    }
    const chunkLength = view.getUint32(offset); offset += 4;
    if (offset + chunkLength > buf.byteLength) {
      throw makeFormatError('corrupt-data', `Chunk ${i} length exceeds buffer`);
    }
    chunks.push(buf.slice(offset, offset + chunkLength)); offset += chunkLength;
  }

  return { sessionId, startedAt, stoppedAt, url, chunks };
}
