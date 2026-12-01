import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { soupStudioAuth } from './vite/studioAuth.ts';

// Soup Studio (the private content tool) exists only in:
//   * the dev server (`npm run dev`), and
//   * the private studio build (`npm run studio`, served on localhost only).
// The public build (`npm run build`) compiles it out entirely: __SOUP_STUDIO__
// is false there, so the studio code is never shipped to players.
export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const studioBuild = mode === 'studio';
  const studio = (command === 'serve' && !isPreview) || studioBuild;
  return {
    plugins: [
      react(),
      ...(studio ? [soupStudioAuth({ key: env.SOUP_STUDIO_KEY, protect: ['/src/studio/', '/assets/studio/'] })] : []),
    ],
    define: {
      __SOUP_STUDIO__: JSON.stringify(studio),
      ...(studioBuild ? {
        'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(''),
        'import.meta.env.VITE_SUPABASE_PUBLIC_KEY': JSON.stringify(''),
      } : {}),
    },
    // host: true lets you open the dev server from a phone on the same network for touch playtesting.
    // (Soup Studio itself only unlocks from this computer.)
    server: { host: true, proxy: { '/api': 'http://127.0.0.1:8788' } },
    preview: studioBuild ? { host: 'localhost', port: 4174, strictPort: true } : undefined,
    optimizeDeps: { include: ['mediabunny'] },
    build: studioBuild
      ? {
          outDir: 'dist-studio',
          chunkSizeWarningLimit: 1500, // the studio chunk carries the video muxer; it is a local developer tool
          rollupOptions: {
            output: {
              chunkFileNames: (c: { moduleIds?: string[]; facadeModuleId?: string | null }) =>
                [c.facadeModuleId ?? '', ...(c.moduleIds ?? [])].some((id) => /[\\/]src[\\/]studio[\\/]|mediabunny/.test(id))
                  ? 'assets/studio/[name]-[hash].js'
                  : 'assets/[name]-[hash].js',
            },
          },
        }
      : undefined,
  };
});
