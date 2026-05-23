# Tier 2 — Playwright Integration Tests

Tests in this directory run against a real Chromium browser via Playwright. The Vite dev
server starts automatically via `webServer` in `playwright.config.ts`.

---

## Dynamic import path convention

All specs that dynamically import the recorder inside `page.evaluate()` use **absolute paths
with the `.ts` extension**:

```typescript
const { createRecorder } = await import('/src/index.ts');
```

**Do NOT use relative paths with the `.js` extension** (`../../src/index.js`). Vite's dev
server serves TypeScript source files directly at their absolute URL path. A relative `.js`
extension resolves as a static file lookup, returns HTTP 404, and causes the test to fail
with `TypeError: Failed to fetch dynamically imported module`.

The one exception is `ready-timeout.spec.ts` — it now uses `/src/index.ts` too, but the
broken `../../src/index.js` pattern is left as a warning here: if you see that pattern
elsewhere, it is wrong.

---

## COOP/COEP headers

The Vite dev server is configured to send:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

These headers enable `SharedArrayBuffer` in Chromium. Several specs (`pagehide-recovery`,
`stop-timeout`) require SAB to be available. Tests that need SAB explicitly assert it:

```typescript
const hasSAB = await page.evaluate(() => typeof SharedArrayBuffer !== 'undefined');
expect(hasSAB, 'SharedArrayBuffer unavailable — check vite COOP/COEP headers').toBe(true);
```

**No `test.skip()`** — if the environment is misconfigured, tests must fail loudly.

---

## Running

```bash
cd packages/core
pnpm test:e2e                          # full suite
pnpm playwright test <spec>.spec.ts    # single spec
```
