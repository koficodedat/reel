import { describe, it, expect, afterEach, vi } from 'vitest';
import { buildShell } from '../../src/shell.js';

const NoopRO = vi.fn().mockImplementation(() => ({
  observe: vi.fn(),
  disconnect: vi.fn(),
}));

function makeContainer(): HTMLElement {
  const div = document.createElement('div');
  document.body.appendChild(div);
  return div;
}

afterEach(() => { document.body.innerHTML = ''; vi.clearAllMocks(); });

describe('buildShell', () => {
  it('appends .reel-shell to container', () => {
    const container = makeContainer();
    buildShell(container, NoopRO as unknown as typeof ResizeObserver);
    expect(container.querySelector('.reel-shell')).not.toBeNull();
  });

  it('creates .reel-hud.reel-top-bar and .reel-hud.reel-bottom-bar inside shell', () => {
    const container = makeContainer();
    const { shell } = buildShell(container, NoopRO as unknown as typeof ResizeObserver);
    expect(shell.querySelector('.reel-top-bar')).not.toBeNull();
    expect(shell.querySelector('.reel-bottom-bar')).not.toBeNull();
  });

  it('both bar elements also carry the .reel-hud class', () => {
    const container = makeContainer();
    const { shell } = buildShell(container, NoopRO as unknown as typeof ResizeObserver);
    expect(shell.querySelector('.reel-hud.reel-top-bar')).not.toBeNull();
    expect(shell.querySelector('.reel-hud.reel-bottom-bar')).not.toBeNull();
  });

  it('stopBarMeasure disconnects ResizeObserver', () => {
    const container = makeContainer();
    const disconnect = vi.fn();
    const ROCtor = vi.fn().mockImplementation(() => ({ observe: vi.fn(), disconnect }));
    const { stopBarMeasure } = buildShell(container, ROCtor as unknown as typeof ResizeObserver);
    stopBarMeasure();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('ResizeObserver is constructed and observes both bars', () => {
    const container = makeContainer();
    const observe = vi.fn();
    const ROCtor = vi.fn().mockImplementation(() => ({ observe, disconnect: vi.fn() }));
    buildShell(container, ROCtor as unknown as typeof ResizeObserver);
    expect(observe).toHaveBeenCalledTimes(2);
  });
});
