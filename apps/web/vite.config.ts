import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@retro/shared': resolve(__dirname, '../../packages/shared/src/index.ts'),
      '@retro/engine': resolve(__dirname, '../../packages/engine/src/index.ts'),
    },
  },
  server: {
    fs: {
      allow: ['../..'],
    },
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
  publicDir: 'public',
});
