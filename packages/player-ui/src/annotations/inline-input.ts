import type { Annotation, AnnotationStore } from './store.js';

const INPUT_W = 200;

export interface InlineInputHandle {
  destroy(): void;
}

export function buildInlineInput(
  track: HTMLElement,
  getStore: () => AnnotationStore | null,
  getDuration: () => number,
  getSessionId: () => string,
  onSave: (ann: Annotation) => void,
): InlineInputHandle {
  let currentInput: HTMLInputElement | null = null;

  function removeCurrentInput(): void {
    if (currentInput) {
      currentInput.remove();
      currentInput = null;
    }
  }

  function onClick(event: MouseEvent): void {
    removeCurrentInput();

    const offsetX = event.offsetX;
    const width = track.clientWidth;
    const clickMs = (offsetX / width) * getDuration();

    const rawLeft = offsetX;
    const clampedLeft = Math.max(0, Math.min(rawLeft, width - INPUT_W));

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Add annotation…';
    input.style.position = 'absolute';
    input.style.left = `${clampedLeft}px`;
    input.style.width = `${INPUT_W}px`;
    input.className = 'reel-annotation-input';

    function onKeydown(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        removeCurrentInput();
        return;
      }
      if (e.key === 'Enter') {
        const text = input.value.trim();
        const store = getStore();
        if (!text || !store) {
          removeCurrentInput();
          return;
        }
        const ann: Annotation = {
          id: crypto.randomUUID(),
          sessionId: getSessionId(),
          ts: clickMs,
          text,
          createdAt: Date.now(),
        };
        removeCurrentInput();
        onSave(ann);
        void store.save(ann).catch((err: unknown) => {
          console.warn('[reel] annotation save failed:', err);
        });
      }
    }

    input.addEventListener('keydown', onKeydown);
    track.parentElement?.appendChild(input) ?? document.body.appendChild(input);
    currentInput = input;
    input.focus();
  }

  track.addEventListener('click', onClick);

  return {
    destroy(): void {
      removeCurrentInput();
      track.removeEventListener('click', onClick);
    },
  };
}
