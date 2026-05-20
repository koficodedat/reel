export interface Annotation {
  id: string;
  sessionId: string;
  ts: number;        // sessionTime in ms
  text: string;
  createdAt: number; // epoch ms
}

export interface AnnotationStore {
  save(ann: Annotation): Promise<void>;
  getAll(sessionId: string): Promise<Annotation[]>;
  close(): void;
}

const DB_NAME = 'reel-annotations';
const DB_VERSION = 1;
const STORE_NAME = 'annotations';
const INDEX_NAME = 'sessionId';

const OPEN_TIMEOUT_MS = 5000;

function openIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`reel-annotations: IDB open timed out after ${OPEN_TIMEOUT_MS}ms`)),
      OPEN_TIMEOUT_MS,
    );

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
      const db = (event.target as IDBOpenDBRequest).result;
      const names = db.objectStoreNames;
      if (!names || !names.contains(STORE_NAME)) {
        const objectStore = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        objectStore.createIndex(INDEX_NAME, 'sessionId', { unique: false });
      }
    };

    request.onsuccess = (event: Event) => {
      clearTimeout(timer);
      resolve((event.target as IDBOpenDBRequest).result);
    };

    request.onerror = (event: Event) => {
      clearTimeout(timer);
      reject((event.target as IDBOpenDBRequest).error);
    };
  });
}

export async function openAnnotationStore(): Promise<AnnotationStore> {
  const db = await openIDB();

  return {
    save(ann: Annotation): Promise<void> {
      return new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_NAME], 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(ann);

        req.onerror = () => reject(req.error);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    getAll(sessionId: string): Promise<Annotation[]> {
      return new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_NAME], 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const index = store.index(INDEX_NAME);
        const req = index.getAll(sessionId);

        req.onsuccess = (event: Event) => {
          resolve((event.target as IDBRequest<Annotation[]>).result);
        };
        req.onerror = () => reject(req.error);
      });
    },

    close(): void {
      db.close();
    },
  };
}
