import { Rng } from '../../game/rng';
import { AWKWARD, letterCounts, type Lexicon } from './lexicon';

// Clear the Bowl: splits every letter in the bowl into words, so that serving them all leaves nothing but broth.
// Hard letters are placed first, the words stay balanced between vowels and consonants, and the last few letters
// are solved exactly.

const VOWELS = new Set([...'aeiou'].map((c) => c.charCodeAt(0) - 97));
/** Hardest to place first. */
const HARD = [...'qjzxvkwfbygmphcdulntrsoaie'].map((c) => c.charCodeAt(0) - 97);
const EXACT_FROM = 15;
const TRIES = 60;

/** Words using every letter but one hard one (when `leave` is 1), none of them in `used`. Null when no split turns up. */
export function splitLetters(lex: Lexicon, letters: readonly string[], leave: 0 | 1, seed: number, used: ReadonlySet<string>): string[] | null {
  const all = letterCounts(letters);
  const rng = new Rng(seed);
  if (leave) {
    const k = HARD.find((h) => all.counts[h] > 0);
    if (k === undefined) return null;
    if (!--all.counts[k]) all.mask &= ~(1 << k);
  }
  const total = letters.length - leave;
  if (!total) return [];
  // Words people know if they are enough, then rarer ones.
  for (const maxTier of [1, 3]) {
    const by: number[][] = Array.from({ length: 26 }, () => []);
    for (let L = 3; L <= 8; L++) {
      for (const i of lex.byLength[L]) {
        if (lex.tier[i] > maxTier || used.has(lex.words[i]) || AWKWARD.has(lex.words[i]) || !lex.formable(i, all.counts, all.mask)) continue;
        for (let k = 0; k < 26; k++) if (lex.mask[i] & (1 << k)) by[k].push(i);
      }
    }
    for (let t = 0; t < TRIES; t++) {
      const words = attempt(lex, by, all.counts.slice(), total, rng);
      if (words) return words.map((i) => lex.words[i]);
    }
  }
  return null;
}

const maskOf = (c: Uint8Array) => c.reduce((m, n, k) => (n ? m | (1 << k) : m), 0);

function attempt(lex: Lexicon, by: number[][], left: Uint8Array, total: number, rng: Rng): number[] | null {
  const chosen: number[] = [];
  const take = (i: number, n: 1 | -1) => {
    for (let k = 0; k < 26; k++) left[k] -= n * lex.counts[i * 26 + k];
    total -= n * lex.len[i];
  };
  while (total > EXACT_FROM) {
    const hard = HARD.find((k) => left[k] > 0)!;
    const mask = maskOf(left), list = by[hard];
    let best = -1, top = -Infinity;
    for (let n = 0, seen = 0; n < 1500 && seen < 60; n++) {
      const i = list.length ? list[rng.int(list.length)] : -1;
      if (i < 0) return null;
      if (chosen.includes(i) || !lex.formable(i, left, mask) || total - lex.len[i] < 3) continue;
      seen++;
      let vowels = 0;
      for (const k of VOWELS) vowels += left[k] - lex.counts[i * 26 + k];
      const score = lex.common[i] * 1.2 + (lex.tier[i] === 0 ? 0.6 : 0) + Math.min(lex.len[i], 6) * 0.25 - Math.abs(vowels / (total - lex.len[i]) - 0.4) * 12 + rng.next() * 0.5;
      if (score > top) [best, top] = [i, score];
    }
    if (best < 0) return null;
    chosen.push(best);
    take(best, 1);
  }
  let nodes = 0;
  const finish = (): boolean => {
    if (!total) return true;
    if (total < 3 || ++nodes > 400) return false;
    const hard = HARD.find((k) => left[k] > 0)!;
    const mask = maskOf(left);
    const fits = by[hard].filter((i) => lex.formable(i, left, mask) && !chosen.includes(i) && (total === lex.len[i] || total - lex.len[i] >= 3));
    fits.sort((a, b) => lex.common[b] - lex.common[a] || lex.tier[a] - lex.tier[b] || lex.len[b] - lex.len[a]);
    for (const i of fits) {
      chosen.push(i);
      take(i, 1);
      if (finish()) return true;
      take(i, -1);
      chosen.pop();
    }
    return false;
  };
  return finish() ? chosen : null;
}
