import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/client', emptyOutDir: true },
  server: {
    proxy: {
      '/api/explore/live': {target:'http://127.0.0.1:8787',ws:true},
      '/api': 'http://127.0.0.1:8787',
      '/privacy': 'http://127.0.0.1:8787',
      '/terms': 'http://127.0.0.1:8787',
      '/guidelines': 'http://127.0.0.1:8787',
      '/contact': 'http://127.0.0.1:8787',
      '/auth': 'http://127.0.0.1:8787',
      '/mcp': 'http://127.0.0.1:8787',
    },
  },
});
