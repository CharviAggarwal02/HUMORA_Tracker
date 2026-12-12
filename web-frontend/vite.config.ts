import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('error', (_error, _request, response) => {
            if (response && 'writeHead' in response && !response.headersSent && !response.writableEnded) {
              response.writeHead(502, {'Content-Type':'application/json'});
              response.end(JSON.stringify({error:'HUMORA API unavailable. Check the backend on port 4000.'}));
            }
          });
        }
      }
    }
  }
});
