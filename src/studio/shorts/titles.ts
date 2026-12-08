import type { ShortKind } from './kinds';

// Post titles for session videos. Each video type has its own list, and the universal list suits any of them.
// A title is chosen when the video is saved and can be shuffled until it is downloaded: it is the post's title
// or caption, not part of the footage.

const list = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);

export const TITLES: Record<ShortKind, readonly string[]> = {
  challenge: list(`
    surely someone can beat this
    this shouldn't be that difficult
    somebody find a better word
    curious what everyone else sees
    i feel like i missed something
    there has to be a better word
    spelling can't be that hard
    this seems pretty beatable
    somebody do this faster
    wonder what the average person gets
    i refuse to believe this is difficult
    probably an easier way to do this
    surely someone sees a longer word
    i know there's something better
    this took longer than it should have
    not exactly rocket science
    how are we feeling about this one
    i feel like this was fairly obvious
    someone with a degree figure this out
    the average wordsoup player should get this
    this one requires minimal brain activity
    somebody humble me
    i'll pretend i didn't see that
    this is where my education failed me
    surely we're all seeing the same thing
    casual vocabulary assessment
    a surprisingly competitive bowl
    this is technically a brain exercise
    someone probably found it immediately
    not particularly difficult
    i'd like to see someone top this
    this should be a reasonable challenge
    there's definitely more points in there
    probably overthinking this
    wordsoup aptitude test
    i'm convinced there's a better answer
    surely this isn't peak performance
    this bowl has potential
    somebody put my vocabulary to shame
    a completely reasonable test of intelligence
  `),
  ridiculous: list(`
    this game is expanding my vocabulary against my will
    average english proficiency
    my degree is finally paying off
    academically overqualified
    the dictionary and i have history
    a perfectly normal word to know
    this is why i paid attention in english
    casual vocabulary expansion
    the english language is getting out of hand
    i'm becoming unnecessarily literate
    this game has academic consequences
    never needed that word until today
    my vocabulary was fine before this
    unfortunately i know what that means
    the dictionary is running out of options
    higher education in action
    this is what years of schooling leads to
    reasonably educated gameplay
    my english teacher would be proud
    the alphabet has met its match
    wordsoup is basically college
    this game is making me sound pretentious
    completely unnecessary vocabulary
    i have no practical use for this information
    professional dictionary consumer
    slightly above average literacy
    apparently i've been studying
    this is getting academically concerning
    competitive vocabulary development
    this game has altered the way i speak
    i don't think i've ever said that out loud
    the english language never stood a chance
    casual academic excellence
    this is why i can't have normal conversations
    my vocabulary is becoming a liability
    spelling with unnecessary efficiency
    the dictionary is fighting for its life
    a modest understanding of english
    years of education culminated in this
    this game should count towards my degree
  `),
  message: list(`
    just another normal bowl
    average wordsoup session
    nothing out of the ordinary
    wordsoup has been interesting lately
    the soup was a little different today
    just playing some wordsoup
    normal vocabulary development
    a fairly uneventful run
    another productive afternoon
    wordsoup after midnight
    the game is working as intended
    this was a particularly interesting bowl
    nothing too unusual today
    just getting my daily words in
    wordsoup has its moments
    casual spelling activities
    another day another bowl
    the vocabulary was interesting today
    i've been playing this game too much
    the soup is an acquired taste
    a completely normal use of my time
    wordsoup before bed was a mistake
    this game gets interesting at night
    not sure how we got here
    the soup was surprisingly good today
    my vocabulary is developing nicely
    a little wordsoup during lunch
    this game has changed me
    nothing particularly noteworthy
    just some light intellectual activity
    wordsoup is a peaceful game
    this is what i do in my spare time
    a very ordinary wordsoup experience
    the words came naturally today
    i should probably go outside
    wordsoup has been consuming my evenings
    a normal amount of soup consumption
    the game has been generous lately
    this seemed like a reasonable run
    just minding my own business
  `),
  speedrun: list(`
    casually approaching peak literacy
    probably my most productive activity today
    the result of too much free time
    academically in the zone
    this is becoming muscle memory
    a reasonable level of soup consumption
    competitive english is a real problem
    just getting my daily bowl in
    unnecessarily good at spelling
    the alphabet is starting to make sense
    wordsoup is becoming a full time job
    this is where all my free time goes
    slightly above average soup performance
    i've reached a concerning level of efficiency
    a fairly decent lunch break
    the unemployment is showing
    i take spelling a little too seriously
    this is why nothing gets done
    casual alphabet manipulation
    the soup was flowing today
    my brain has adapted to wordsoup
    i used to have other hobbies
    professional soup consumption
    probably should've been studying
    a respectable bowl of soup
    this is what happens when i get bored
    competitive literacy at its finest
    i've developed a very specific skill set
    not quite peak soup performance
    wordsoup has become second nature
    this game is taking up valuable brain space
    an unreasonable amount of spelling
    casually outperforming my education
    this is my equivalent of going pro
    another academically productive evening
    barely scratching the surface
    the hours are starting to show
    i'm taking soup consumption too far
    the brain cells were cooperating today
    this is what academic potential looks like
    a slightly concerning amount of practice
    could've squeezed a few more words in
    the alphabet is getting predictable
    i think i've optimized my vocabulary
    not bad for a lunch break
    my brain is permanently in wordsoup mode
    professional intellectual unemployment
    this is probably not a transferable skill
    the soup grind continues
    just a casual display of literacy
  `),
  versus: list(`
    same bowl three different brains
    which one are you
    i'm somewhere between the first two
    the first one is me before coffee
    everyone thinks they're the second one
    the skill gap is getting out of hand
    be honest about which one you are
    we all start somewhere
    the third one needs to be studied
    same letters very different results
    the second one thought it was good
    this is why i don't play against robots
    a brief history of my confidence
    the gap between two and three is upsetting
    i was proud of my score until this
    the first one is doing its best
    equal opportunity soup
    same soup different spoons
    my score was somewhere in there
    that last score can't be healthy
    the learning curve is vertical
    leave some letters for the rest of us
    i peaked at number one
    the noob had a nice time though
    the same ninety seconds apparently
    tag the first one
    some of us are just here for the soup
    the pro went home after this
    three levels of vocabulary
    practice does not explain the third one
  `),
  clear: list(`
    no refills
    there were seventy letters in there
    somebody was hungry
    finish your soup
    my mother would be proud
    clean bowl club
    i could not look away from this
    just one more spoonful
    nothing left but broth
    every last letter
    that's one way to finish dinner
    leave no letter behind
    the bowl never stood a chance
    waiting for it to get stuck
    a very thorough lunch
    counting down the letters
    the last few are always the hardest
    this is strangely stressful
    no leftovers tonight
    can you please leave some for the others
    portion control was not considered
    watch the counter
    i held my breath at the end
    this is what finishing your plate looks like
    licking the bowl at this point
    the dishes basically did themselves
    seventy letters walked into a bowl
    the soup of the day is gone
    one bowl no refills
    all you can spell
  `),
  customer: list(`
    the customer is always right
    that is not what they ordered
    first day on the job
    please be patient with our staff
    we are short staffed tonight
    one star
    the waiter is doing their best
    this is why i cook at home
    somebody get the manager
    the kitchen is a little behind
    no tip
    it was right there
    close enough apparently wasn't
    table four is not happy
    your order will be right out
    service with a smile
    i would have left too
    how hard can one word be
    the customer asked very politely at first
    reading the ticket is optional
    working in a kitchen is relaxing
    this review is going to hurt
    the tension in this restaurant
    they only wanted one thing
    we apologize for the wait
    everyone who has worked in food service
    that patience bar gave me flashbacks
    it's the thought that counts
    the ticket was pretty clear
    would you like to speak to the chef
  `),
  run: list(`
    full run no cuts
    bowl any percent
    new personal worst
    the timer does not lie
    there is definitely time save in there
    i choked the ending
    somebody is going to beat this
    speedrunning dinner
    optimal soup routing
    one more attempt
    this run was alive
    the last few letters cost me everything
    how fast can you empty a bowl
    no cuts just soup
    my hands were shaking at the end
    attempt number i stopped counting
    the route is getting cleaner
    beat this time
    seventy letters on the clock
    world record pace until it wasn't
    i lost two seconds on one word
    fastest soup in the west
    this is a real category
    reset reset reset okay this one
    clean run finally
    what's your time
    eating against the clock
    surely this can go lower
    the soup speedrun community is me
    timer starts when you touch the spoon
  `),
};

