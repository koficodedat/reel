import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRecorder } from '../src/recorder.js';
import { openDB, upsertSession, writeChunk } from '../src/storage/idb.js';

vi.mock('../src/no-op-recorder.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/no-op-recorder.js')>();
  return { ...mod, isSSR: () => false };
});

vi.mock('@reel/session', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@reel/session')>();
  return { ...mod, uploadReelFile: vi.fn() };
});

import { uploadReelFile } from '@reel/session';

function makeReadyWorker() {
  const w = {
    terminate:   vi.fn(),
    onerror:     null as ((e: ErrorEvent) => void) | null,
    onmessage:   null as ((e: MessageEvent) => void) | null,
    postMessage: vi.fn(),
    dispatchReady()   { this.onmessage?.({ data: { type: 'ready' } } as MessageEvent); },
    dispatchStopped() { this.onmessage?.({ data: { type: 'worker-stopped' } } as MessageEvent); },
  };
  return w;
}

async function startAndStop(
  w: ReturnType<typeof makeReadyWorker>,
  opts: Parameters<typeof createRecorder>[0] = {},
) {
  const recorder = createRecorder({
    worker: { strategy: 'provided', factory: () => w as unknown as Worker },
    ...opts,
  });
  const startP = recorder.start();
  w.dispatchReady();
  await startP;
  const stopP = recorder.stop();
  w.dispatchStopped();
  await stopP;
  return recorder;
}

async function seedSession(sessionId: string) {
  const db = await openDB();
  await upsertSession(db, { sessionId, startedAt: Date.now() - 5000, url: 'https://example.com', stoppedAt: Date.now() });
  await writeChunk(db, sessionId, 0, new Uint8Array([0xde, 0xad]));
  db.close();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(uploadReelFile).mockReset();
});

describe('auto-upload after stop()', () => {
  it('calls uploadReelFile after clean stop when uploadUrl is configured', async () => {
    vi.mocked(uploadReelFile).mockResolvedValue({ shareUrl: undefined });
    const w = makeReadyWorker();
    await startAndStop(w, { uploadUrl: 'https://upload.example.com/sessions' });
    await vi.waitFor(() => expect(vi.mocked(uploadReelFile)).toHaveBeenCalledOnce(), { timeout: 2000 });
  });

  it('does NOT call uploadReelFile when no uploadUrl is configured', async () => {
    const w = makeReadyWorker();
    await startAndStop(w); // no uploadUrl
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(vi.mocked(uploadReelFile)).not.toHaveBeenCalled();
  });

  it('emits upload-error with code assembly-failed when readSessionChunks fails', async () => {
    const idbModule = await import('../src/storage/idb.js');
    vi.spyOn(idbModule, 'readSessionChunks').mockRejectedValueOnce(new Error('IDB read error'));
    vi.mocked(uploadReelFile).mockResolvedValue({});

    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      uploadUrl: 'https://upload.example.com/sessions',
    });
    const errors: unknown[] = [];
    recorder.on('upload-error', (payload) => errors.push(payload));
    const startP = recorder.start();
    w.dispatchReady();
    await startP;
    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0), { timeout: 2000 });
    expect((errors[0] as { code: string }).code).toBe('assembly-failed');
    expect(vi.mocked(uploadReelFile)).not.toHaveBeenCalled();
  });

  it('emits upload-error with code upload-failed when all retries exhausted', async () => {
    const { UploadError } = await import('@reel/session');
    vi.mocked(uploadReelFile).mockRejectedValue(new UploadError('upload-failed', { attempts: 1 }));

    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      uploadUrl: 'https://upload.example.com/sessions',
    });
    const errors: unknown[] = [];
    recorder.on('upload-error', (payload) => errors.push(payload));
    const startP = recorder.start();
    w.dispatchReady();
    await startP;
    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0), { timeout: 2000 });
    expect((errors[0] as { code: string }).code).toBe('upload-failed');
  });

  it('emits upload-error with code invalid-url (not assembly-failed) for invalid uploadUrl', async () => {
    const { UploadError } = await import('@reel/session');
    vi.mocked(uploadReelFile).mockRejectedValue(new UploadError('invalid-url'));

    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      uploadUrl: 'not-a-url',
    });
    const errors: unknown[] = [];
    recorder.on('upload-error', (payload) => errors.push(payload));
    const startP = recorder.start();
    w.dispatchReady();
    await startP;
    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0), { timeout: 2000 });
    expect((errors[0] as { code: string }).code).toBe('invalid-url');
  });

  it('writes shareUrl to IDB when upload succeeds with shareUrl', async () => {
    vi.mocked(uploadReelFile).mockResolvedValue({ shareUrl: 'https://share.example.com/abc' });
    const idbModule = await import('../src/storage/idb.js');
    const setShareUrlSpy = vi.spyOn(idbModule, 'setShareUrl');

    const w = makeReadyWorker();
    await startAndStop(w, { uploadUrl: 'https://upload.example.com/sessions' });

    await vi.waitFor(() => expect(setShareUrlSpy).toHaveBeenCalledOnce(), { timeout: 2000 });
    expect(setShareUrlSpy).toHaveBeenCalledWith(expect.any(Object), expect.any(String), 'https://share.example.com/abc');
  });

  it('does NOT call setShareUrl when upload succeeds with no shareUrl', async () => {
    vi.mocked(uploadReelFile).mockResolvedValue({ shareUrl: undefined });
    const idbModule = await import('../src/storage/idb.js');
    const setShareUrlSpy = vi.spyOn(idbModule, 'setShareUrl');

    const w = makeReadyWorker();
    await startAndStop(w, { uploadUrl: 'https://upload.example.com/sessions' });

    await new Promise(resolve => setTimeout(resolve, 100));
    expect(setShareUrlSpy).not.toHaveBeenCalled();
  });

  it('emits share-url-storage-failed when setShareUrl throws', async () => {
    vi.mocked(uploadReelFile).mockResolvedValue({ shareUrl: 'https://share.example.com/abc' });
    const idbModule = await import('../src/storage/idb.js');
    vi.spyOn(idbModule, 'setShareUrl').mockRejectedValueOnce(new Error('session-not-found'));

    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      uploadUrl: 'https://upload.example.com/sessions',
    });
    const errors: unknown[] = [];
    recorder.on('upload-error', (payload) => errors.push(payload));
    const startP = recorder.start();
    w.dispatchReady();
    await startP;
    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;

    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0), { timeout: 2000 });
    expect((errors[0] as { code: string }).code).toBe('share-url-storage-failed');
  });
});
