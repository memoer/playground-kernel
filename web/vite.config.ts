import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const apiPaths = ['/me', '/conversations', '/health'];
const devApi = { target: 'http://127.0.0.1:3000', changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: Object.fromEntries(apiPaths.map((path) => [path, devApi])),
  },
  test: {
    globals: true,
    include: ['test/**/*.spec.ts'],
  },
});
