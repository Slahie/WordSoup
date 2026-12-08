// Bot personalities and skill levels. The timing model here is shared by the
// planner (to estimate how long a word will take) and the cursor (to actually
// take that long), so estimates and execution agree.

export type Personality = 'normal' | 'longest' | 'rarest' | 'score' | 'multiplier' | 'speed' | 'clutch' | 'viral';
export type Skill = 'casual' | 'skilled' | 'expert' | 'master' | 'inhuman';

export const PERSONALITIES: { id: Personality; name: string; blurb: string }[] = [
  { id: 'viral', name: 'Viral Mix', blurb: 'Builds heat, then hunts long, rare and funny words, and ends on a clutch play.' },
  { id: 'longest', name: 'Longest Word', blurb: 'Takes its time to find the longest words in the bowl.' },
  { id: 'rarest', name: 'Rarest Word', blurb: 'Goes for obscure, high-rarity vocabulary.' },
  { id: 'score', name: 'Score Hunter', blurb: 'Maximises points per second, keeping the heat up.' },
  { id: 'multiplier', name: 'Multiplier Master', blurb: 'Climbs to ×3.0 with quick words, then cashes in big ones.' },
  { id: 'speed', name: 'Speedrunner', blurb: 'Fires off short words in rapid succession.' },
  { id: 'clutch', name: 'Clutch Player', blurb: 'Saves a huge word for the final second.' },
  { id: 'normal', name: 'Normal Human', blurb: 'Plays like an everyday player: simple words, human pauses, never more than 3,000 points. Ignores the skill setting.' },
];

/** The Normal Human never finishes a round above this score. */
export const NORMAL_SCORE_CAP = 3000;

/**
 * An everyday player, whatever the skill setting: slow to spot words, mostly common ones of 3 to 5 letters.
 * Words stop at 5 letters.
 */
const NORMAL_PROFILE: SkillProfile = {
  think: 1.3, thinkPerLetter: 0.14, jitter: 1.1, dragSpeed: 56, legBase: 0.09, approachA: 0.2, approachB: 0.2, hold: 0.2,
  maxLen: 5, maxTier: 1, topK: 60, beam: 8, know: [0.75, 0.1, 0, 0], longFrom: 4, longDecay: 0.45,
};

export const SKILLS: { id: Skill; name: string }[] = [
  { id: 'casual', name: 'Casual' },
  { id: 'skilled', name: 'Skilled' },
  { id: 'expert', name: 'Expert' },
  { id: 'master', name: 'Master' },
  { id: 'inhuman', name: 'Inhuman' },
];

export interface SkillProfile {
  /** Seconds spent "reading the bowl" before each word, plus per letter of the chosen word. */
  think: number;
  thinkPerLetter: number;
  /** Random extra think time (uniform 0..jitter). */
  jitter: number;
  /** Drag speed between letters, world px per second (1 world px = 4 screen px at 1080p). */
  dragSpeed: number;
  /** Pause-ish time added to each letter-to-letter leg. */
  legBase: number;
  /** Fitts' law approach: a + b * log2(1 + d / 6). */
  approachA: number;
  approachB: number;
  /** Hold on the last letter before releasing. */
  hold: number;
  maxLen: number;
  maxTier: number;
  /** Candidate words examined spatially per decision. */
  topK: number;
  beam: number;
  /**
   * Vocabulary: the chance a player of this skill knows (and would spot) a word of each rarity tier,
   * shrinking by `longDecay` for every letter beyond `longFrom`. Each bot seed knows a different subset.
   */
  know: [number, number, number, number];
  longFrom: number;
  longDecay: number;
}

