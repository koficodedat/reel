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

  it('throws RecorderError("invalid-config") at construction time for invalid uploadUrl', () => {
    expect(() =>
      createRecorder({
        worker: { strategy: 'provided', factory: () => ({} as unknown as Worker) },
        uploadUrl: 'not-a-url',
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid-config', detail: expect.objectContaining({ field: 'uploadUrl' }) }));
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

  it('aborts auto-upload when _uploadController is aborted (worker crash path)', async () => {
    // Replace AbortController globally so we can capture the instance created by createRecorder
    // and abort it directly — mirroring what handleCrash does in the worker-crash path.
    const OriginalAbortController = globalThis.AbortController;
    let capturedController: AbortController | null = null;
    class CapturingAbortController extends OriginalAbortController {
      constructor() {
        super();
        capturedController = this;
      }
    }
    vi.stubGlobal('AbortController', CapturingAbortController);

    try {
      // uploadReelFile waits until aborted; respects the abort signal.
      let resolveSignalCapture!: (signal: AbortSignal) => void;
      const signalCaptured = new Promise<AbortSignal>(res => { resolveSignalCapture = res; });

      vi.mocked(uploadReelFile).mockImplementation((_url, _data, opts) => {
        return new Promise<{ shareUrl?: string }>((_, reject) => {
          const signal = opts?.signal;
          if (signal) {
            resolveSignalCapture(signal);
            if (signal.aborted) {
              reject(new DOMException('Aborted', 'AbortError'));
              return;
            }
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          }
        });
      });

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

      // Wait for uploadReelFile to be called and capture the abort signal it received
      const signal = await signalCaptured;
      expect(signal).toBeInstanceOf(AbortSignal);

      // Abort the controller (mirrors what handleCrash does in the worker-crash path)
      capturedController!.abort(new Error('worker-crash'));

      // The signal should now be aborted; wait for upload-error
      await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0), { timeout: 2000 });
      // upload-failed (not assembly-failed) because assembly succeeded and upload was aborted
      expect((errors[0] as { code: string }).code).toBe('upload-failed');
    } finally {
      vi.unstubAllGlobals();
    }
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

describe('recorder.uploadSession (manual)', () => {
  it('resolves { shareUrl } on success', async () => {
    vi.mocked(uploadReelFile).mockResolvedValue({ shareUrl: 'https://share.example.com/manual' });
    const db = await openDB();
    await upsertSession(db, { sessionId: 'manual-sess', startedAt: 1000, url: 'https://x.com', stoppedAt: 2000 });
    await writeChunk(db, 'manual-sess', 0, new Uint8Array([0x01]));
    db.close();

    const recorder = createRecorder({ uploadUrl: 'https://upload.example.com/sessions' });
    const result = await recorder.uploadSession('manual-sess');
    expect(result.shareUrl).toBe('https://share.example.com/manual');
  });

  it('does NOT emit on("upload-error") when uploadSession rejects', async () => {
    const { UploadError } = await import('@reel/session');
    vi.mocked(uploadReelFile).mockRejectedValue(new UploadError('upload-failed', { attempts: 1 }));
    const db = await openDB();
    await upsertSession(db, { sessionId: 'manual-reject', startedAt: 1000, url: 'https://x.com', stoppedAt: 2000 });
    db.close();

    const recorder = createRecorder({ uploadUrl: 'https://upload.example.com/sessions' });
    const errors: unknown[] = [];
    recorder.on('upload-error', (e) => errors.push(e));
    await expect(recorder.uploadSession('manual-reject')).rejects.toBeInstanceOf(UploadError);
    expect(errors).toHaveLength(0);
  });

  it('throws ReelError("upload-not-configured") when no uploadUrl configured', async () => {
    const recorder = createRecorder(); // no uploadUrl
    await expect(recorder.uploadSession('any-sess')).rejects.toMatchObject({ code: 'upload-not-configured' });
  });

  it('throws ReelError("session-not-stopped") when stoppedAt absent', async () => {
    const db = await openDB();
    await upsertSession(db, { sessionId: 'not-stopped', startedAt: 1000, url: 'https://x.com' });
    db.close();
    const recorder = createRecorder({ uploadUrl: 'https://upload.example.com/sessions' });
    await expect(recorder.uploadSession('not-stopped')).rejects.toMatchObject({ code: 'session-not-stopped' });
  });

  it('throws ReelError("session-not-found") for unknown sessionId', async () => {
    const recorder = createRecorder({ uploadUrl: 'https://upload.example.com/sessions' });
    await expect(recorder.uploadSession('unknown-id')).rejects.toMatchObject({ code: 'session-not-found' });
  });

  it('throws ReelError("storage-unavailable") when openDB() rejected at construction', async () => {
    const idbModule = await import('../src/storage/idb.js');
    vi.spyOn(idbModule, 'openDB').mockRejectedValueOnce(new Error('IDB unavailable'));
    const recorder = createRecorder({ uploadUrl: 'https://upload.example.com/sessions' });
    await expect(recorder.uploadSession('any-sess')).rejects.toMatchObject({ code: 'storage-unavailable' });
  });

  it('throws UploadError("upload-in-progress") when same session is already uploading', async () => {
    const { UploadError } = await import('@reel/session');
    let resolveUpload!: () => void;
    vi.mocked(uploadReelFile).mockReturnValue(new Promise(resolve => { resolveUpload = () => resolve({ shareUrl: undefined }); }));

    const db = await openDB();
    await upsertSession(db, { sessionId: 'concurrent', startedAt: 1000, url: 'https://x.com', stoppedAt: 2000 });
    await writeChunk(db, 'concurrent', 0, new Uint8Array([0x01]));
    db.close();

    const recorder = createRecorder({ uploadUrl: 'https://upload.example.com/sessions' });
    const first = recorder.uploadSession('concurrent');
    await expect(recorder.uploadSession('concurrent')).rejects.toSatisfy(
      (e: unknown) => e instanceof UploadError && (e as { code: string }).code === 'upload-in-progress'
    );
    resolveUpload();
    await first;
  });

  it('releases guard after failure so second call proceeds', async () => {
    const { UploadError } = await import('@reel/session');
    vi.mocked(uploadReelFile)
      .mockRejectedValueOnce(new UploadError('upload-failed', { attempts: 1 }))
      .mockResolvedValueOnce({ shareUrl: undefined });

    const db = await openDB();
    await upsertSession(db, { sessionId: 'retry-guard', startedAt: 1000, url: 'https://x.com', stoppedAt: 2000 });
    await writeChunk(db, 'retry-guard', 0, new Uint8Array([0x01]));
    db.close();

    const recorder = createRecorder({ uploadUrl: 'https://upload.example.com/sessions' });
    await expect(recorder.uploadSession('retry-guard')).rejects.toBeInstanceOf(UploadError);
    const result = await recorder.uploadSession('retry-guard');
    expect(result.shareUrl).toBeUndefined();
  });

  it('is callable after stop() has resolved', async () => {
    vi.mocked(uploadReelFile).mockResolvedValue({ shareUrl: undefined });
    const w = makeReadyWorker();
    const recorder = createRecorder({
      worker: { strategy: 'provided', factory: () => w as unknown as Worker },
      uploadUrl: 'https://upload.example.com/sessions',
    });
    const startP = recorder.start();
    w.dispatchReady();
    await startP;
    const sid = (recorder.getStats()).sessionId!;
    // Seed the session into IDB (the real worker's EventStore would do this; the mock does not).
    await seedSession(sid);
    const stopP = recorder.stop();
    w.dispatchStopped();
    await stopP;
    // Wait for the background auto-upload (triggered by stop()) to finish before issuing
    // the manual uploadSession call — both share the uploading Set, so concurrent calls
    // for the same session throw upload-in-progress.
    await vi.waitFor(() => expect(vi.mocked(uploadReelFile)).toHaveBeenCalledOnce(), { timeout: 2000 });
    await expect(recorder.uploadSession(sid)).resolves.toBeDefined();
  });
});
