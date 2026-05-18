import { upsertSession, writeChunk } from '../storage/idb.js';
import type { SessionHeader } from '../storage/idb.js';

interface FlushConfig {
  maxBytes:   number;
  intervalMs: number;
}

interface SessionMeta {
  sessionId:  string;
  startedAt:  number;
  url:        string;
}

const DEFAULTS: FlushConfig = { maxBytes: 65536, intervalMs: 5000 };

export class EventStore {
  readonly #db: IDBDatabase | null;
  readonly #session: SessionMeta;
  readonly #config: FlushConfig;
  #buffer: Uint8Array[] = [];
  #bufferedBytes = 0;
  #chunkIndex = 0;
  #flushing: Promise<void> | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #closed = false;
  readonly #initPromise: Promise<void>;

  // db is null when openDB() failed — all IDB operations are silently skipped.
  // Constructor fire-and-forgets upsertSession tracked as #initPromise so close()
  // can await it before writing stoppedAt, preventing a race where the init upsert
  // overwrites the stoppedAt record.
  constructor(db: IDBDatabase | null, session: SessionMeta, config?: Partial<FlushConfig>) {
    this.#db = db;
    this.#session = session;
    this.#config = { ...DEFAULTS, ...config };
    this.#initPromise = db
      ? upsertSession(db, { sessionId: session.sessionId, startedAt: session.startedAt, url: session.url }).catch(() => {})
      : Promise.resolve();
    if (db) {
      this.#timer = setInterval(() => this.#tryFlush(), this.#config.intervalMs);
    }
  }

  // Sync: push frame into buffer. Schedules a background flush when buffer >= maxBytes
  // and no flush is already running. If a flush is running, the frame waits in the buffer
  // and the post-flush check (in #tryFlush) will start the next flush automatically.
  append(frame: Uint8Array): void {
    if (!this.#db || this.#closed) return;
    this.#buffer.push(frame.slice());  // own the bytes regardless of caller's buffer lifetime
    this.#bufferedBytes += frame.byteLength;
    if (this.#bufferedBytes >= this.#config.maxBytes) this.#tryFlush();
  }

  // Raw batch append — used by the MC transport path where the MCBuffer has already
  // framed events into a length-prefixed batch. Copies the slice into the buffer and
  // schedules a flush when the size threshold is reached.
  appendRaw(data: Uint8Array): void {
    if (!this.#db || this.#closed) return;
    this.#buffer.push(data.slice());
    this.#bufferedBytes += data.byteLength;
    if (this.#bufferedBytes >= this.#config.maxBytes) this.#tryFlush();
  }

  #tryFlush(): void {
    if (this.#flushing || this.#closed) return;
    this.#flushing = this.flush().then(() => {
      this.#flushing = null;
      // Post-flush re-trigger: prevents high-throughput frames from waiting for the timer.
      if (!this.#closed && this.#bufferedBytes >= this.#config.maxBytes) this.#tryFlush();
    }).catch(() => {
      this.#flushing = null;
    });
  }

  // Captures and resets the buffer, increments chunkIndex immediately (before the async
  // write) so a failed write still advances the index — next flush gets a fresh IDB key.
  async flush(): Promise<void> {
    if (!this.#db || this.#closed || this.#bufferedBytes === 0) return;
    const frames = this.#buffer;
    const byteLength = this.#bufferedBytes;
    this.#buffer = [];
    this.#bufferedBytes = 0;
    const index = this.#chunkIndex++;
    const data = new Uint8Array(byteLength);
    let offset = 0;
    for (const frame of frames) { data.set(frame, offset); offset += frame.byteLength; }
    try {
      await writeChunk(this.#db, this.#session.sessionId, index, data);
    } catch (err) {
      console.error('[reel] EventStore: writeChunk failed', err);
    }
  }

  // Awaits any in-progress flush, then #initPromise (prevents stoppedAt race),
  // flushes remaining buffer, and writes stoppedAt. Timer is always cleared.
  async close(): Promise<void> {
    if (this.#timer !== null) { clearInterval(this.#timer); this.#timer = null; }
    if (this.#flushing) await this.#flushing;
    await this.#initPromise;
    await this.flush();          // flush remaining buffer before marking closed
    this.#closed = true;         // set after flush — future flush() calls return early
    if (this.#db) {
      const record: SessionHeader = { ...this.#session, stoppedAt: Date.now() };
      await upsertSession(this.#db, record).catch(() => {});
    }
  }
}
