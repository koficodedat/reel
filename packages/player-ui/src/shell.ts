export interface ShellElements {
  shell: HTMLElement;
  topBar: HTMLElement;
  bottomBar: HTMLElement;
  stopBarMeasure: () => void;
}

export function buildShell(
  container: HTMLElement,
  ROCtor: typeof ResizeObserver = window.ResizeObserver,
): ShellElements {
  const shell = document.createElement('div');
  shell.className = 'reel-shell';

  const topBar = document.createElement('div');
  topBar.className = 'reel-hud reel-top-bar';

  const bottomBar = document.createElement('div');
  bottomBar.className = 'reel-hud reel-bottom-bar';

  shell.append(topBar, bottomBar);
  container.appendChild(shell);

  function measureBars(): void {
    shell.style.setProperty('--reel-top-bar-h', `${topBar.offsetHeight}px`);
    shell.style.setProperty('--reel-bottom-bar-h', `${bottomBar.offsetHeight}px`);
  }

  let rafHandle: number | null = requestAnimationFrame(() => {
    rafHandle = null;
    measureBars();
  });

  const ro = new ROCtor(() => measureBars());
  ro.observe(topBar);
  ro.observe(bottomBar);

  function stopBarMeasure(): void {
    if (rafHandle !== null) { cancelAnimationFrame(rafHandle); rafHandle = null; }
    ro.disconnect();
  }

  return { shell, topBar, bottomBar, stopBarMeasure };
}
