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
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // React and the router change far less often than the app, so a
            // separate chunk stays cached across deploys.
            { name: 'react-vendor', test: /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/ },
          ],
        },
      },
    },
    // Only the LiveKit chunk (~565 kB) is over the default 500 kB, and it is
    // loaded lazily once a call actually starts (see MeetingVoiceChat.tsx).
    chunkSizeWarningLimit: 600,
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
});
