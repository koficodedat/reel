#!/usr/bin/env node
import { readFileSync } from 'node:fs';

// Magic: "SREC"
const MAGIC = [0x53, 0x52, 0x45, 0x43];

const filePath = process.argv[2];
if (!filePath) {
  process.stderr.write('Usage: reel inspect <file.reel>\n');
  process.exit(1);
}

let raw;
try {
  raw = readFileSync(filePath);
} catch (err) {
  process.stderr.write(`Error reading file: ${err.message}\n`);
  process.exit(1);
}

// Normalise to a plain Uint8Array (Node Buffer has non-zero byteOffset in some cases)
const buf = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);

// Validate magic
if (buf.byteLength < 4 || buf[0] !== MAGIC[0] || buf[1] !== MAGIC[1] || buf[2] !== MAGIC[2] || buf[3] !== MAGIC[3]) {
  process.stderr.write('Error: not a .reel file (invalid magic bytes — expected SREC)\n');
  process.exit(1);
}

const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
let offset = 4;

// format_version
if (offset + 1 > buf.byteLength) { process.stderr.write('Error: corrupt-data\n'); process.exit(1); }
const version = view.getUint8(offset); offset += 1;
if (version !== 0x01) {
  process.stderr.write(`Error: unsupported format version: ${version}\n`);
  process.exit(1);
}

// sessionIdLength + sessionId
if (offset + 1 > buf.byteLength) { process.stderr.write('Error: corrupt-data\n'); process.exit(1); }
const sessionIdLength = view.getUint8(offset); offset += 1;
if (offset + sessionIdLength > buf.byteLength) { process.stderr.write('Error: corrupt-data (sessionId truncated)\n'); process.exit(1); }
const dec = new TextDecoder();
const sessionId = dec.decode(buf.subarray(offset, offset + sessionIdLength)); offset += sessionIdLength;

// startedAt + stoppedAt (int64 big-endian)
if (offset + 16 > buf.byteLength) { process.stderr.write('Error: corrupt-data (timestamps truncated)\n'); process.exit(1); }
const startedAt = Number(view.getBigInt64(offset)); offset += 8;
const stoppedAt = Number(view.getBigInt64(offset)); offset += 8;

// urlLength + url
if (offset + 2 > buf.byteLength) { process.stderr.write('Error: corrupt-data (urlLength truncated)\n'); process.exit(1); }
const urlLength = view.getUint16(offset); offset += 2;
if (offset + urlLength > buf.byteLength) { process.stderr.write('Error: corrupt-data (url truncated)\n'); process.exit(1); }
const url = dec.decode(buf.subarray(offset, offset + urlLength)); offset += urlLength;

// chunkCount
if (offset + 4 > buf.byteLength) { process.stderr.write('Error: corrupt-data (chunkCount truncated)\n'); process.exit(1); }
const chunkCount = view.getUint32(offset); offset += 4;

// Format duration
const durationMs = stoppedAt - startedAt;
const totalSec = Math.floor(durationMs / 1000);
const mins = Math.floor(totalSec / 60);
const secs = totalSec % 60;
const durationStr = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

console.log(`Session ID:  ${sessionId}`);
console.log(`URL:         ${url}`);
console.log(`Started:     ${new Date(startedAt).toISOString()}`);
console.log(`Stopped:     ${new Date(stoppedAt).toISOString()}`);
console.log(`Duration:    ${durationStr}`);
console.log(`Chunks:      ${chunkCount}`);
console.log('');

for (let i = 0; i < chunkCount; i++) {
  if (offset + 4 > buf.byteLength) {
    process.stderr.write(`Error: corrupt-data (chunk ${i} length truncated)\n`);
    process.exit(1);
  }
  const chunkLength = view.getUint32(offset); offset += 4;
  if (offset + chunkLength > buf.byteLength) {
    process.stderr.write(`Error: corrupt-data (chunk ${i} body truncated)\n`);
    process.exit(1);
  }
  console.log(`Chunk ${String(i).padStart(2, ' ')}: ${String(chunkLength).padStart(6, ' ')} bytes`);
  offset += chunkLength;
}

if (chunkCount > 0) {
  console.log('\n(decode individual events with @reel/core codec)');
}
