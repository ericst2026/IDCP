import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

// research papers linked from the docs: d:/…/IDCP/papers/<file>.pdf is served at /papers/<file>.pdf
const papersDir = path.resolve(__dirname, '../papers');
const papers = () => ({
  name: 'idfp-papers',
  configureServer(server) {
    server.middlewares.use('/papers', (req, res, next) => {
      const name = decodeURIComponent((req.url || '').split('?')[0]).replace(/^\/+/, '');
      const file = path.join(papersDir, name);
      if (!name || !file.startsWith(papersDir + path.sep) || !fs.existsSync(file)) return next();
      res.setHeader('Content-Type', name.endsWith('.pdf') ? 'application/pdf' : 'text/plain; charset=utf-8');
      fs.createReadStream(file).pipe(res);
    });
  },
});

// UI on :5280; API calls are proxied to the control plane (docker compose publishes it on :8080).
export default defineConfig({
  plugins: [react(), papers()],
  server: {
    host: '127.0.0.1',
    port: 5280,
    strictPort: true,
    proxy: { '/api': { target: process.env.IDFP_API || 'http://localhost:8080', changeOrigin: true } },
  },
});
