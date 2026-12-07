// Builds the versioned game dictionary from SCOWL (via the wordlist-english package).
//
// Output: public/data/words-v1.txt
//   Lines starting with '#' switch the rarity tier for the words that follow:
//   #0 common (SCOWL 10/20/35), #1 uncommon (40/50), #2 rare (55/60), #3 legendary (70)
//   A final '#G' section lists starter word candidates (common 6-9 letter words).
//
// The output is committed so ranked play never depends on an npm install.
// Changing this file's logic means bumping DICTIONARY_VERSION in src/game/rules.ts.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const LEVELS = [10, 20, 35, 40, 50, 55, 60, 70];
const DIALECTS = ['english', 'american', 'british', 'canadian'];
const tierOf = (level) => (level <= 35 ? 0 : level <= 50 ? 1 : level <= 60 ? 2 : 3);

// Slurs and hateful terms are never valid words in Word Soup.
const BLOCK = new Set(
  readFileSync(new URL('./blocklist.txt', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s && !s.startsWith('//')),
);
// Inflected forms of blocked stems.
const blocked = (w) =>
  BLOCK.has(w) ||
  [...BLOCK].some((b) => b.length >= 4 && (w === b + 's' || w === b + 'es' || w === b + 'ed' || w === b + 'y'));

const best = new Map(); // word -> lowest (most common) SCOWL level
for (const dialect of DIALECTS) {
  for (const level of LEVELS) {
    const words = require(`wordlist-english/${dialect}-words-${level}.json`);
    for (const w of words) {
      if (!/^[a-z]{3,15}$/.test(w)) continue; // lowercase only: drops proper nouns and abbreviations
      if (blocked(w)) continue;
      const prev = best.get(w);
      if (prev === undefined || level < prev) best.set(w, level);
    }
  }
}

const tiers = [[], [], [], []];
for (const [w, level] of best) tiers[tierOf(level)].push(w);
tiers.forEach((t) => t.sort());

// starter word candidates: familiar 6-9 letter words, not plurals, no awkward letters.
const golden = [...best]
  .filter(([w, level]) => level <= 20 && w.length >= 6 && w.length <= 9)
  .map(([w]) => w)
  .filter((w) => !/[qxzj]/.test(w))
  .filter((w) => !(w.endsWith('s') && !w.endsWith('ss')))
  .sort();

let out = '';
tiers.forEach((t, i) => {
  out += `#${i}\n${t.join('\n')}\n`;
});
out += `#G\n${golden.join('\n')}\n`;
writeFileSync(new URL('../public/data/words-v1.txt', import.meta.url), out);
console.log(
  `words: ${best.size} (common ${tiers[0].length}, uncommon ${tiers[1].length}, rare ${tiers[2].length}, legendary ${tiers[3].length}); golden candidates: ${golden.length}`,
);
