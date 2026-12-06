import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { soupStudioAuth } from './vite/studioAuth.ts';

// Fonts are otherwise found only after the CSS is parsed and text is laid out, which put them
// last on first load. Preload the Latin files the title screen uses.
function preloadFonts(): Plugin {
  return {
    name: 'wordsoup-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        return Object.keys(ctx.bundle ?? {})
          .filter((file) => /(press-start-2p|pixelify-sans)-latin-(400|600)-normal-[\w-]+\.woff2$/.test(file))
          .map((file) => ({
            tag: 'link', injectTo: 'head' as const,
            attrs: { rel: 'preload', href: `/${file}`, as: 'font', type: 'font/woff2', crossorigin: 'anonymous' },
          }));
      },
    },
  };
}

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
      preloadFonts(),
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
