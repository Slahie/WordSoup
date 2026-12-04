import { rarityName } from '../game/engine';
import { comboMultiplier } from '../game/rules';
import type { ClipPlan, Moment } from './highlights';
import type { RoundRecord } from './sim';

// Suggested opening hooks and captions, built only from what actually happened
// in the recorded round: real words, real points, real rarity tiers from the
// game's dictionary. Nothing is invented, and every caption carries a plain
// disclosure that the gameplay is automated.

export interface CaptionSuggestion {
  hook: string; // on-screen opening line
  caption: string; // post text
}

export const DISCLOSURE = 'Automated gameplay: played by the Word Soup bot.';
export const HASHTAGS = ['#wordsoup', '#wordgame', '#wordpuzzle', '#spelling', '#botgameplay'];

const fmt = (n: number) => n.toLocaleString('en-US');
const up = (w: string) => w.toUpperCase();

export function fullCaption(s: CaptionSuggestion): string {
  return `${s.caption}\n\n🤖 ${DISCLOSURE}\n${HASHTAGS.join(' ')}`;
}

function forMoment(m: Moment, rec: RoundRecord): CaptionSuggestion[] {
  const out: CaptionSuggestion[] = [];
  const s = rec.summary;
  if (m.kind === 'final') {
    out.push({ hook: 'Can you beat this score?', caption: `${fmt(s.score)} points in 90 seconds, ${s.words.length} words.` });
    if (s.words.length >= 25) out.push({ hook: 'How many words can you find in 90 seconds?', caption: `The bot found ${s.words.length}. Final score ${fmt(s.score)}.` });
    const last = m.words[0];
    if (last && last.timeLeft < 2.5) out.push({ hook: 'Wait for the last second…', caption: `${up(last.word)} with ${last.timeLeft.toFixed(1)}s on the clock for +${fmt(last.points)}.` });
    if (s.goldenFound) out.push({ hook: 'It found the hidden Golden Word.', caption: `Golden Word: ${up(s.golden)} (+1,000). Final score ${fmt(s.score)}.` });
    return out;
  }
  if (m.kind === 'message') {
    const text = m.words.map((w) => up(w.word)).join(' ');
    out.push({ hook: 'It knows you are watching.', caption: `The bot stopped playing and spelled “${text}” out of alphabet soup.` });
    out.push({ hook: 'Wait for what it spells…', caption: `Word by word: ${m.words.map((w) => up(w.word)).join(', ')}.` });
    return out;
  }
  if (m.kind === 'streak') {
    const n = m.words.length;
    const secs = (m.endF - m.startF) / 60;
    out.push({ hook: 'How many words can you find in 90 seconds?', caption: `${n} words in ${secs.toFixed(1)} seconds: ${m.words.map((w) => up(w.word)).join(', ')}.` });
    if (m.words.some((w) => w.comboLevel >= 5)) out.push({ hook: 'This multiplier is ridiculous.', caption: `${n} words back to back at up to HEAT ×3.0.` });
    return out;
  }
  const w = m.words[0];
  const mult = comboMultiplier(w.comboLevel);
  const tier = w.tier > 0 ? rarityName(w.tier) : '';
  if (w.golden) out.push({ hook: 'It found the hidden Golden Word.', caption: `${up(w.word)} was this bowl's hidden Golden Word: +${fmt(w.points)} including the 1,000 bonus.` });
  if (w.timeLeft < 2.5) out.push({ hook: 'Wait for the last second…', caption: `${up(w.word)} with ${w.timeLeft.toFixed(1)}s left for +${fmt(w.points)}.` });
  if (w.word.length >= 8) out.push({ hook: 'Can you find a longer word?', caption: `${up(w.word)}: ${w.word.length} letters for ${fmt(w.points)} points.` });
  if (w.tier >= 3) out.push({ hook: "I didn't even know this was a word.", caption: `${up(w.word)} is a LEGENDARY-rarity word in Word Soup (+${fmt(w.points)}).` });
  else if (w.tier === 2) out.push({ hook: "What's the rarest word you can find?", caption: `${up(w.word)}, a RARE word, for +${fmt(w.points)}.` });
  if (w.points >= 1500) out.push({ hook: 'Wait until you see how many points this gets.', caption: `${up(w.word)}: +${fmt(w.points)} points${mult > 1 ? ` at HEAT ×${mult.toFixed(1)}` : ''}.` });
  if (mult >= 3) out.push({ hook: 'This multiplier is ridiculous.', caption: `HEAT ×3.0 turned ${up(w.word)} into ${fmt(w.points)} points.` });
  if (w.fun) out.push({ hook: `${up(w.word)}… in a bowl of soup?`, caption: `Spelled ${up(w.word)} out of alphabet pasta${tier ? ` (${tier})` : ''} for +${fmt(w.points)}.` });
  if (!out.length) out.push({ hook: 'Can you find a longer word?', caption: `${up(w.word)} for +${fmt(w.points)}.` });
  return out;
}

export function captionsForClip(rec: RoundRecord, clip: ClipPlan): CaptionSuggestion[] {
  const seen = new Set<string>();
  const out: CaptionSuggestion[] = [];
  for (const m of [clip.lead, ...clip.moments.filter((x) => x !== clip.lead)]) {
    for (const c of forMoment(m, rec)) {
      if (seen.has(c.hook)) continue;
      seen.add(c.hook);
      out.push(c);
    }
  }
  return out.slice(0, 4);
}

export function captionsForRound(rec: RoundRecord, best: Moment[]): CaptionSuggestion[] {
  const seen = new Set<string>();
  const out: CaptionSuggestion[] = [];
  const final = best.find((m) => m.kind === 'final');
  for (const m of [...(final ? [final] : []), ...best.filter((m) => m !== final).slice(0, 3)]) {
    for (const c of forMoment(m, rec)) {
      if (seen.has(c.hook)) continue;
      seen.add(c.hook);
      out.push(c);
    }
  }
  return out.slice(0, 4);
}
