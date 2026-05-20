import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockClose = vi.fn();
const openAnnotationStore = vi.fn().mockResolvedValue({ close: mockClose });

describe('timing test', () => {
  afterEach(() => { vi.clearAllMocks(); });
  
  it('db.close is called after 2 awaits', async () => {
    let db: { close: () => void } | null = null;
    openAnnotationStore().then((store: { close: () => void }) => { db = store; }).catch(() => {});
    
    await Promise.resolve();
    await Promise.resolve();
    
    if (db) (db as { close: () => void }).close();
    
    const store = await openAnnotationStore.mock.results[0]!.value as { close: typeof mockClose };
    expect(store.close).toHaveBeenCalledOnce();
  });
});
