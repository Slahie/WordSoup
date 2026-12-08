import { rarityName } from '../game/engine';
import { COMBO_MESSAGES, PHASES, comboMultiplier, goldMultiplier, type WordScore } from '../game/rules';
import type { FoundWord, SessionEvent, WordStatus } from '../game/session';

// What the game HUD says in response to gameplay. Shared by the React game
// screen and Soup Studio's recording compositor, so footage always shows the
// exact same text as the real game.

export type FeedbackKind = 'bad' | 'good' | 'gold' | 'info';

export interface PopupModel {
  text: string;
  sub?: string;
  kind: 'good' | 'gold';
}

export interface BannerModel {
  text: string;
  sub?: string;
  big?: boolean;
  stay?: boolean;
  top?: boolean;
}

export const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export const READY_BANNER: BannerModel = { text: 'READY…', big: true, stay: true };
export const COOK_BANNER: BannerModel = { text: 'COOK!', big: true };
export const TIMES_UP_BANNER: BannerModel = { text: "TIME'S UP!", big: true, stay: true };
export const CLEARED_BANNER: BannerModel = { text: 'BOWL CLEARED!', stay: true };
export const RESCUE_BANNER: BannerModel = { text: 'FRESH LETTERS!', sub: 'So you can finish', top: true };
/** The READY banner stays this long before the clock starts. */
export const READY_SECONDS = 1.3;
/** Time between TIME'S UP and the results screen. */
export const RESULTS_DELAY_SECONDS = 1.9;
export const DOUBLE_BANNER: BannerModel = { text: '2X', sub: 'DOUBLE POINTS', big: true };
export const HINT_TEXT = 'Press a letter and drag across others';

const goldTag = (goldLetters: number) => `GOLDEN ×${goldMultiplier(goldLetters)}`;

/** The floating "+points" over the bowl. */
export function wordPopup(found: FoundWord, score: WordScore): PopupModel {
  const tags = [
    score.double ? '2X' : '',
    score.goldLetters ? goldTag(score.goldLetters) : '',
    found.tier > 0 ? rarityName(found.tier) : '',
    score.comboMult > 1 ? `HEAT ×${score.comboMult.toFixed(1)}` : '',
    score.salt ? `SALT +${score.salt}` : '',
  ].filter(Boolean).join(' ');
  return { text: `+${found.points}`, sub: tags || undefined, kind: score.double || score.goldLetters || found.tier >= 2 ? 'gold' : 'good' };
}

/** Banner for a served word that raised the heat. */
export function wordBanner(comboUp: boolean, comboLevel: number): BannerModel | null {
  if (comboUp && COMBO_MESSAGES[comboLevel]) return { text: COMBO_MESSAGES[comboLevel], sub: `HEAT ×${comboMultiplier(comboLevel).toFixed(1)}`, top: true };
  if (comboUp && comboLevel > 5) return { text: `HEAT ×${comboMultiplier(comboLevel)}!`, top: true };
  return null;
}

export function phaseBanner(index: number): BannerModel {
  return { text: `${PHASES[index].name}!`, sub: index === 2 ? 'Hold on to your spoon' : 'The soup is heating up', top: true };
}

/** The result line under the HUD (shown when not dragging). */
export function feedbackFor(e: SessionEvent): { text: string; kind: FeedbackKind } | null {
  switch (e.type) {
    case 'word':
      return { text: `${e.found.word.toUpperCase()} +${e.found.points}`, kind: e.score.goldLetters || e.found.tier >= 2 ? 'gold' : 'good' };
    case 'reject': {
      if (e.reason === 'short') return { text: 'TOO SHORT', kind: 'info' };
      const msg = e.reason === 'invalid' ? 'NOT IN THE COOKBOOK' : 'ALREADY SERVED';
      return { text: e.comboLost ? `${msg} · HEAT LOST` : msg, kind: 'bad' };
    }
    case 'combo-expired':
      return { text: 'THE HEAT COOLED OFF', kind: 'info' };
    default:
      return null;
  }
}

/** A speedrun counts letters: points and heat don't matter there, so its HUD leaves them out. */
export const runPopup = (letters: number): PopupModel => ({ text: `-${letters}`, kind: 'good' });
export function runFeedback(e: SessionEvent): { text: string; kind: FeedbackKind } | null {
  if (e.type === 'word') return { text: e.found.word.toUpperCase(), kind: 'good' };
  return e.type === 'reject' ? feedbackFor({ ...e, comboLost: false }) : null;
}

/** "+175 · RARE · HEAT ×2.0" under the word being spelled. */
export function potentialParts(selecting: boolean, potential: number, status: WordStatus, tier: number, nextCombo: number, goldLetters = 0): string[] | null {
  if (!selecting || potential <= 0) return null;
  const parts = [`+${potential}`];
  if (goldLetters) parts.push(goldTag(goldLetters));
  if (status === 'valid') {
    if (tier > 0) parts.push(rarityName(tier));
    if (nextCombo > 1) parts.push(`HEAT ×${comboMultiplier(nextCombo).toFixed(1)}`);
  }
  return parts;
}
