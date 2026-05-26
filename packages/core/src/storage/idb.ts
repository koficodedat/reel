export interface SessionHeader {
  sessionId:  string;
  startedAt:  number;
  url:        string;
  stoppedAt?: number;
  shareUrl?:  string; // written after successful upload; undefined if server returned no shareUrl
  metadata?:  Record<string, unknown>; // arbitrary caller-supplied key/value pairs; written via updateSessionMetadata
}

const DB_NAME = 'reel';
const DB_VERSION = 1;

export function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) {
        db.createObjectStore('sessions', { keyPath: 'sessionId' });
      }
      if (!db.objectStoreNames.contains('chunks')) {
        const store = db.createObjectStore('chunks', { keyPath: ['sessionId', 'chunkIndex'] });
        store.createIndex('by_session', 'sessionId', { unique: false });
      }
      if (!db.objectStoreNames.contains('canvas_blobs')) {
        const store = db.createObjectStore('canvas_blobs', { keyPath: ['sessionId', 'hashHi', 'hashLo'] });
        store.createIndex('by_session', 'sessionId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function upsertSession(db: IDBDatabase, record: SessionHeader): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readwrite');
    tx.objectStore('sessions').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function writeChunk(
  db: IDBDatabase,
  sessionId: string,
  chunkIndex: number,
  data: Uint8Array,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', 'readwrite');
    tx.objectStore('chunks').put({ sessionId, chunkIndex, data });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function readSessionChunks(
  db: IDBDatabase,
  sessionId: string,
): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', 'readonly');
    const req = tx.objectStore('chunks').index('by_session').getAll(sessionId);
    req.onsuccess = () => {
      const records = req.result as Array<{ sessionId: string; chunkIndex: number; data: Uint8Array }>;
      records.sort((a, b) => a.chunkIndex - b.chunkIndex);
      resolve(records.map(r => r.data));
    };
    req.onerror = () => reject(req.error);
  });
}

export function listSessions(db: IDBDatabase): Promise<SessionHeader[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readonly');
    const req = tx.objectStore('sessions').getAll();
    req.onsuccess = () => {
      const records = (req.result as SessionHeader[]).slice().sort((a, b) => b.startedAt - a.startedAt);
      resolve(records);
    };
    req.onerror = () => reject(req.error);
  });
}

export function getLastChunkIndex(db: IDBDatabase, sessionId: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', 'readonly');
    // by_session index key is the plain sessionId string (not compound).
    // cursor.primaryKey gives the store compound key [sessionId, chunkIndex].
    const range = IDBKeyRange.only(sessionId);
    const req = tx.objectStore('chunks').index('by_session').openKeyCursor(range, 'prev');
    req.onsuccess = () => {
      const cursor = req.result;
      resolve(cursor ? (cursor.primaryKey as [string, number])[1] : -1);
    };
    req.onerror = () => reject(req.error);
  });
}

export function readChunk(
  db: IDBDatabase,
  sessionId: string,
  chunkIndex: number,
): Promise<Uint8Array | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', 'readonly');
    const req = tx.objectStore('chunks').get([sessionId, chunkIndex]);
    req.onsuccess = () => {
      const record = req.result as { sessionId: string; chunkIndex: number; data: Uint8Array } | undefined;
      resolve(record?.data);
    };
    req.onerror = () => reject(req.error);
  });
}

export function getSession(
  db: IDBDatabase,
  sessionId: string,
): Promise<SessionHeader | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readonly');
    const req = tx.objectStore('sessions').get(sessionId);
    req.onsuccess = () => resolve(req.result as SessionHeader | undefined);
    req.onerror = () => reject(req.error);
  });
}

export function deleteSession(db: IDBDatabase, sessionId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'chunks', 'canvas_blobs'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
    tx.objectStore('sessions').delete(sessionId);
    const range = IDBKeyRange.only(sessionId);
    const chunksReq = tx.objectStore('chunks').index('by_session').openCursor(range);
    chunksReq.onsuccess = () => {
      const cursor = chunksReq.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
    chunksReq.onerror = () => reject(chunksReq.error);
    const blobsReq = tx.objectStore('canvas_blobs').index('by_session').openCursor(range);
    blobsReq.onsuccess = () => {
      const cursor = blobsReq.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
    blobsReq.onerror = () => reject(blobsReq.error);
  });
}

export function finalizeSession(
  db: IDBDatabase,
  sessionId: string,
  stoppedAt: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readwrite');
    const store = tx.objectStore('sessions');
    const req = store.get(sessionId);
    req.onsuccess = () => {
      const record = req.result as SessionHeader | undefined;
      if (record) store.put({ ...record, stoppedAt });
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function setShareUrl(
  db: IDBDatabase,
  sessionId: string,
  shareUrl: string, // always a non-undefined string; callers must not pass undefined
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readwrite');
    const store = tx.objectStore('sessions');
    const req = store.get(sessionId);
    req.onsuccess = () => {
      const record = req.result as SessionHeader | undefined;
      if (!record) { reject(new Error('session-not-found')); return; }
      store.put({ ...record, shareUrl });
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function deleteExpiredSessions(
  db: IDBDatabase,
  olderThanMs: number,
): Promise<void> {
  const all = await listSessions(db);
  const cutoff = Date.now() - olderThanMs;
  for (const session of all) {
    if (session.startedAt < cutoff) await deleteSession(db, session.sessionId);
  }
}

export function updateSessionMetadata(
  db: IDBDatabase,
  sessionId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readwrite');
    const store = tx.objectStore('sessions');
    const req = store.get(sessionId);
    req.onsuccess = () => {
      const record = req.result as SessionHeader | undefined;
      if (!record) return; // silently skip — record doesn't exist yet
      const putReq = store.put({ ...record, metadata });
      putReq.onerror = () => {}; // suppress unhandled IDBRequest error event; transaction aborts cleanly
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export interface CanvasBlobEntry {
  sessionId: string;
  hashHi: number;
  hashLo: number;
  width: number;
  height: number;
  data: Uint8Array;
}

export function writeCanvasBlob(
  db: IDBDatabase,
  sessionId: string,
  entry: Omit<CanvasBlobEntry, 'sessionId'>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('canvas_blobs', 'readwrite');
    tx.objectStore('canvas_blobs').put({ ...entry, sessionId });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function readCanvasBlobsByHashes(
  db: IDBDatabase,
  sessionId: string,
  hashes: Array<[hashHi: number, hashLo: number]>,
): Promise<Array<{ hashHi: number; hashLo: number; width: number; height: number; data: ArrayBuffer }>> {
  if (hashes.length === 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const results: Array<{ hashHi: number; hashLo: number; width: number; height: number; data: ArrayBuffer }> = [];
    const store = db.transaction('canvas_blobs', 'readonly').objectStore('canvas_blobs');
    let remaining = hashes.length;
    let hasError = false;
    for (const [hashHi, hashLo] of hashes) {
      const req = store.get([sessionId, hashHi, hashLo]);
      req.onsuccess = () => {
        if (hasError) return;
        const record = req.result as CanvasBlobEntry | undefined;
        if (record) {
          results.push({
            hashHi: record.hashHi, hashLo: record.hashLo,
            width: record.width, height: record.height,
            data: record.data.buffer.slice(record.data.byteOffset, record.data.byteOffset + record.data.byteLength) as ArrayBuffer,
          });
        }
        if (--remaining === 0) resolve(results);
      };
      req.onerror = () => { hasError = true; reject(req.error); };
    }
  });
}
