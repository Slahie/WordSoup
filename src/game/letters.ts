import { dcos, dhypot, dsin } from './dmath';
import { Rng, stream } from './rng';
import { CONTAIN_RADIUS, LETTER_COUNT, LETTER_RADIUS, letterBonus } from './rules';

export const VOWELS = 'AEIOU';
export const VOWEL_KEYS = 'AEIOU';
export const VOWEL_W = [8.2, 11.0, 7.2, 7.4, 3.6];
export const CONS_KEYS = 'RTNSLCDPMHGBFYWKVXZJQ';
//                     R    T    N    S    L    C    D    P    M    H    G    B    F    Y    W    K    V    X    Z    J     Q
// Rules v2: a little more H, M, G, B, Y, W, K, V and X, so everyday words like HAVE, KNOW, WILL and NEVER turn up more often.
export const CONS_W = [6.8, 7.0, 6.6, 6.6, 5.4, 4.2, 4.2, 3.0, 3.4, 4.2, 2.8, 2.2, 2.0, 2.6, 2.4, 1.6, 1.9, 0.4, 0.3, 0.25, 0.2];
const HARD = 'QZXJ';
const MAX_EACH = 7;
const MAX_HARD_IN_BOWL = 2;
const VOWEL_SHARE = 0.4;

export const isVowel = (ch: string) => VOWELS.includes(ch);

export interface LetterSpawn {
  ch: string;
  x: number; y: number; vx: number; vy: number; a: number;
  shape: number;
}

export interface BowlSetup {
  letters: LetterSpawn[];
  golden: string; // '' when the mode has no Golden Word
  replacements: string[]; // fixed sequence: identical for every player of the same seed
}

function drawLetter(rng: Rng, vowel: boolean, counts: Map<string, number>, allowHard: () => boolean): string {
  for (let tries = 0; tries < 64; tries++) {
    const ch = vowel ? rng.weighted(VOWEL_KEYS, VOWEL_W) : rng.weighted(CONS_KEYS, CONS_W);
    if ((counts.get(ch) ?? 0) >= MAX_EACH) continue;
    if (HARD.includes(ch) && !allowHard()) continue;
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
    return ch;
  }
  const fallback = vowel ? 'E' : 'T';
  counts.set(fallback, (counts.get(fallback) ?? 0) + 1);
  return fallback;
}

/** Starting letters: ~40% vowels, weighted consonants, few hard letters, Golden Word guaranteed present. */
export function startingLetters(rng: Rng, golden: string): string[] {
  const letters = golden.toUpperCase().split('');
  const counts = new Map<string, number>();
  for (const ch of letters) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let hard = letters.filter((c) => HARD.includes(c)).length;
  const allowHard = () => {
    if (hard >= MAX_HARD_IN_BOWL) return false;
    hard++;
    return true;
  };
  const vowelsNow = letters.filter(isVowel).length;
  const needV = Math.max(0, Math.round(LETTER_COUNT * VOWEL_SHARE) - vowelsNow);
  const needC = LETTER_COUNT - letters.length - needV;
  for (let i = 0; i < needV; i++) letters.push(drawLetter(rng, true, counts, allowHard));
  for (let i = 0; i < needC; i++) letters.push(drawLetter(rng, false, counts, allowHard));
  // A Q without a U is a dead letter.
  if (letters.includes('Q') && !letters.includes('U')) {
    const i = letters.findIndex((c, k) => k >= golden.length && isVowel(c));
    if (i >= 0) letters[i] = 'U';
  }
  return rng.shuffle(letters);
}

/** Replacement letters come from a fixed seeded queue, balanced in blocks of 2 vowels + 3 consonants. */
export function replacementSequence(rng: Rng, length = 600): string[] {
  const out: string[] = [];
  let lastHard = -999;
  const counts = new Map<string, number>();
  while (out.length < length) {
    const block = rng.shuffle([true, true, false, false, false]);
    for (const vowel of block) {
      counts.clear();
      const i = out.length;
      const ch = drawLetter(rng, vowel, counts, () => i - lastHard >= 30);
      if (HARD.includes(ch)) lastHard = i;
      out.push(ch);
    }
  }
  return out;
}

function placeLetters(rng: Rng, letters: string[]): LetterSpawn[] {
  const r = LETTER_RADIUS;
  const lim = CONTAIN_RADIUS - r - 0.5;
  const placed: LetterSpawn[] = [];
  for (const ch of letters) {
    let minD = 2 * r + 0.4;
    let best = { x: 0, y: 0 }, bestClear = -Infinity;
    for (let attempt = 0; attempt < 600; attempt++) {
      if (attempt > 0 && attempt % 150 === 0) minD *= 0.96;
      const ang = rng.next() * Math.PI * 2;
      const rad = Math.sqrt(rng.next()) * lim;
      const x = dcos(ang) * rad, y = dsin(ang) * rad;
      let clear = Infinity;
      for (const p of placed) {
        const d = dhypot(p.x - x, p.y - y);
        if (d < clear) clear = d;
      }
      if (clear > bestClear) {
        bestClear = clear;
        best = { x, y };
      }
      if (clear >= minD) break;
    }
    placed.push({
      ch,
      x: best.x, y: best.y,
      vx: rng.range(-2, 2), vy: rng.range(-2, 2),
      a: rng.range(-0.25, 0.25),
      shape: rng.range(0, Math.PI * 2),
    });
  }
  return placed;
}

export function chooseGolden(rng: Rng, candidates: readonly string[]): string {
  return candidates.length ? rng.pick(candidates) : '';
}

/** The most golden letters in the bowl together. A kitchen with more serves the rest as golden ones are used. */
export const GOLD_AT_ONCE = 30;

/** Which starting letters turn golden. Only easy letters, and each level keeps the ones before it. */
export function goldLetterIndexes(seed: number, letters: readonly LetterSpawn[], count: number): number[] {
  if (!count) return [];
  const easy = letters.flatMap((l, i) => (letterBonus(l.ch) ? [] : [i]));
  return stream(seed, 'gold-letters').shuffle(easy).slice(0, Math.min(count, GOLD_AT_ONCE));
}

/** Everything about a bowl that must be identical for every player of a seed. */
export function createBowl(seed: number, goldenCandidates: readonly string[] | null): BowlSetup {
  const golden = goldenCandidates ? chooseGolden(stream(seed, 'golden'), goldenCandidates).toUpperCase() : '';
  const letters = startingLetters(stream(seed, 'letters'), golden);
  return {
    letters: placeLetters(stream(seed, 'layout'), letters),
    golden,
    replacements: replacementSequence(stream(seed, 'replacements')),
  };
}
