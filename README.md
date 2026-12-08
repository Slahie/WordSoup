# WORD SOUP

90 Seconds. How many words can you get?

A browser game by **Slahie Studios**.

A retro 8-bit browser word game. Press a pasta letter and drag across others to spell a word;
the moment you start, the whole soup drops to 10% speed until you let go. The soup heats from SIMMER to BOIL to a ROLLING
BOIL as the clock runs down.

Play locally without an account, or use the optional online backend for leaderboards,
guest profiles and account linking. See [DEPLOYMENT.md](DEPLOYMENT.md) for the local backend,
private staging and owner-approved release. [PROGRESS.md](PROGRESS.md) records verification
and the remaining launch work.

## Run it

```bash
npm ci
npm run dev        # http://localhost:5173 (also reachable from a phone on the same Wi-Fi)
npm run build      # type-check + public production build into dist/ (fails if any Soup Studio code leaks in)
npm run simcheck   # headless physics & rules verification (see below)
npm run studiocheck # headless Soup Studio bot / replay / highlight / integrity checks
npm run rankedcheck # replay, API, SQL migration, ranking and access-control checks
npm run e2e         # browser tests after installing Chromium with Playwright
npm run studio     # private Soup Studio build, served on http://localhost:4174 only
```

## How to play

- **Drag** across letters in any direction; release to serve the word (3+ letters).
- **Undo:** slide back onto the previous letter and stop or turn there. Sliding straight past it
  on the way to the next letter doesn't undo. Each letter can be used once per word.
- **Drag only** (mouse or touch). The keyboard only pauses (Esc).
- **Score:** 3→30, 4→60, 5→100, 6→175, 7→275, 8→425, 9→600, 10+→1000. J/Q/X/Z +30, K/V/W/Y +15.
  Uncommon ×1.1, rare ×1.25, legendary ×1.5.
- **Heat:** another valid word within 6 s raises the multiplier ×1.5 → ×2 → ×2.5 → ×3.
  A wrong or repeated word resets it. The hotter you are, the harder the bowl boils on screen
  (glowing rim, embers, bubbles, tint, a jolt on each level-up). Purely visual: the letters
  move the same for everyone.
- **Orders:** in ranked and 1v1 games a ticket asks for a word; serving it doubles points for 20 seconds. The results list the orders fulfilled.
- **Ranked:** every finished game is a fresh server-issued bowl, verified from its drag path, and adds to the
  player's points for the day and for life. Quitting earns nothing; pausing is fine.
- **Speedrun:** empty a 70-letter bowl with no refills, against a LiveSplit-style timer that can't be paused. Unlimited
  tries, R restarts. When the leftovers spell nothing, a few extra letters drop in. No points, just the time
  (`src/game/speedrun.ts`). The board takes runs under five minutes, which keeps verification inside its CPU budget.

## Architecture

```
src/game/      simulation & rules — no DOM, runs headless in Node
  rules.ts       every ranked constant, versioned by RULES_VERSION
  physics.ts     custom rigid-body world: sequential-impulse contacts with restitution and
                 Coulomb friction, split position correction (no energy injection), circular
                 containment, fluid drag toward the current, keel torque for readability
  flow.ts        flow field: circular current + wandering eddies + curl-noise turbulence +
                 weak convergence (loose groups form and dissolve) + rim/centre shaping
  session.ts     one run: real-time game clock vs. world clock, fixed 1/60 s accumulator,
                 selection, scoring, heat, orders, replacements, input log for replay
  letters.ts     seeded bowl: 70 letters, ~40% vowels, ≤2 of Q/Z/X/J, starter word letters
                 guaranteed, fixed replacement queue shared by every player of the seed
  engine.ts      rAF loop + pointer input (capture, coalesced events, swept path detection)
  daily.ts       Eastern-time day key and countdown
src/render/    pixel art, drawn to a low-res buffer and scaled with nearest-neighbour
  glyphs.ts      the pasta bitmap alphabet
  sprites.ts     rotation by supersampled majority vote, then lighting applied after rotation
  bowlArt.ts     dithered ceramic rim, broth, glints     effects.ts  herbs, bubbles, ripples,
  kitchen.ts     counter, tiles, mat, layout of props, vignette      splashes, steam, embers
  props.ts       procedural lit pixel-art props: tomatoes, garlic, basil, bread, board, knife, spoon
src/audio/     Web Audio chiptune synth (music / effects / bubbling buses), no sample files. High streaks and an emptying speedrun bowl drive the song's tempo and layers
src/ui/        React screens (title, game HUD, results, menu) and share card/text
scripts/       dictionary builder, sim-check, flow tuning harness
```

