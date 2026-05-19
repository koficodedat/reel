import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { writeFileSync, unlinkSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleReelFile } from '../src/format.js';

const INSPECT_BIN = new URL('../bin/inspect.js', import.meta.url).pathname;

const HEADER = {
  sessionId: 'test-session-xyz',
  startedAt: new Date('2026-05-19T10:00:00Z').getTime(),
  stoppedAt: new Date('2026-05-19T10:07:23Z').getTime(),
  url: 'https://example.com/checkout',
};

function writeTempReel(header = HEADER, chunks: Uint8Array[] = []): string {
  const data = assembleReelFile(header, chunks);
  const dir = mkdtempSync(join(tmpdir(), 'reel-inspect-test-'));
  const path = join(dir, 'session.reel');
  writeFileSync(path, data);
  return path;
}

describe('inspect CLI — success', () => {
  it('prints session header and chunk sizes for a valid .reel file', () => {
    const path = writeTempReel(HEADER, [new Uint8Array([0x01, 0x02]), new Uint8Array([0x03])]);
    const dir = join(path, '..');
    const result = spawnSync('node', [INSPECT_BIN, path]);
    rmSync(dir, { recursive: true });
    expect(result.status).toBe(0);
    const out = result.stdout.toString();
    expect(out).toContain('test-session-xyz');
    expect(out).toContain('https://example.com/checkout');
    expect(out).toContain('Chunks:');
    expect(out).toContain('2');
  });

  it('exits 0 for zero-chunk session', () => {
    const path = writeTempReel();
    const dir = join(path, '..');
    const result = spawnSync('node', [INSPECT_BIN, path]);
    rmSync(dir, { recursive: true });
    expect(result.status).toBe(0);
  });
});

describe('inspect CLI — error handling', () => {
  it('exits 1 with usage message when no file argument given', () => {
    const result = spawnSync('node', [INSPECT_BIN]);
    expect(result.status).toBe(1);
    expect(result.stderr.toString()).toContain('Usage');
  });

  it('exits 1 with error message for non-existent file', () => {
    const result = spawnSync('node', [INSPECT_BIN, '/no/such/file.reel']);
    expect(result.status).toBe(1);
    expect(result.stderr.toString()).toMatch(/Error|ENOENT/i);
  });

  it('exits 1 with magic error message for non-.reel bytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reel-inspect-bad-'));
    const path = join(dir, 'bad.bin');
    writeFileSync(path, Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const result = spawnSync('node', [INSPECT_BIN, path]);
    rmSync(dir, { recursive: true });
    expect(result.status).toBe(1);
    expect(result.stderr.toString()).toMatch(/magic|not a \.reel/i);
  });

  it('exits 1 for corrupt file with truncated chunk body', () => {
    // Write a .reel file where chunkCount=1 but the body bytes are missing
    const base = assembleReelFile(HEADER, [new Uint8Array([0xde, 0xad])]);
    // Truncate the file to just before the chunk body (keep header + chunkCount + chunkLen fields)
    // The header ends at: magic(4)+ver(1)+sidLen(1)+sid(N)+timestamps(16)+urlLen(2)+url(M)+chunkCount(4)+chunkLen(4)
    // chunkLen says 2 bytes but we'll remove them
    const truncated = base.slice(0, base.byteLength - 2); // drop last 2 bytes (the chunk body)
    const dir = mkdtempSync(join(tmpdir(), 'reel-inspect-trunc-'));
    const path = join(dir, 'truncated.reel');
    writeFileSync(path, truncated);
    const result = spawnSync('node', [INSPECT_BIN, path]);
    rmSync(dir, { recursive: true });
    expect(result.status).toBe(1);
    expect(result.stderr.toString()).toMatch(/corrupt/i);
  });
});
