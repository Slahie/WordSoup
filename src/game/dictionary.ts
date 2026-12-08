import { DICTIONARY_FILE } from './rules';

/** Word list with precomputed SCOWL frequency tiers (0 common .. 3 legendary). */
export class Dictionary {
  private tiers = new Map<string, number>();
  starterWords: string[] = [];
  private everydayWords: string[] | undefined;

  static parse(text: string): Dictionary {
    const dict = new Dictionary();
    let tier = 0;
    let starters = false;
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      if (line[0] === '#') {
        starters = line === '#G';
        if (!starters) tier = Number(line.slice(1));
        continue;
      }
      if (starters) dict.starterWords.push(line);
      else dict.tiers.set(line, tier);
    }
    return dict;
  }

  static async load(url = `${import.meta.env?.BASE_URL ?? '/'}${DICTIONARY_FILE}`): Promise<Dictionary> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Dictionary failed to load (${res.status})`);
    return Dictionary.parse(await res.text());
  }

  get size(): number {
    return this.tiers.size;
  }

  /** Common words of 3 to 6 letters. */
  get everyday(): readonly string[] {
    return this.everydayWords ??= [...this.tiers].flatMap(([word, tier]) => (tier === 0 && word.length <= 6 ? [word] : []));
  }

  has(word: string): boolean {
    return this.tiers.has(word.toLowerCase());
  }

  /** Every word with its rarity tier (read-only iteration, e.g. for building search indexes). */
  entries(): IterableIterator<[string, number]> {
    return this.tiers.entries();
  }

  /** Rarity tier, or -1 when not a word. */
  tier(word: string): number {
    return this.tiers.get(word.toLowerCase()) ?? -1;
  }
}

let shared: Promise<Dictionary> | null = null;
export function loadDictionary(): Promise<Dictionary> {
  if (!shared) {
    shared = Dictionary.load().catch((e) => {
      shared = null;
      throw e;
    });
  }
  return shared;
}
