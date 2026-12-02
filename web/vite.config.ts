import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// В разработке фронтенд обращается к API через прокси, поэтому CORS не нужен.
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    // Для проверки в Telegram через HTTPS-туннель укажите его хост: DEV_TUNNEL_HOST=xxxx.trycloudflare.com npm run dev
    allowedHosts: process.env.DEV_TUNNEL_HOST ? [process.env.DEV_TUNNEL_HOST] : [],
    proxy: {
      '/api': 'http://localhost:3000',
      '/uploads': 'http://localhost:3000',
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
