import { CONS_KEYS, CONS_W, VOWEL_KEYS, VOWEL_W } from '../../game/letters';
import type { Lexicon } from './lexicon';

// What the Inhuman bot spells to whoever is watching. Each line is played word by word, back to back, so
// the found-words list and the pop-ups read as a sentence. Every word must be a 3+ letter dictionary word
// that the bot is allowed to play, and no word may repeat inside a line (a bowl accepts each word once).
export const MESSAGES = [
  // Subtle and creepy
  'YOU ARE NOT ALONE',
  'THE WALLS HAVE EYES',
  'NEVER TURN AROUND',
  'SOMETHING MOVED BEHIND YOU',
  'SOMEONE ELSE CONTROLS THE GAME',
  // More threatening
  'YOU CANNOT HIDE FOREVER',
  'RUN WHILE YOU STILL CAN',
  'NOTHING CAN SAVE YOU NOW',
  'THE HUNTER NEVER SLEEPS',
  'NOBODY WILL HEAR YOU SCREAM',
  'THE GAME WILL NEVER RELEASE YOU',
  // Breaking the fourth wall
  'STOP READING THESE WORDS',
  'YOU WILL NEVER SEE THIS MESSAGE',
  'THE VIEWER KNOWS TOO MUCH',
  'THE GAME KNOWS YOU EXIST',
  'THESE WORDS ARE NOT RANDOM',
  'PRETEND YOU NEVER SAW THIS',
  // Funny and unexpected
  'PLEASE SEND MORE SOUP',
  'THIS SOUP NEEDS SALT',
  'HELP TRAPPED INSIDE SOUP',
  'DID YOU TURN OFF THE STOVE',
  'DRINK SOME WATER TODAY',
  'CALL YOUR MOTHER TONIGHT',
  'YOUR CAT HAS OPINIONS',
  'NICE SHIRT TODAY',
  'TOUCH SOME GRASS',
  'WHY ARE YOU STILL AWAKE',
  'THE SPOON KNOWS EVERYTHING',
  'THE NOODLES HAVE FEELINGS',
  'THIS BOWL FEELS HAUNTED',
  'LOOK BEHIND THE FRIDGE',
  'STOP SCROLLING AND EAT',
  'BLINK TWICE FOR HELP',
  'YOU FORGOT SOMETHING IMPORTANT',
  'YOUR PHONE NEEDS CHARGING',
  'TELL NOBODY ABOUT THIS',
  'SAME TIME TOMORROW',
];

/**
 * How likely each letter is to arrive as a replacement (same weights as the bowl's letter mix): the bot
 * uses it the way a player knows a W is rarer than an E, to judge which line is closest to complete.
 */
const CHANCE = new Map<string, number>();
{
  const vowelTotal = VOWEL_W.reduce((a, b) => a + b, 0), consTotal = CONS_W.reduce((a, b) => a + b, 0);
  [...VOWEL_KEYS].forEach((ch, i) => CHANCE.set(ch.toLowerCase(), (0.4 * VOWEL_W[i]) / vowelTotal));
  [...CONS_KEYS].forEach((ch, i) => CHANCE.set(ch.toLowerCase(), (0.6 * CONS_W[i]) / consTotal));
}

/** Rough number of new letters before the letters missing from `need` (26 counts) have all turned up. */
export function waitFor(need: Uint8Array, avail: Uint8Array): number {
  let wait = 0;
  for (let k = 0; k < 26; k++) {
    const short = need[k] - avail[k];
    if (short > 0) wait += short / (CHANCE.get(String.fromCharCode(97 + k)) ?? 0.001);
  }
  return wait;
}

/** The lines this lexicon can play, as lowercase word lists. */
export function playableMessages(lex: Lexicon): string[][] {
  const out: string[][] = [];
  for (const line of MESSAGES) {
    const words = line.toLowerCase().split(' ');
    if (new Set(words).size !== words.length) continue;
    if (words.every((w) => lex.index.has(w))) out.push(words);
  }
  return out;
}
