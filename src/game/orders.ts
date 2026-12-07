import type { Dictionary } from './dictionary';
import { dhypot } from './dmath';
import type { Body } from './physics';
import { stream } from './rng';
import { LETTER_RADIUS } from './rules';

// Order words: a ticket beside the bowl asks for a simple word, and spelling it starts Double Points.
// Part of the deterministic game: the verifier replays the same orders.

/** How long Double Points lasts. */
export const DOUBLE_SECONDS = 20;

/** Everyday words of 4 or 5 letters, with plenty from the kitchen. */
const WORDS = `
soup bowl cook bake meat fish rice corn bean beans peas beet kale leek lime lemon pear pears plum date dates olive onion
mint salt spice herb herbs stew broth roast toast bread roll bun buns cake pies tart cream milk water juice tea teas
beer wine cider honey sugar syrup jelly candy treat snack lunch meal meals feast diner dish plate spoon fork knife cups
mugs oven stove grill steam boil fry heat warm cool cold fresh sweet sour taste tasty bite eat eats serve table chair
apple grape peach melon berry pasta pizza bacon steak ham hams lamb clam crab eggs toss stir slice chop peel pour mix
home house door room floor wall roof yard tree trees leaf grass plant seed rose flower river lake sand shore beach
rain snow wind storm cloud sun suns moon star stars light night day days time hour clock west east north south
hand hands feet face nose ears hair heart smile laugh sing song dance play game games ball book read write note card
cat cats dog dogs bird birds duck goose horse sheep goat bear deer lion mouse frog bee bees ant ants
mom dad baby girl boys aunt friend love kiss hope dream sleep rest nice kind good best happy glad
road ride race train boat ship car cars bus bike walk run runs jump swim park farm barn town city store shop
blue green red pink gold white brown black color paint line ring coat shoe shoes hat hats dress shirt
coin cent dollar team sport score win wins first last next most more less many some none great small large tall
`.trim().split(/\s+/).filter((word) => word.length === 4 || word.length === 5);

/** The bowl's order words in the order they are tried. */
export const orderList = (seed: number, dict: Dictionary): string[] =>
  stream(seed, 'orders').shuffle([...new Set(WORDS)].filter((word) => dict.has(word)));

/** Every letter of the word is in the bowl right now. */
export function canSpell(word: string, bodies: readonly Body[]): boolean {
  const left = bodies.map((b) => b.ch);
  return [...word.toUpperCase()].every((ch) => {
    const i = left.indexOf(ch);
    if (i >= 0) left.splice(i, 1);
    return i >= 0;
  });
}

/** How hard the easiest drag for a word is: its length, plus extra for each other letter in the way. */
function effort(word: string, bodies: readonly Body[]): number {
  const [first, ...rest] = word.toUpperCase();
  let best = Infinity;
  for (const start of bodies) {
    if (start.ch !== first) continue;
    const path = [start];
    let cost = 0;
    for (const ch of rest) {
      const from = path[path.length - 1];
      let next: Body | undefined, near = Infinity;
      for (const b of bodies) {
        if (b.ch !== ch || path.includes(b)) continue;
        const d = dhypot(b.x - from.x, b.y - from.y);
        if (d < near) { near = d; next = b; }
      }
      if (!next) { cost = Infinity; break; }
      cost += near;
      const ux = (next.x - from.x) / near, uy = (next.y - from.y) / near;
      for (const b of bodies) {
        if (b === from || b === next) continue;
        const along = (b.x - from.x) * ux + (b.y - from.y) * uy;
        if (along > 0 && along < near && Math.abs((b.x - from.x) * uy - (b.y - from.y) * ux) < LETTER_RADIUS) cost += 40;
      }
      path.push(next);
    }
    best = Math.min(best, cost);
  }
  return best;
}

const CHOICES = 30;

/** The easiest to drag of the next few words the bowl can spell, or '' if it can't spell any. */
export function pickOrder(list: readonly string[], served: ReadonlySet<string>, bodies: readonly Body[]): string {
  let best = '', least = Infinity, seen = 0;
  for (const word of list) {
    if (served.has(word) || !canSpell(word, bodies)) continue;
    const cost = effort(word, bodies);
    if (cost < least) { least = cost; best = word; }
    if (++seen >= CHOICES) break;
  }
  return best;
}