export const SKILL_PROFILES: Record<Skill, SkillProfile> = {
  casual: { think: 1.25, thinkPerLetter: 0.12, jitter: 0.7, dragSpeed: 62, legBase: 0.075, approachA: 0.16, approachB: 0.17, hold: 0.16, maxLen: 7, maxTier: 1, topK: 70, beam: 8, know: [0.85, 0.25, 0.05, 0], longFrom: 5, longDecay: 0.5 },
  skilled: { think: 0.8, thinkPerLetter: 0.085, jitter: 0.45, dragSpeed: 80, legBase: 0.06, approachA: 0.12, approachB: 0.14, hold: 0.12, maxLen: 9, maxTier: 2, topK: 160, beam: 12, know: [0.92, 0.45, 0.14, 0.03], longFrom: 6, longDecay: 0.55 },
  expert: { think: 0.5, thinkPerLetter: 0.06, jitter: 0.3, dragSpeed: 98, legBase: 0.05, approachA: 0.1, approachB: 0.115, hold: 0.1, maxLen: 11, maxTier: 3, topK: 300, beam: 16, know: [0.96, 0.62, 0.28, 0.1], longFrom: 7, longDecay: 0.62 },
  master: { think: 0.32, thinkPerLetter: 0.045, jitter: 0.2, dragSpeed: 118, legBase: 0.042, approachA: 0.085, approachB: 0.1, hold: 0.085, maxLen: 13, maxTier: 3, topK: 480, beam: 20, know: [0.98, 0.85, 0.55, 0.3], longFrom: 9, longDecay: 0.75 },
  inhuman: { think: 0.14, thinkPerLetter: 0.02, jitter: 0.08, dragSpeed: 150, legBase: 0.03, approachA: 0.07, approachB: 0.08, hold: 0.06, maxLen: 15, maxTier: 3, topK: 700, beam: 24, know: [1, 1, 1, 1], longFrom: 15, longDecay: 1 },
};

/** How a personality bends the skill profile (speed and patience). */
export const PERSONALITY_TEMPO: Record<Personality, { think: number; speed: number }> = {
  viral: { think: 1, speed: 1 },
  longest: { think: 1.45, speed: 0.92 },
  rarest: { think: 1.3, speed: 0.95 },
  score: { think: 1, speed: 1 },
  multiplier: { think: 0.95, speed: 1.05 },
  speed: { think: 0.55, speed: 1.3 },
  clutch: { think: 1, speed: 1 },
  normal: { think: 1, speed: 1 },
};

export interface BotConfig {
  personality: Personality;
  skill: Skill;
  /** Seed for the bot's own choices (hesitation, curve shapes); independent of the bowl seed. */
  seed: number;
  /** Seconds of the round the bot waits, hands off, before playing (the interactive challenge's countdown). */
  startDelay?: number;
  /** Stretches the beats between the words of a message (1 = normal), so each word can be read. */
  messagePace?: number;
  /**
   * What a session video asks of the bot instead of ordinary play. 'quiet': no hidden messages. 'clear': use up every
   * letter (the bowl never refills). 'customer': serve the order tickets, after a few wrong dishes. 'run': the real Speedrun mode.
   */
  job?: 'quiet' | 'clear' | 'customer' | 'run';
}

export function effectiveProfile(cfg: BotConfig): SkillProfile {
  if (cfg.personality === 'normal') return { ...NORMAL_PROFILE };
  const p = SKILL_PROFILES[cfg.skill];
  const t = PERSONALITY_TEMPO[cfg.personality];
  const out = { ...p, think: p.think * t.think, thinkPerLetter: p.thinkPerLetter * t.think, dragSpeed: p.dragSpeed * t.speed };
  // A rare-word specialist has read the dictionary; a long-word specialist spots long words more easily.
  if (cfg.personality === 'rarest') out.know = p.know.map((k, i) => (i === 0 ? k : Math.min(1, k * 1.8 + 0.05))) as SkillProfile['know'];
  if (cfg.personality === 'longest') {
    out.longFrom = p.longFrom + 1;
    out.longDecay = Math.min(1, p.longDecay + 0.12);
    out.maxLen = Math.min(15, p.maxLen + 1);
  }
  // Quick hands, so a whole bowl fits in a short video without cutting between words.
  if (cfg.job === 'clear' || cfg.job === 'run') Object.assign(out, { dragSpeed: out.dragSpeed * 1.25, legBase: out.legBase * 0.7, approachA: p.approachA * 0.8, approachB: p.approachB * 0.8 });
  return out;
}

/** Seconds to find a word of this length in the bowl (long words take disproportionately longer to spot). */
export function findTime(p: SkillProfile, len: number): number {
  const extra = Math.max(0, len - 6);
  return p.think + p.thinkPerLetter * len + p.thinkPerLetter * 2.5 * extra * extra;
}

export function approachTime(p: SkillProfile, d: number): number {
  return p.approachA + p.approachB * Math.log2(1 + d / 6);
}

export function legTime(p: SkillProfile, len: number): number {
  return p.legBase + len / p.dragSpeed;
}
