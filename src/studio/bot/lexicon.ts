import type { Dictionary } from '../../game/dictionary';
import { MIN_WORD_LENGTH, basePoints, letterBonus } from '../../game/rules';
import { COMMON_WORDS } from './common-words';

// A search index over the real game dictionary for the bot. Every word gets a
// 26-letter count signature, a letter bitmask and its static score, so "which
// words can these 70 letters spell?" is a fast linear scan with early rejects.

const A = 97;

/**
 * Words the bot never plays: profanity, sexual terms and violent/hateful words
 * that would get footage flagged on social platforms. These are still valid in
 * the game for players; the bot simply chooses other words.
 */
const NEVER_EXACT = new Set(
  `ass asses arse arses tit tits titty cock cocks dick dicks dickhead crap crappy damn damned dammit hell hells piss pissed pisses pissing
  prick pricks pube pubes pubic turd turds horny sexy sex sexed sexes sexing nude nudes nudity anal anus rape raped rapes raping rapist rapists
  kill kills killed killer killers killing suicide suicides nazi nazis sperm semen scrotum testicle testicles tampon tampons boob boobs booby
  booze drunk drunks heroin cocaine meth crack porno erotic erotica orgy orgies lust lusty kinky fetish nipple nipples breast breasts
  bra bras butthole hooker hookers stripper strippers murder murders murdered murderer slay slain slaughter corpse corpses gore gory bloody
  cum cums puke puked vomit vomited bastard bastards bitch bitches bitchy whore whores slut sluts`
    .split(/\s+/)
    .filter(Boolean),
);
const NEVER_SUBSTR = ['fuck', 'shit', 'cunt', 'nigg', 'fagg', 'whore', 'porn', 'jizz', 'wank', 'twat', 'dildo', 'pussy', 'bitch', 'bastard', 'penis', 'vagin', 'orgasm', 'masturb', 'ejacul', 'genital', 'rectum', 'clitor', 'scrot', 'testic', 'erotic', 'nymph', 'harlot', 'nazi', 'rrhea', 'rrhoea', 'menstru', 'urine', 'urinat', 'urinal', 'fecal', 'faecal', 'feces', 'faeces', 'excret', 'enema', 'coit', 'syphil', 'gonorr', 'herpes', 'sperm', 'semen', 'phallic', 'phallus', 'bowel', 'flatul', 'abort'];

/**
 * Ordinary words that would land badly as a joke: an order's wrong dish is shown large, with a customer shouting it.
 * Only the newer session videos skip them, so saved sessions still replay word for word.
 */
export const AWKWARD: ReadonlySet<string> = new Set(
  `aids dead death die died dies dying gay gays noose lynch slave slaves hang hung stab stabs shoot shot shots gun guns grope gropes dike dikes dyke
  cancer tumor god gods bible jesus christ jew jews opium dope weed pot stoned fart farts naked dumb moron idiot bomb bombs blood bleed choke drown
  drowned snot pee pees lame cripple retard fat obese spade spades tramp ho hoe hoes bang banged screw screwed balls nuts fetus womb hitler klan
  racist negro gypsy queer queers homo toilet poop poops butt butts beer beers booze drugs drug pimp pimps thong strip strips stripped molest`.split(/\s+/),
);

export function familyFriendly(w: string): boolean {
  if (NEVER_EXACT.has(w)) return false;
  for (const s of NEVER_SUBSTR) if (w.includes(s)) return false;
  return true;
}

/**
 * Funny, food-themed or instantly recognisable words that make good clips.
 * Only those that are actually in the game dictionary count.
 */
