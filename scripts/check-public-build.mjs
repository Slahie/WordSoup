// Fails the public build if any Soup Studio code made it into dist/.
// The studio must only exist in the dev server and the private studio build.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = new URL('../dist/', import.meta.url);
const markers = ['__studio', 'Soup Studio', 'SOUP STUDIO', 'studio-gate', 'mediabunny', 'AUTOMATED GAMEPLAY', 'soup_studio'];
const files = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(js|css|html)$/.test(e.name)) files.push(p);
  }
};
walk(fileURLToPath(dir));
const hits = [];
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  for (const m of markers) if (text.includes(m)) hits.push(`${f}: ${m}`);
}
if (hits.length) {
  console.error('Public build contains Soup Studio code:\n  ' + hits.join('\n  '));
  process.exit(1);
}
console.log(`Public build check: ${files.length} files, no Soup Studio code.`);
