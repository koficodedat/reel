import { emit } from './emit.js';

export async function inlineStylesheets(root: Element): Promise<void> {
  try {
    const links = Array.from(
      root.querySelectorAll('link[rel~="stylesheet"]')
    ) as HTMLLinkElement[];

    const seen = new Set<string>();
    const hrefs: string[] = [];
    for (const link of links) {
      const href = link.href;
      if (!href || href === document.baseURI) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      hrefs.push(href);
    }

    if (hrefs.length === 0) return;

    const controllers = hrefs.map(() => new AbortController());
    const timerIds = controllers.map((ctrl) =>
      setTimeout(() => ctrl.abort(), 5000)
    );

    const results = await Promise.allSettled(
      hrefs.map((href, i) =>
        fetch(href, { signal: controllers[i]!.signal, credentials: 'omit' })
      )
    );

    timerIds.forEach((id) => clearTimeout(id));

    const sheets: Array<{ href: string; cssText: string }> = [];
    for (let i = 0; i < results.length; i++) {
      const result = results[i]!;
      const href = hrefs[i]!;
      if (result.status !== 'fulfilled' || !result.value.ok) continue;
      try {
        const cssText = await result.value.text();
        sheets.push({ href, cssText });
      } catch {
        // truncated body or other read error — skip this sheet
      }
    }

    if (sheets.length > 0) {
      emit({ type: 'css-inline', sheets, ts: performance.now() });
    }
  } catch {
    // never rejects — all failures handled internally
  }
}