/** Suitable for any gameplay format. */
export const UNIVERSAL_TITLES: readonly string[] = list(`
  wordsoup is becoming a problem
  another evening lost to wordsoup
  this is my life now apparently
  casual soup consumption
  i was supposed to be doing something else
  wordsoup during business hours
  my screen time is getting concerning
  this game has no business being this addictive
  probably not what my parents envisioned
  a questionable use of higher education
  the wordsoup situation is getting serious
  all these hours just to spell
  i have become academically unavailable
  wordsoup is a legitimate sport
  the intellectual grind never stops
  this was supposed to be a quick game
  an increasingly competitive soup environment
  i've made worse decisions
  my evening plans fell through
  a normal day in the soup industry
  i could be doing something productive
  wordsoup has taken priority
  this game is dangerously good at wasting time
  a financially unproductive afternoon
  the competitive urge took over
  this is why i'm always running late
  another unnecessary bowl of soup
  my academic career prepared me for this
  i've invested too much time to stop now
  the wordsoup lifestyle
  this wasn't on today's schedule
  intellectually occupied
  a concerning dedication to spelling
  i accidentally developed a new hobby
  wordsoup is not a phase
  my brain has other priorities now
  justifying my education one word at a time
  this game understands me
  a healthy amount of intellectual competition
  the soup economy is thriving
  i may have found my calling
  this is what peak unemployment looks like
  wordsoup instead of sleeping
  a highly specialized waste of time
  i take my soup seriously
  another day of competitive literacy
  the soup addiction is progressing
  there are worse ways to spend an evening
  this game is interfering with my responsibilities
  wordsoup.io
`);

/** Share of picks drawn from the video type's own list (the rest come from the universal list). */
export const TYPE_SHARE = 0.7;

/**
 * A title for a video of this type: from its own list about 70% of the time, otherwise a universal one. Never
 * `current`, and titles used recently (newest last) are skipped while any fresh one remains.
 */
export function pickTitle(kind: ShortKind, recent: readonly string[] = [], current?: string, rand: () => number = Math.random): string {
  const pool = rand() < TYPE_SHARE ? TITLES[kind] : UNIVERSAL_TITLES;
  const all = [...TITLES[kind], ...UNIVERSAL_TITLES];
  const used = new Set(recent);
  const fresh = pool.filter((t) => t !== current && !used.has(t));
  const fallback = all.filter((t) => t !== current && !used.has(t));
  // Everything used lately: take the one used longest ago.
  const choices = fresh.length ? fresh : fallback.length ? fallback : all.filter((t) => t !== current).sort((a, b) => recent.indexOf(a) - recent.indexOf(b)).slice(0, 1);
  return choices[Math.floor(rand() * choices.length)] ?? all[0];
}