const FUN_WORDS = `noodle noodles pasta soup soups broth spoon spoons ladle pickle pickles waffle waffles pancake pancakes burrito taco tacos nacho nachos
pizza pizzas bagel bagels muffin muffins cupcake cupcakes donut donuts doughnut doughnuts pretzel pretzels banana bananas potato potatoes tomato
tomatoes garlic onion onions cheese cheesy butter bacon sausage sausages meatball meatballs spaghetti macaroni ravioli lasagna lasagne gnocchi
linguine ramen wonton dumpling dumplings croissant baguette biscuit biscuits cookie cookies cracker crackers gravy kitchen chef chefs oven whisk
spatula soup bamboozle bamboozled kerfuffle flabbergast flabbergasted gobbledygook nincompoop hullabaloo shenanigans skedaddle discombobulate
discombobulated lollygag gibberish wobble wobbly wiggle wiggly jiggle giggle giggles squiggle noggin doodle doodles bubble bubbles burp hiccup
hiccups sneeze goblin goblins gremlin wizard wizards dragon dragons unicorn unicorns zombie zombies ninja ninjas pirate pirates robot robots llama
llamas alpaca penguin penguins platypus walrus narwhal hippo giraffe sloth raccoon hamster goose moose yeti kazoo ukulele trombone tuba bagpipe
bagpipes yodel kaboom zigzag hodgepodge pandemonium malarkey poppycock balderdash codswallop gobsmacked hoodwink hoodwinked snazzy swanky groovy
funky quirky wacky zany goofy dorky nerdy sassy spiffy nifty jazzy fizzy fuzzy dizzy frizzy squishy mushy slurp gulp chomp munch crunch crunchy
yummy tasty spicy soggy crispy salty saucy zesty tangy savory delicious scrumptious gourmet appetite noodling simmer boiling bubbling steamy
cauldron potluck leftovers snack snacks breakfast brunch dessert sundae sprinkles marshmallow marshmallows popcorn lollipop gumdrop jellybean
pudding custard dumpling oodles kooky loopy bonkers bananas wackier jamboree shindig hoopla rigmarole brouhaha fiasco mayhem chaos ruckus
whippersnapper scallywag rascal rapscallion scoundrel ragamuffin bumblebee butterfly caterpillar octopus jellyfish squid lobster pelican
flamingo peacock toucan parrot chameleon armadillo porcupine hedgehog kangaroo koala panda gorilla chimpanzee cheetah crocodile alligator
dinosaur volcano tornado avalanche hurricane lightning thunder blizzard rainbow galaxy asteroid astronaut rocket spaceship wizardry sorcery
potion treasure jackpot quiz quizzes jazz pizzazz razzmatazz zombie fluffy puffy bouncy`
  .split(/\s+/)
  .filter(Boolean);

export class Lexicon {
  readonly words: string[] = [];
  readonly len: Uint8Array;
  readonly tier: Int8Array;
  /** Static points: base for the length + hard-letter bonus (before rarity, heat, golden). */
  readonly base: Uint16Array;
  readonly mask: Int32Array;
  readonly counts: Uint8Array; // 26 per word
  readonly fun: Uint8Array;
  /** Everyday words (SCOWL 10/20): what an ordinary player reaches for. */
  readonly common: Uint8Array;
  /** Word indices bucketed by length (index = length). */
  readonly byLength: Int32Array[] = [];
  readonly index = new Map<string, number>();

  constructor(dict: Dictionary) {
    const words: string[] = [];
    const tiers: number[] = [];
    for (const [w, t] of dict.entries()) {
      if (w.length < MIN_WORD_LENGTH || w.length > 15 || !/^[a-z]+$/.test(w) || !familyFriendly(w)) continue;
      words.push(w);
      tiers.push(t);
    }
    const n = words.length;
    this.words = words;
    this.len = new Uint8Array(n);
    this.tier = new Int8Array(n);
    this.base = new Uint16Array(n);
    this.mask = new Int32Array(n);
    this.counts = new Uint8Array(n * 26);
    this.fun = new Uint8Array(n);
    this.common = new Uint8Array(n);
    const funSet = new Set(FUN_WORDS);
    const commonSet = new Set(COMMON_WORDS.split(/\s+/));
    const buckets: number[][] = [];
    for (let i = 0; i < n; i++) {
      const w = words[i];
      this.index.set(w, i);
      this.len[i] = w.length;
      this.tier[i] = tiers[i];
      this.base[i] = basePoints(w.length) + letterBonus(w);
      let m = 0;
      for (let k = 0; k < w.length; k++) {
        const c = w.charCodeAt(k) - A;
        this.counts[i * 26 + c]++;
        m |= 1 << c;
      }
      this.mask[i] = m;
      this.fun[i] = funSet.has(w) ? 1 : 0;
      this.common[i] = commonSet.has(w) ? 1 : 0;
      (buckets[w.length] ??= []).push(i);
    }
    for (let L = 0; L <= 15; L++) this.byLength[L] = Int32Array.from(buckets[L] ?? []);
  }

  get size(): number {
    return this.words.length;
  }

  /** True when `available` (26 counts) contains every letter of word i. */
  formable(i: number, available: Uint8Array, availMask: number): boolean {
    if ((this.mask[i] & ~availMask) !== 0) return false;
    const off = i * 26;
    const c = this.counts;
    const w = this.words[i];
    for (let k = 0; k < w.length; k++) {
      const ch = w.charCodeAt(k) - A;
      if (c[off + ch] > available[ch]) return false;
    }
    return true;
  }
}

/** 26-letter counts and bitmask for a set of uppercase letters. */
export function letterCounts(letters: Iterable<string>): { counts: Uint8Array; mask: number } {
  const counts = new Uint8Array(26);
  let mask = 0;
  for (const ch of letters) {
    const c = ch.toLowerCase().charCodeAt(0) - A;
    if (c < 0 || c >= 26) continue;
    counts[c]++;
    mask |= 1 << c;
  }
  return { counts, mask };
}
