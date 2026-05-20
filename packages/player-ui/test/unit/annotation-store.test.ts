import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Annotation, AnnotationStore } from '../../src/annotations/store.js';

// ── Minimal IDB stub ─────────────────────────────────────────────────────────
// We do NOT use the real indexedDB — we build a synchronous in-memory stub.

interface StubDb {
  _store: Map<string, Annotation>;
  _indexMap: Map<string, Annotation[]>;
}

function makeStubIDB() {
  const _db: StubDb = { _store: new Map(), _indexMap: new Map() };

  function makeTransaction(db: StubDb) {
    return {
      objectStore(_name: string) {
        return {
          put(record: Annotation) {
            db._store.set(record.id, record);
            const list = db._indexMap.get(record.sessionId) ?? [];
            if (!list.find(a => a.id === record.id)) list.push(record);
            db._indexMap.set(record.sessionId, list);
            const req: IDBRequest<IDBValidKey> = {
              onsuccess: null,
              onerror: null,
            } as unknown as IDBRequest<IDBValidKey>;
            Promise.resolve().then(() => {
              if (typeof (req as unknown as { onsuccess?: ((e: Event) => void) | null }).onsuccess === 'function') {
                (req as unknown as { onsuccess: (e: Event) => void }).onsuccess({ target: req } as unknown as Event);
              }
            });
            return req;
          },
          index(_name: string) {
            return {
              getAll(sessionId: string) {
                const results = db._indexMap.get(sessionId) ?? [];
                const req: IDBRequest<Annotation[]> = {
                  onsuccess: null,
                  onerror: null,
                } as unknown as IDBRequest<Annotation[]>;
                Promise.resolve().then(() => {
                  if (typeof (req as unknown as { onsuccess?: ((e: Event) => void) | null }).onsuccess === 'function') {
                    (req as unknown as { onsuccess: (e: Event) => void }).onsuccess({
                      target: { result: results },
                    } as unknown as Event);
                  }
                });
                return req;
              },
            };
          },
        };
      },
      oncomplete: null as ((e: Event) => void) | null,
      onerror: null as ((e: Event) => void) | null,
    };
  }

  function openDB() {
    const request: IDBOpenDBRequest = {
      onupgradeneeded: null,
      onsuccess: null,
      onerror: null,
    } as unknown as IDBOpenDBRequest;

    Promise.resolve().then(() => {
      // fire upgradeneeded first
      if (typeof (request as unknown as { onupgradeneeded?: ((e: IDBVersionChangeEvent) => void) | null }).onupgradeneeded === 'function') {
        const upgradeEvent = {
          target: {
            result: {
              createObjectStore(_name: string, _opts: IDBObjectStoreParameters) {
                return {
                  createIndex(_iName: string, _keyPath: string, _opts: IDBIndexParameters) {},
                };
              },
            },
          },
        } as unknown as IDBVersionChangeEvent;
        (request as unknown as { onupgradeneeded: (e: IDBVersionChangeEvent) => void }).onupgradeneeded(upgradeEvent);
      }
    }).then(() => {
      if (typeof (request as unknown as { onsuccess?: ((e: Event) => void) | null }).onsuccess === 'function') {
        const fakeDb = {
          transaction(_stores: string[], _mode: string) {
            const tx = makeTransaction(_db);
            Promise.resolve().then(() => {
              if (typeof tx.oncomplete === 'function') tx.oncomplete({} as Event);
            });
            return tx;
          },
          close() {},
        };
        (request as unknown as { onsuccess: (e: Event) => void }).onsuccess({
          target: { result: fakeDb },
        } as unknown as Event);
      }
    });

    return request;
  }

  return { openDB };
}

// Patch indexedDB.open for these tests
let openDBFn: () => IDBOpenDBRequest;

vi.stubGlobal('indexedDB', {
  open(_name: string, _version: number) {
    return openDBFn();
  },
});

describe('openAnnotationStore', () => {
  let stub: ReturnType<typeof makeStubIDB>;

  beforeEach(() => {
    stub = makeStubIDB();
    openDBFn = stub.openDB;
  });

  it('opens a store and save() resolves without error', async () => {
    const { openAnnotationStore } = await import('../../src/annotations/store.js');
    const store: AnnotationStore = await openAnnotationStore();

    const ann: Annotation = {
      id: 'a1',
      sessionId: 's1',
      ts: 3000,
      text: 'first note',
      createdAt: Date.now(),
    };

    await expect(store.save(ann)).resolves.toBeUndefined();
    store.close();
  });

  it('getAll returns annotations for the given sessionId', async () => {
    const { openAnnotationStore } = await import('../../src/annotations/store.js');
    const store: AnnotationStore = await openAnnotationStore();

    const ann1: Annotation = { id: 'b1', sessionId: 'sess-A', ts: 1000, text: 'hello', createdAt: 1000 };
    const ann2: Annotation = { id: 'b2', sessionId: 'sess-A', ts: 2000, text: 'world', createdAt: 2000 };
    const ann3: Annotation = { id: 'b3', sessionId: 'sess-B', ts: 500,  text: 'other', createdAt: 500  };

    await store.save(ann1);
    await store.save(ann2);
    await store.save(ann3);

    const results = await store.getAll('sess-A');
    expect(results).toHaveLength(2);
    expect(results.map(a => a.id).sort()).toEqual(['b1', 'b2']);
    store.close();
  });

  it('getAll returns empty array when no annotations exist for sessionId', async () => {
    const { openAnnotationStore } = await import('../../src/annotations/store.js');
    const store: AnnotationStore = await openAnnotationStore();
    const results = await store.getAll('no-such-session');
    expect(results).toEqual([]);
    store.close();
  });

  it('close() is callable without throwing', async () => {
    const { openAnnotationStore } = await import('../../src/annotations/store.js');
    const store: AnnotationStore = await openAnnotationStore();
    expect(() => store.close()).not.toThrow();
  });
});
