import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  root: path.resolve(__dirname, 'companion'),
  base: '/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, './src/shared'),
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'src-tauri/companion-dist'),
    emptyOutDir: true,
    target: 'es2021',
  },
  server: {
    port: 5174,
    host: '0.0.0.0',
    proxy: {
      '/api': 'http://127.0.0.1:17842',
      '/ws': {
        target: 'ws://127.0.0.1:17842',
        ws: true,
      },
    },
  },
});
