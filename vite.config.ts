import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  /**
   * A GitHub Pages *project* site is served from `/<repo>/`, not `/`, so every
   * asset URL has to carry that prefix. Must match the repository name; the
   * router reads it back as `import.meta.env.BASE_URL`.
   */
  base: '/scheduler/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
});
