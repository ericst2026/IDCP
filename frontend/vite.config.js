import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// UI on :5280; API calls are proxied to the control plane (docker compose publishes it on :8080).
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5280,
    strictPort: true,
    proxy: { '/api': { target: process.env.IDFP_API || 'http://localhost:8080', changeOrigin: true } },
  },
});
