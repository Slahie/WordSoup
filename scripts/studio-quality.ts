// Highlight-quality distribution over many headless rounds (calibration report).
import { readFileSync } from 'node:fs';
import { Dictionary } from '../src/game/dictionary';
import { Lexicon } from '../src/studio/bot/lexicon';
import { simulateRound } from '../src/studio/sim';
import { detectMoments, roundQuality } from '../src/studio/highlights';
import { DEFAULT_WEIGHTS } from '../src/studio/scoring';
import type { Personality, Skill } from '../src/studio/bot/profile';

const dict = Dictionary.parse(readFileSync(new URL('../public/data/words-v1.txt', import.meta.url), 'utf8'));
const lex = new Lexicon(dict);
const n = Number(process.argv[2] ?? 12);
const skill = (process.argv[3] ?? 'expert') as Skill;
for (const p of ['viral', 'score', 'speed', 'longest'] as Personality[]) {
  const qs: number[] = [];
  const tops: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await simulateRound(dict, lex, { seed: 1000 + i * 7919, bot: { personality: p, skill, seed: 50 + i } });
    const m = detectMoments(r, DEFAULT_WEIGHTS);
    qs.push(roundQuality(m));
    if (i < 3) tops.push(`${m[0].quality} ${m[0].title}`);
  }
  qs.sort((a, b) => a - b);
  const pct = (k: number) => qs[Math.min(qs.length - 1, Math.floor(k * qs.length))];
  console.log(`${p.padEnd(8)} min ${qs[0]}  p25 ${pct(0.25)}  median ${pct(0.5)}  p75 ${pct(0.75)}  max ${qs[qs.length - 1]}  pass@80 ${qs.filter((q) => q >= 80).length}/${n}`);
  for (const t of tops) console.log(`           ${t}`);
}
