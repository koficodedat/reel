export function createIframe(
  container: HTMLElement,
  ResizeObserverCtor: typeof ResizeObserver = window.ResizeObserver,
): {
  iframe: HTMLIFrameElement;
  getDoc: () => Document;
  updateLetterbox: (viewportW: number, viewportH: number) => void;
  show: () => void;
  destroy: () => void;
} {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-same-origin');
  iframe.style.cssText = 'position:absolute;border:none;transform-origin:top left;visibility:hidden;';
  container.appendChild(iframe);
  initDoc(iframe);

  let vpW = 0;
  let vpH = 0;

  const ro = new ResizeObserverCtor(() => {
    if (vpW > 0) applyLetterbox(iframe, container, vpW, vpH);
  });
  ro.observe(container);

  return {
    iframe,
    getDoc: () => iframe.contentDocument!,
    updateLetterbox(viewportW: number, viewportH: number): void {
      vpW = viewportW;
      vpH = viewportH;
      applyLetterbox(iframe, container, viewportW, viewportH);
    },
    show(): void { iframe.style.visibility = 'visible'; },
    destroy(): void { ro.disconnect(); iframe.remove(); },
  };
}

export function initDoc(iframe: HTMLIFrameElement): void {
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write('<!DOCTYPE html><html><head></head><body></body></html>');
  doc.close();
}

export function applyLetterbox(
  iframe: HTMLIFrameElement,
  container: HTMLElement,
  viewportW: number,
  viewportH: number,
): void {
  iframe.style.width = `${viewportW}px`;
  iframe.style.height = `${viewportH}px`;
  const scale = Math.min(
    container.clientWidth / viewportW,
    container.clientHeight / viewportH,
  );
  iframe.style.transform = `scale(${scale})`;
}
