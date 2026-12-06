// The short-form video types a recording session can make. One session plays one bowl and produces one
// vertical (9:16) video of one of these types, chosen at random, ready to post on TikTok, Reels, Shorts and
// Facebook. The numbers follow the posting plan (there is no video 4).

export type ShortKind = 'challenge' | 'ridiculous' | 'message' | 'speedrun';

export const SHORT_KINDS: readonly ShortKind[] = ['challenge', 'ridiculous', 'message', 'speedrun'];

export interface KindInfo {
  /** The number in the posting plan. */
  video: number;
  name: string;
  /** For file and folder names. */
  slug: string;
  /** Length range, seconds. */
  min: number;
  max: number;
  blurb: string;
}

export const KIND_INFO: Record<ShortKind, KindInfo> = {
  challenge: {
    video: 1, name: 'Interactive challenge', slug: 'interactive-challenge', min: 15, max: 20,
    blurb: 'Viewers get a five-second countdown to find a word, then the bot plays.',
  },
  ridiculous: {
    video: 2, name: 'Ridiculous words', slug: 'ridiculous-words', min: 15, max: 20,
    blurb: 'The camera zooms in as the bot spells an absurdly long or rare word, then the score lands big.',
  },
  message: {
    video: 3, name: 'Hidden messages', slug: 'hidden-messages', min: 12, max: 20,
    blurb: 'The bot spells a funny or unsettling sentence, and the words stay on screen as it builds.',
  },
  speedrun: {
    video: 5, name: 'Satisfying speedrun', slug: 'satisfying-speedrun', min: 6, max: 15,
    blurb: 'Rapid words with the heat climbing, dead time cut out, and an ending that loops into the start.',
  },
};

export const kindLabel = (k: ShortKind) => `Video ${KIND_INFO[k].video} · ${KIND_INFO[k].name}`;
