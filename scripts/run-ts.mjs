import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [entry, ...args] = process.argv.slice(2);
const { outputFiles } = await build({
  entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm', packages: 'external',
  loader: { '.txt': 'text' },
  // Vite-only build variables are absent in Node.
  define: { 'import.meta.env': '{}' },
});
// Keep import.meta.url relative to scripts/ and preserve npm dependency resolution.
const directory = await mkdtemp('scripts/.run-');
const file = join(directory, '..', `${directory.split(/[\\/]/).at(-1)}.mjs`);
try {
  await writeFile(file, outputFiles[0].contents);
  const result = spawnSync(process.execPath, [file, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(file, { force: true });
  await rmdir(directory);
}