The simulation and render loop never wait on React; the HUD subscribes to a small store that
only notifies when a displayed value changes.

### Slow motion

Selection sets the **world time multiplier** to exactly 0.1. The accumulator advances world
time by `realDt × multiplier` and steps physics at a fixed 1/60 s, so movement, rotation,
collisions, currents and ripples all slow together. Rendering interpolates between steps.
Velocities are never scaled. Release eases the multiplier back to 1.0 over 0.2 s. The
countdown and heat timer use the real-time clock throughout.

### Dictionary

`public/data/words-v1.txt` is generated by `npm run dict` from SCOWL (via `wordlist-english`,
permissive licence): 113,790 words, lowercase only (no proper nouns), slurs removed
(`scripts/blocklist.txt`). SCOWL frequency levels give the rarity tiers: 10–35 common,
40–50 uncommon, 55–60 rare, 70 legendary. Starter word candidates are familiar 6–9 letter
words. The file is committed, so ranked play never depends on an npm install. Changing it
means bumping the version.

## Verification

`npm run simcheck` plays full 90 s bowls headlessly and checks the acceptance criteria:

| Check | Result |
|---|---|
| Letter count / vowel share / footprint coverage | 70 / 40% / 43.5% |
| Bowl containment violations | 0 |
| Worst overlap / persistent overlap | 0.10 px / none |
| Phase speeds SIMMER / BOIL / ROLLING | ~4.5 / 6.0 / 9.1 px/s |
| Rim band / centre band occupancy (area share) | 18.5% (19%) / 8.2% (9%) |
| Slow motion: 2 s real time | 0.200 s world time |
| Game clock through slow motion | 90.0 s |
| Replacement letters spawning inside another letter | never |
| Same seed + same inputs | identical bowl (deterministic) |

`npx tsx scripts/tune-flow.ts '{"name":{"swirl":6}}'` compares flow-field settings for mixing
(ring occupancy per phase, clumping, empty patches, speed).

## Soup Studio (private developer content tool)

Soup Studio farms gameplay footage for TikTok, Reels and Shorts: a bot plays real rounds, the
studio keeps only the ones with a moment worth posting, and records them as standard 16:9 desktop
gameplay (the game exactly as it looks on a 1920×1080 screen) with the game's own audio.

**Open → Start farming → leave it running → come back to a gallery → download → add your facecam or
commentary → upload.**

**Live view** (on by default, toggle under the stage): every round plays on the stage at normal speed
with sound, kept or not, and a kept round is recorded during that same pass. Highlight clips then save
at full speed, fast-forwarding on the stage. With live view off, or while you're on another tab, the
farm runs at full speed (about 4× real time on a typical machine). The videos are identical either way.

### Access

- Exists only in `npm run dev` and the private `npm run studio` build. The public build compiles it
  out (`__SOUP_STUDIO__` is false) and `npm run build` fails if any studio code is found in `dist/`.
- Press **Ctrl+Shift+K** (⌘+Shift+K) on `http://localhost`. (Edge reserves that shortcut for
  duplicating a tab: open `http://localhost:5173/#studio` instead.)
- The server checks access, not the shortcut (`vite/studioAuth.ts`): only loopback clients with a
  loopback Host header can unlock, using the developer code printed in the terminal, which is
  new every time the server starts. Unlocking sets an HttpOnly, SameSite=Strict
  session cookie, and every request for studio code requires it, so phones and other devices on the
  Wi-Fi can still play the public game but get a 403 for anything studio-related. **Lock** ends the
  session, and sessions don't survive a server restart.

### How it works

