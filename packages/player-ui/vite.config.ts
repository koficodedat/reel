import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@reel/player': path.resolve(__dirname, '../player/src/index.ts'),
    },
  },
});
