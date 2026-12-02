import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the API runs separately (see scripts/dev.mjs); Vite proxies to it.
const apiTarget = `http://127.0.0.1:${process.env.GRAPH_REVIEW_API_PORT ?? '4517'}`;

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2048,
  },
  server: {
    proxy: {
      '/api': { target: apiTarget, ws: true },
    },
  },
});
