import { describe, it, expect, vi } from 'vitest';
import { createMCHandler } from '../../src/worker/worker.js';

function mockStore() {
  return {
    appendRaw: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

describe('createMCHandler — mc-init', () => {
  it('posts mc-ready when mc-init received', async () => {
    const post = vi.fn();
    const store = mockStore();
    const handler = createMCHandler(store, post);

    await handler({ data: { type: 'mc-init', sessionId: 'test', startedAt: 0, url: '' } } as MessageEvent);

    expect(post).toHaveBeenCalledWith({ type: 'mc-ready' });
  });
});

describe('createMCHandler — mc-flush', () => {
  it('calls store.appendRaw with correct slice and posts mc-flush-ack with buffer', async () => {
    const post = vi.fn();
    const store = mockStore();
    const handler = createMCHandler(store, post);

    const buf = new ArrayBuffer(16);
    new Uint8Array(buf).set([0x01, 0x02, 0x03]);

    await handler({ data: { type: 'mc-flush', buf, byteLength: 3, sendIdx: 0 } } as MessageEvent);

    expect(store.appendRaw).toHaveBeenCalledOnce();
    const [rawArg] = store.appendRaw.mock.calls[0]! as [Uint8Array];
    expect(rawArg.byteLength).toBe(3);
    expect(rawArg[0]).toBe(0x01);

    expect(post).toHaveBeenCalledWith({ type: 'mc-flush-ack', sendIdx: 0, buf }, [buf]);
  });

  it('transfers the buffer back in the transfer list', async () => {
    const post = vi.fn();
    const store = mockStore();
    const handler = createMCHandler(store, post);

    const buf = new ArrayBuffer(8);
    await handler({ data: { type: 'mc-flush', buf, byteLength: 8, sendIdx: 1 } } as MessageEvent);

    const [, transferList] = post.mock.calls[0]! as [unknown, ArrayBuffer[]];
    expect(transferList).toContain(buf);
  });
});

describe('createMCHandler — stop', () => {
  it('calls store.close and posts worker-stopped', async () => {
    const post = vi.fn();
    const store = mockStore();
    const handler = createMCHandler(store, post);

    await handler({ data: { type: 'stop' } } as MessageEvent);

    expect(store.close).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith({ type: 'worker-stopped' });
  });

  it('store.close called before worker-stopped post', async () => {
    const callOrder: string[] = [];
    const post = vi.fn(() => callOrder.push('post'));
    const store = {
      appendRaw: vi.fn(),
      close: vi.fn(async () => { callOrder.push('close'); }),
    };
    const handler = createMCHandler(store, post);

    await handler({ data: { type: 'stop' } } as MessageEvent);

    expect(callOrder).toEqual(['close', 'post']);
  });
});
