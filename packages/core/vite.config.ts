import { defineConfig, type Plugin } from 'vitest/config';

/**
 * Injects an importmap into every HTML page served by the Vite dev server so
 * that bare-specifier dynamic imports like `import('@reel/player')` work in
 * page.evaluate() calls — where Vite's alias transform does not apply because
 * the JS is evaluated directly in the browser (not served as a Vite module).
 */
function importMapPlugin(): Plugin {
  return {
    name: 'reel-importmap',
    transformIndexHtml(html) {
      const importMap = JSON.stringify({
        imports: {
          '@reel/player': '/@fs' + new URL('../player/src/index.ts', import.meta.url).pathname,
          '@reel/core': '/src/index.ts',
        },
      });
      return html.replace(
        '</head>',
        `<script type="importmap">${importMap}</script>\n</head>`,
      );
    },
  };
}

export default defineConfig({
  plugins: [importMapPlugin()],
  resolve: {
    alias: {
      // Makes @reel/player importable from test harness pages served by the Vite dev server.
      '@reel/player': new URL('../player/src/index.ts', import.meta.url).pathname,
      // Makes @reel/core importable from player worker code served via /@fs/ paths.
      '@reel/core': new URL('./src/index.ts', import.meta.url).pathname,
    },
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    fs: {
      // Allow Vite to serve files from the monorepo root so @reel/player source is accessible.
      allow: ['../..'],
    },
  },
  test: {
    environment: 'node',
    pool: 'forks',
    exclude: ['test/tier2/**', 'test/tier3/**', 'test/recording/**', 'node_modules/**'],
  },
});
