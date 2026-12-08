import type { Dictionary } from './dictionary';
import type { Rng } from './rng';

// Speedrun: empty a full bowl as fast as possible. Served letters are not replaced, so sooner or later the letters
// left over spell nothing. Then the kitchen drops in the few letters that make a word again: every run can be
// finished, and getting stuck costs time. Part of the deterministic game: the verifier replays the same rescues.

/** A run still going after this long ends without a time. */
export const SPEEDRUN_SECONDS = 600;
/** The slowest run the leaderboard takes. Checking a longer one costs the verifier more CPU than it is allowed. */
export const SPEEDRUN_RANKED_SECONDS = 300;
/** With this few letters left, going RESCUE_SECONDS without a word brings fresh letters too. */
export const RESCUE_LETTERS = 12;
export const RESCUE_SECONDS = 10;

const CODE_A = 65;
const count = (letters: readonly string[]): Int8Array => {
  const counts = new Int8Array(26);
  for (const ch of letters) counts[ch.charCodeAt(0) - CODE_A]++;
  return counts;
};

/** How many of the word's letters are in the bowl. */
function covered(word: string, counts: Int8Array): number {
  let hits = 0;
  const left = counts.slice();
  for (let i = 0; i < word.length; i++) if (left[word.charCodeAt(i) - 97]-- > 0) hits++;
  return hits;
}

/** The bowl still spells an everyday word that hasn't been served. */
export function canMakeWord(dict: Dictionary, letters: readonly string[], served: ReadonlySet<string>): boolean {
  const counts = count(letters);
  return dict.everyday.some((word) => word.length <= letters.length && covered(word, counts) === word.length && !served.has(word));
}

/** The letters missing from the short everyday word that uses up the most of what is left. Short, so it is easy to spot. */
export function rescueLetters(dict: Dictionary, letters: readonly string[], served: ReadonlySet<string>, rng: Rng): string[] {
  const counts = count(letters);
  let best: string[] = [], least = Infinity;
  for (const word of dict.everyday) {
    const hits = covered(word, counts);
    const missing = word.length - hits;
    if (!missing || word.length > 4 || served.has(word)) continue;
    const cost = (letters.length - hits) * 3 + missing;
    if (cost > least) continue;
    if (cost < least) { least = cost; best = []; }
    best.push(word);
  }
  const left = counts.slice();
  return [...rng.pick(best).toUpperCase()].filter((ch) => left[ch.charCodeAt(0) - CODE_A]-- <= 0);
}

/** A run time the way LiveSplit writes it: 9.07, 58.30, 1:04.52. Hundredths are cut, not rounded. */
export function splitTime(ms: number): { main: string; decimals: string } {
  const hundredths = Math.floor(ms / 10);
  const seconds = Math.floor(hundredths / 100);
  const minutes = Math.floor(seconds / 60);
  return {
    main: minutes ? `${minutes}:${String(seconds % 60).padStart(2, '0')}` : String(seconds),
    decimals: `.${String(hundredths % 100).padStart(2, '0')}`,
  };
}
export const fmtRun = (ms: number) => { const t = splitTime(ms); return t.main + t.decimals; };
