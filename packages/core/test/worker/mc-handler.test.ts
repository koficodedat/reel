import { describe, it, expect, vi } from 'vitest';
import { createMCHandler } from '../../src/worker/worker.js';
import type { MCBuffer } from '../../src/transport/mc.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockStore() {
  return {
    appendRaw: vi.fn(),
    flush: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function mockPostMessage() {
  return vi.fn();
}

// ---------------------------------------------------------------------------
// createMCHandler
// ---------------------------------------------------------------------------

describe('createMCHandler — mc-init message', () => {
  it('posts mc-ready after receiving mc-init', async () => {
    const postMessage = mockPostMessage();
    const store = mockStore();
    const handler = createMCHandler(store, postMessage);

    const buf0 = new ArrayBuffer(65536);
    const buf1 = new ArrayBuffer(65536);
    await handler({ data: { type: 'mc-init', buffers: [buf0, buf1], sessionId: 'test-session', startedAt: 0, url: 'http://localhost' } } as MessageEvent);

    expect(postMessage).toHaveBeenCalledWith({ type: 'mc-ready' });
  });

  it('ignores non mc-init messages', async () => {
    const postMessage = mockPostMessage();
    const store = mockStore();
    const handler = createMCHandler(store, postMessage);

    await handler({ data: { type: 'something-else' } } as MessageEvent);
    expect(postMessage).not.toHaveBeenCalled();
  });
});

describe('createMCHandler — onFlush callback', () => {
  it('calls store.appendRaw with the correct bytes when flush fires', async () => {
    const postMessage = mockPostMessage();
    const store = mockStore();
    const handler = createMCHandler(store, postMessage);

    const buf0 = new ArrayBuffer(65536);
    const buf1 = new ArrayBuffer(65536);
    const { mcBuffer } = await handler({ data: { type: 'mc-init', buffers: [buf0, buf1], sessionId: 'test-session', startedAt: 0, url: 'http://localhost' } } as MessageEvent) as { mcBuffer: MCBuffer };

    // Write an event and flush
    mcBuffer.writeEvent(new Uint8Array([0x01, 0x02, 0x03]));
    mcBuffer.flushTick();

    expect(store.appendRaw).toHaveBeenCalledOnce();
    const [rawArg] = store.appendRaw.mock.calls[0]! as [Uint8Array];
    // 4-byte length prefix + 3 data bytes = 7 bytes total
    expect(rawArg.byteLength).toBe(7);
  });

  it('posts mc-flush message with buf and sendIdx when flush fires', async () => {
    const postMessage = mockPostMessage();
    const store = mockStore();
    const handler = createMCHandler(store, postMessage);

    const buf0 = new ArrayBuffer(65536);
    const buf1 = new ArrayBuffer(65536);
    const { mcBuffer } = await handler({ data: { type: 'mc-init', buffers: [buf0, buf1], sessionId: 'test-session', startedAt: 0, url: 'http://localhost' } } as MessageEvent) as { mcBuffer: MCBuffer };

    mcBuffer.writeEvent(new Uint8Array([0xAA, 0xBB]));
    mcBuffer.flushTick();

    // First postMessage was mc-ready; second is mc-flush
    expect(postMessage).toHaveBeenCalledTimes(2);
    const flushCall = postMessage.mock.calls[1]!;
    const [msg, transferList] = flushCall as [{ type: string; buf: ArrayBuffer; sendIdx: number }, ArrayBuffer[]];
    expect(msg.type).toBe('mc-flush');
    expect(typeof msg.sendIdx).toBe('number');
    expect(msg.buf).toBeInstanceOf(ArrayBuffer);
    expect(transferList).toContain(msg.buf);
  });
});

describe('createMCHandler — mc-flush-ack message', () => {
  it('calls mcBuffer.returnBuffer with sendIdx and buf from ack message', async () => {
    const postMessage = mockPostMessage();
    const store = mockStore();
    const handler = createMCHandler(store, postMessage);

    const buf0 = new ArrayBuffer(65536);
    const buf1 = new ArrayBuffer(65536);
    const { mcBuffer } = await handler({ data: { type: 'mc-init', buffers: [buf0, buf1], sessionId: 'test-session', startedAt: 0, url: 'http://localhost' } } as MessageEvent) as { mcBuffer: MCBuffer };

    const returnBufferSpy = vi.spyOn(mcBuffer, 'returnBuffer');

    // Write + flush so one buffer is in-flight (sendIdx=0)
    mcBuffer.writeEvent(new Uint8Array([0x01]));
    mcBuffer.flushTick();

    // Grab what was sent
    const flushMsg = postMessage.mock.calls[1]![0] as { type: string; buf: ArrayBuffer; sendIdx: number };

    // Simulate main thread ack
    await handler({
      data: { type: 'mc-flush-ack', sendIdx: flushMsg.sendIdx, buf: flushMsg.buf },
    } as MessageEvent);

    expect(returnBufferSpy).toHaveBeenCalledWith(flushMsg.sendIdx, flushMsg.buf);
  });
});

describe('createMCHandler — stop message', () => {
  it('calls mcBuffer.flushTick before finalizing when stop arrives after mc-init', async () => {
    const postMessage = mockPostMessage();
    const store = mockStore();
    const handler = createMCHandler(store, postMessage);

    const buf0 = new ArrayBuffer(65536);
    const buf1 = new ArrayBuffer(65536);
    const { mcBuffer } = await handler({ data: { type: 'mc-init', buffers: [buf0, buf1], sessionId: 'test-session', startedAt: 0, url: 'http://localhost' } } as MessageEvent) as { mcBuffer: MCBuffer };

    const flushTickSpy = vi.spyOn(mcBuffer, 'flushTick');

    await handler({ data: { type: 'stop' } } as MessageEvent);

    expect(flushTickSpy).toHaveBeenCalledOnce();
    expect(store.close).toHaveBeenCalledOnce();
  });

  it('stop without prior mc-init does not throw', async () => {
    const postMessage = mockPostMessage();
    const store = mockStore();
    const handler = createMCHandler(store, postMessage);

    await expect(handler({ data: { type: 'stop' } } as MessageEvent)).resolves.not.toThrow();
    expect(store.close).toHaveBeenCalledOnce();
  });
});
