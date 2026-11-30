import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // host: true lets you open the dev server from a phone on the same network for touch playtesting.
  server: { host: true },
});
