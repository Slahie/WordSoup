import { build } from 'esbuild';

await build({
  entryPoints: ['server/supabase.ts'],
  outfile: 'supabase/functions/wordsoup/index.ts',
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  loader: { '.txt': 'text' },
  legalComments: 'inline',
});