| Piece | What it does |
|---|---|
| `src/game/input.ts` | The one place where a pointer path becomes a word. The touch/mouse engine *and* the bot use it, so the bot follows exactly the same hit-testing rules as a person. |
| `src/studio/bot/` | Dictionary index (26-letter count signatures, bitmasks), word planner (branch and bound over the whole dictionary, beam search over letter instances with collision-free drag paths), cursor motion (minimum-jerk reaches, Catmull-Rom drags with a speed dip at each letter), and seven personalities × five skill levels. The bot sees only what a player sees: never the starter word or the upcoming replacement letters. |
| `src/studio/sim.ts` | Plays a round headless at full speed (about 1 s), logging every input call. The game is deterministic, so the log replays to an identical round, which is verified on every render. |
| `src/studio/highlights.ts`, `scoring.ts` | Rates each moment on length, rarity, points, heat, last-second timing and entertainment (food or funny words, rapid bursts), with configurable weights. Picks 10–45 s clip windows with context before and the full scoring animation after. Words already featured in saved clips score lower, to avoid repetitive footage. |
| `src/studio/render/` | Builds each frame from the real renderers (`renderKitchen`, `SoupRenderer` with the real session effects) plus the HUD, positioned by measuring a hidden copy of the game screen's own markup and CSS. The HUD text comes from `src/ui/hudModel.ts`, shared with the React HUD. Also adds the standard mouse pointer and an end card with the real results, titled "WORD SOUP". No zoom and no labels: footage looks like a screen recording of normal play. Developer UI never touches this canvas. |
| `src/studio/record/` | WebCodecs encoding through Mediabunny on a virtual 60 fps clock, so output stays perfectly smooth even when the tab is throttled. MP4 (H.264/AAC), falling back to WebM (VP9/Opus), then 30 fps, then real-time MediaRecorder. The soundtrack is the game's own synth rendered offline at exact frame times, scheduled one second at a time (a full round renders in well under a second). `monitor.ts` plays it through the speakers in sync with live view. |
| `src/studio/farm.ts` | Continuous farming: session length, storage budget, clip cap (evicts the lowest-quality non-favourites; never favourites), wake lock, failure backoff. |
| `src/studio/gallery/` | IndexedDB gallery (survives restarts) with filtering and sorting, per-video and bulk export (folder or ZIP, each video with a caption .txt), and WebM → MP4 conversion. |
| `src/studio/facecam.ts` | Optional 1080×1920 composition: your imported facecam, or a webcam reaction recorded in sync with gameplay playback (only after you tick consent and press Record), above the untouched 16:9 gameplay. Includes TikTok, Reels and Shorts safe zones and optional hook and caption text. Gameplay and facecam download separately too. |

### Recording modes

- **Raw desktop** (default): the full round, from READY to the results card, 1920×1080 or 2560×1440, at 60 fps.
- **Highlight clips**: 10–45 s windows around the best moments, cut from the same unzoomed footage, with
  optional burned-in hook text and word call-outs. Both overlays are off by default.
- **Session videos** (Sessions tab): short vertical videos of the types you pick, edited like gaming content
  (`src/studio/shorts/edit.ts`). The camera follows the mouse, cuts to the full screen as big words land and on
  the song's beat, and waits are jump-cut. **Redo edits** replays the same round and cuts it another way; **Last
  edit** switches back. **Full speedrun** is the exception: a whole run of the Speedrun mode, uncut and unzoomed, laid
  out like the game in a 540×960 window with its timer.
- **Facecam composition**: from the Facecam tab, for any saved gameplay video.

### Integrity

- Bot sessions run in their own `'studio'` mode, and their summaries carry `automated: true`.
  `src/store/progress.ts` refuses them, so they never become a personal best.
  Any future leaderboard API must reject `automated` runs as well.
- Nothing is uploaded anywhere. The footage itself carries no bot label (the live view shows an
  "AUTOMATED GAMEPLAY" tag on top of the stage, never in the recording). The video files' metadata
  comment, each export's caption .txt and every suggested caption still say the gameplay is automated,
  for labelling the post when you publish. Captions and hooks only use facts from the recorded round.
- The bot skips profanity and sexual or violent words (`familyFriendly` in `lexicon.ts`). They stay
  valid for players.

### Verification

`npm run studiocheck` plays every personality headless and checks the following:
- only real dictionary words are played, and rejects are almost nonexistent;
- each replay is identical;
- the cursor never jumps;
- personalities really differ (word length, word count, rarity, a final-seconds clutch play);
- clip windows are valid and captions are truthful;
- player progress refuses bot runs;
- ZIP export produces a valid archive.

`npm run studioquality` prints the highlight-quality distribution per personality, for tuning the
minimum-quality threshold.

## Competitive play

The server issues every bowl's seed. A fixed-clock replay checks the player's pointer path against the moving tiles
and uses the game rules to derive the score or time. The leaderboard shows two tables side by side:
speedruns by fastest time, and ranked by lifetime points. Either can be sorted by today's results. Two 90-second bowls started within 85 seconds of each other can't both count.
Create an account by linking an email address or Google identity to a guest profile.
Offline records stay available locally.
