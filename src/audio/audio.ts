import { GAME_SECONDS, LETTER_COUNT } from '../game/rules';
import type { SessionEvent } from '../game/session';
import { getSettings, subscribeSettings } from '../store/settings';

// Original audio, synthesised live with Web Audio: no sample files.
// Three buses (music, effects, ambient) with independent volume controls.
// The same synth can also render into an OfflineAudioContext at explicit
// timestamps, which is how Soup Studio puts the real game audio in recordings.
//
// Everything is in G major. The song is written in it, and the effects play
// along with it: see "The effects" below. Keep both in that key if either is
// changed.

const midi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

// ---------- The effects ----------
//
// The effects are a second player sitting in with the song, not an arcade
// cabinet next to it: a felt mallet (letters, words) and soft electric keys
// (big moments), through a small room and the song's own echo time.
//
// What keeps them from wearing thin:
//   - They take their notes from the chord the song is on right now, so the same
//     word sounds different a bar later, and nothing ever rubs against the keys.
//   - A letter answers the finger at once. Everything after a word's first note
//     waits for the song's next sixteenth, so the reward lands in the groove.
//   - A word's letters make a small melody that wanders upwards, and serving it
//     resolves that melody in one of three ways, never the same one twice running.
//   - No two strikes match: velocity, timing, tuning, brightness and length all
//     move a little, like a hand.
//   - Rewards are for news. Reaching a new heat gets a flourish; staying hot does
//     not, and words served in quick succession get shorter answers, not louder ones.

/** G major pentatonic: the notes to fall back on while the song is not playing. */
const PENTA = [7, 9, 11, 2, 4];
/** The effects' range: the letters wander between LOW and HIGH, chimes go up to TOP (B5), and nothing goes higher. */
const LOW = 62, HIGH = 79, TOP = 83;
/** Levels: all the effects, then letters, words and keys. Lower SFX_TOP_HZ for darker mallets, raise ROOM or ECHO to sit them further back. */
const SFX_LEVEL = 0.58;
const SELECT_GAIN = 0.068, WORD_GAIN = 0.11, KEYS_FX_GAIN = 0.05;
const SFX_TOP_HZ = 2800;
const ROOM = 0.3, ECHO = 0.14;

const vary = (amount: number) => 1 + (Math.random() * 2 - 1) * amount;
const pick = <T>(a: readonly T[]): T => a[Math.floor(Math.random() * a.length)];

// ---------- The song ----------
//
// One long, hypnotic loop in 7/4, G major, 105 beats a minute, built from
// 16-bit console voices: soft, low keys, an FM bass, a muted pulse arpeggio, a
// dark pad, noise drums and tuned toms. There is no lead instrument: the keys
// carry the song, and the sections differ in the shape of the keys' figure.
//
// It is in a major key for focus: in listening studies, the same music in a
// major mode lifts mood and task performance against its minor version. To
// keep it mellow rather than bright, every chord is a seventh or ninth (the
// soft, lo-fi colour of major-seventh harmony), the IV is played Lydian (C
// with an F#) for a dreamy lift, and the dominant is mostly suspended, so the
// loop floats instead of resolving hard. It never leaves the key: every chord
// is diatonic to G major, so the effects' pentatonic sits on all of them.
//
// It is mixed to sit under a voice (people talk over recordings of the game):
// every pitched part goes through one low-pass well below the high mids, and
// the song is dipped again where speech is clearest. Heat adds rhythm and
// weight, not treble.
//
// Why it never seems to end:
//   - Each bar is counted 2 + 2 + 2 + 1. The backbeat lands on beats 2, 4 and 6,
//     and the odd seventh beat is always a drum pick-up: toms climbing the
//     G major pentatonic into the next downbeat. Every fourth bar the climb is
//     a long roll, and at the end of a section it comes with a noise riser and
//     a crash. The bar line is therefore always an arrival, never a stop.
//   - The keys' figures are accented 3 + 3 + 2 + 3 + 3 across the drums'
//     2 + 2 + 2 + 1, so the two only agree once a bar.
//   - Every section ends on the dominant, and the last one runs back into the
//     first (the introduction is only heard again after a speedrun's finale).
//   - It is one song for the whole visit: it starts on the menu and keeps going
//     through rounds and results. The heat of the soup only adds and removes
//     layers; the place in the song never jumps, and the tempo only ever glides.
//
// How it follows play: see "Drive" below.
//
// Form (bars): introduction 4 | first figure 8 | chord hits 4 | arpeggios 8 |
// second figure 8 | breakdown 4 | third figure 8 | back to the first figure.

const BAR = 14; // eighth notes: seven quarter beats
export const BPM = 105; // before any drive. The Studio cuts its videos to this beat
/** One eighth note at that tempo, in seconds. */
const EIGHTH = 30 / BPM;
/** Level of the whole song under the effects. */
const SONG_LEVEL = 0.49;
/**
 * Room for a voice over the song. Every pitched part is rolled off above TOP_HZ (drums above DRUMS_TOP_HZ), and
 * the whole song is dipped by VOICE_DIP_DB around 2.5 kHz, where speech is clearest. Lower them if the song still
 * crowds a voice; raise them if it sounds muffled.
 */
const TOP_HZ = 2600;
const DRUMS_TOP_HZ = 7000;
const VOICE_DIP_DB = -5;
/**
 * The keys (the figure that opens the song and runs through it): the level of an accented note, and how far their
 * filter opens (Hz). They are deliberately soft, round and low. KEYS_GAIN = 0 silences them.
 */
const KEYS_GAIN = 0.045;
const KEYS_TOP_HZ = 850;

// ---------- Drive ----------
//
// How hard the song is being pushed, 0 (as written) to 1. It is one number that glides, and everything follows it
// together: the tempo creeps up, and each part fades in over its own stretch of the way, so nothing ever switches on.
//   - Ranked and 1v1: a high streak takes it up to STREAK_DRIVE. Faster and busier, but still the same mellow song.
//   - Speedrun: the fewer letters are left, the higher it goes, and a small orchestra tells the story (`tale`):
//       trouble    a string quartet chopping at the beat, and a cello singing under it
//       the chase  the chops double up, the violins run in sixteenths, timpani
//       the climb  horns that reach higher with every word, over a low D that refuses to resolve
//       the miracle (finale()) the last letter lifts that D through E flat and F, a horn call rising on each, and
//                  home to the widest, warmest G in the song. Then the keys alone, as if it were the beginning.
// Nothing moves in the first CALM of a round (or of a speedrun's letters).

const CALM = 0.35;
/** How much faster the song is at full drive: 105 to 140 beats a minute. */
const DRIVE_TEMPO = 1 / 3;
/** Where a full streak takes the drive (about 120 beats a minute). */
const STREAK_DRIVE = 0.45;
/** Seconds (a time constant) to follow play, and to settle once a round is over. */
const FOLLOW = 3, SETTLE = 1.4;
/** Levels of the orchestra's parts: the quartet's chops, the running violins, the cello's line, the horns and the timpani. */
const CHOP_GAIN = 0.11, RUN_GAIN = 0.05, CELLO_GAIN = 0.06, HORN_GAIN = 0.085, TIMPANI_GAIN = 0.16;
/** Level of the finale, and how much of the concert hall is around it. */
const FINALE_LEVEL = 1.5, HALL = 0.5;
/** The finale's chords: bass, strings, the horn call's three notes, and the violins on top. E flat and F are borrowed; G is home. */
const MIRACLE = [
  { bass: 39, v: [55, 58, 63], call: [58, 63, 67], top: 70 },
  { bass: 41, v: [57, 60, 65], call: [60, 65, 69], top: 72 },
  { bass: 43, v: [55, 59, 62, 67], call: [62, 67, 71], top: 74 },
];

/** 0 until `a`, 1 from `b`, and a smooth way between. */
const ease = (x: number, a: number, b: number) => {
  const k = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
/** A streak's drive: it starts at the third word in a row and is full at the fifth. `t` is the round's clock. */
export const streakDrive = (level: number, t: number) => (t < GAME_SECONDS * CALM ? 0 : STREAK_DRIVE * Math.max(0, Math.min(1, (level - 2) / 3)));
/** A speedrun's drive, full with the last handful of letters. */
export const runDrive = (left: number) => Math.pow(Math.max(0, Math.min(1, (1 - left / LETTER_COUNT - CALM) / 0.55)), 1.2);

interface Chord {
  /** Eighth of the bar this chord starts on. */
  at: number;
  bass: number;
  /** Four-note voicing, low to high (G3 to B4): the pad and the keys both play it as written. */
  v: number[];
  /** The note the bass uses for its "fifth", in semitones above its root (a slash chord's bass needs another). */
  fifth: number;
}
type Bar = Chord[];
const c = (at: number, bass: number, v: number[], fifth = 7): Chord => ({ at, bass, v, fifth });

/** The main progression: I - vi - IV - ii V, then iii - vi - IV(Lydian) ii - a suspended V that floats back to I. */
const PROG_A: Bar[] = [
  [c(0, 43, [57, 59, 62, 66])], // Gmaj9
  [c(0, 40, [55, 59, 62, 66])], // Em9
  [c(0, 48, [55, 59, 62, 64])], // Cmaj9
  [c(0, 45, [55, 60, 64, 71]), c(8, 50, [57, 60, 64, 67])], // Am9, D9sus4
  [c(0, 47, [57, 62, 66, 69])], // Bm7
  [c(0, 40, [55, 59, 62, 66])], // Em9
  [c(0, 48, [55, 59, 64, 66]), c(8, 45, [55, 60, 62, 64])], // Cmaj7#11, Am11
  [c(0, 38, [57, 60, 64, 67]), c(8, 38, [54, 57, 60, 64])], // D9sus4, D9
];
/** The arpeggio section's progression: a bass line stepping down C B A G, then again to the dominant. */
const PROG_B: Bar[] = [
  [c(0, 48, [55, 59, 62, 64])], // Cmaj9
  [c(0, 47, [57, 62, 66, 69])], // Bm7
  [c(0, 45, [55, 60, 64, 71])], // Am9
  [c(0, 43, [57, 59, 62, 66])], // Gmaj9
  [c(0, 48, [55, 59, 64, 66])], // Cmaj7#11
  [c(0, 47, [57, 62, 66, 69]), c(8, 40, [55, 59, 62, 66])], // Bm7, Em9
  [c(0, 45, [55, 60, 64, 71])], // Am9
  [c(0, 38, [57, 60, 64, 67]), c(8, 38, [54, 57, 60, 64])], // D9sus4, D9
];
/** The breakdown. */
const PROG_C: Bar[] = [
  [c(0, 36, [59, 62, 64, 66])], // Cmaj9#11
  [c(0, 40, [55, 59, 62, 66])], // Em9
  [c(0, 45, [55, 60, 62, 64])], // Am11
  [c(0, 38, [57, 60, 64, 67]), c(8, 38, [54, 57, 60, 64])], // D9sus4, D9
];

/**
 * The keys' figures: which note of the chord (0 lowest, 3 highest) on each eighth. All three share their accents
 * (3 + 3 + 2 + 3 + 3); the first holds the top note on them, the others let the accented note move.
 */
const FIGURES = [
  [3, 0, 1, 3, 0, 2, 3, 1, 3, 0, 1, 2, 0, 1],
  [2, 0, 1, 3, 0, 1, 2, 1, 3, 0, 2, 3, 0, 1],
  [3, 1, 0, 2, 1, 0, 3, 0, 2, 1, 0, 3, 1, 2],
];
const ACCENT = [0, 3, 6, 8, 11];

type Kind = 'intro' | 'groove' | 'hits' | 'arp' | 'break';
/** `figure` picks the shape the keys play (an index into FIGURES). */
const SECTIONS: { kind: Kind; bars: number; prog: Bar[]; figure: number }[] = [
  { kind: 'intro', bars: 4, prog: PROG_A, figure: 0 },
  { kind: 'groove', bars: 8, prog: PROG_A, figure: 0 },
  { kind: 'hits', bars: 4, prog: PROG_A, figure: 0 },
  { kind: 'arp', bars: 8, prog: PROG_B, figure: 0 },
  { kind: 'groove', bars: 8, prog: PROG_A, figure: 1 },
  { kind: 'break', bars: 4, prog: PROG_C, figure: 0 },
  { kind: 'groove', bars: 8, prog: PROG_A, figure: 2 },
];
/** The song bar by bar. `last` marks the final bar of a section. */
const FORM = SECTIONS.flatMap((s) => Array.from({ length: s.bars }, (_, bar) => ({
  kind: s.kind, bar, chords: s.prog[bar], figure: FIGURES[s.figure], last: bar === s.bars - 1,
})));
const INTRO_BARS = SECTIONS[0].bars;
/** The bar of the song at a bar count since it started: the introduction once, then the rest round and round. */
const formAt = (bar: number) => FORM[bar < FORM.length ? bar : INTRO_BARS + ((bar - INTRO_BARS) % (FORM.length - INTRO_BARS))];

/** The arpeggio section: positions in the chord spread over two octaves, one per sixteenth, and which sixteenths sound. */
const ARP_RUNS = [
  [0, 2, 4, 3, 1, 3, 5, 4, 2, 4, 6, 5, 3, 5, 7, 6, 4, 6, 5, 3, 4, 2, 3, 1, 2, 0, 1, 3],
  [7, 5, 6, 4, 5, 3, 4, 2, 3, 1, 2, 0, 1, 3, 2, 4, 3, 5, 4, 6, 5, 7, 6, 4, 5, 3, 4, 6],
];
const ARP_RHYTHM = ['x.xxx.xx.xxx.xxx.xx.xxxx.xxx', 'xxx.xx.xxxx.x.xxx.xxx.xx.xxx'];
/** The toms' climb at the end of a bar: G major pentatonic from the low G. */
const CLIMB = [43, 45, 47, 50, 52, 55, 57, 59, 62, 64, 67];

type Wave = OscillatorType;

export interface AudioMix {
  music: number; // 0..1, same scale as the player settings
  sfx: number;
  ambient: number;
}

/**
 * Recordings put the song first: it plays a little louder than in the game, and the notes of play
 * (one per letter picked, then the answer when a word is served) sit a little under it. The Studio's sliders apply on top.
 */
const RECORDING = { music: 1.4, select: 0.6, word: 0.8 };

export class ChipAudio {
  /** Levels of the notes of play, against the other effects. Only recordings turn them down. */
  private selectLevel = 1;
  private wordLevel = 1;
  private ctx: BaseAudioContext | null = null;
  /** Offline rendering: overrides the context clock (seconds; may be negative = before the window). */
  private clock: number | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  /** Music inputs: rhythm is dry (bass, drums); lush is a stereo chorus (the pad); keys is a flanger; melodic feeds the echo. */
  private rhythm!: GainNode;
  private lush!: GainNode;
  private keys!: GainNode;
  private melodic!: GainNode;
  /** A slow, uneven pitch drift (in cents) shared by every pitched voice of the song: the wobble of a worn tape. */
  private wow!: GainNode;
  private pulse12!: PeriodicWave;
  /** Everything of the song but the finale, which clears it out of the way. */
  private band!: GainNode;
  /** The orchestra during play, and in the finale. */
  private quartet!: GainNode;
  private stage!: GainNode;
  /** A player's vibrato, in cents, for long notes. */
  private vibrato!: GainNode;
  /** The drive as the orchestra hears it: a speedrun's only. */
  private tale = 0;
  private racing = false;
  /** The finale's chords while they sound, for the effects to play along with. */
  private miracle: { at: number; e: number; until: number } | null = null;
  /** The echoes' delay lines, which follow the tempo. */
  private echoes: DelayNode[] = [];
  /** The drive now, where it is heading, and how fast. */
  private push = 0;
  private pushTo = 0;
  private pushTime = FOLLOW;
  /** One eighth note at the tempo right now, seconds. */
  private eighth = EIGHTH;
  /** Offline: the tempo stays put, for videos cut to the beat. */
  private steady = false;
  /** Fades the music in and out, instead of cutting held notes. */
  private musicGate!: GainNode;
  private sfxBus!: GainNode;
  /** Where every effect plays into: a warm low-pass, a small room and an echo in time with the song. */
  private touch!: GainNode;
  /** Offline: how far the song heard under this clip is ahead of the song the clip itself would play, seconds. */
  private songShift = 0;
  /** The notes of the word being spelled, and the last answers given (so the next one is different). */
  private line: number[] = [];
  private lastStart = 0;
  private lastSelect = -9;
  private lastWord = -9;
  private lastChime = -9;
  private lastAnswer = -1;
  private recent: string[] = [];
  private heat = 0;
  private ambBus!: GainNode;
  private noiseBuf!: AudioBuffer;
  private musicOn = false;
  private ambientOn = false;
  private intensity = 0; // 0 simmer (and the menu), 1 boil, 2 rolling boil
  private nextNote = 0;
  private step = 0;
  private nextBubble = 0;
  private bed: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private autoplaying = false;
  /** Live only: the music waits while the tab is hidden or Soup Studio is open. */
  private held = false;
  private quiet = false;

  /** Must be called from a user gesture (browser autoplay rules). */
  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.init(new Ctx());
      this.applyVolumes();
      subscribeSettings(() => this.applyVolumes());
      window.setInterval(() => this.schedule(), 25);
      // Timers slow to a crawl in a hidden tab: hold the music the moment the tab goes away, not a second later.
      document.addEventListener('visibilitychange', () => this.schedule());
    }
    const live = this.ctx as AudioContext;
    if (live.state === 'suspended') void live.resume();
  }

  /**
   * Play the song from the menu onwards. Browsers only allow sound after the visitor has touched the page, so
   * this starts at once where that is already true and otherwise on the first tap, click or key press anywhere.
   */
  autoplay(): void {
    if (this.autoplaying) return;
    this.autoplaying = true;
    const gestures = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'];
    const attempt = () => {
      this.unlock();
      const ctx = this.ctx as AudioContext | null;
      if (!ctx) return;
      this.startMusic();
      if (ctx.state === 'running') for (const g of gestures) window.removeEventListener(g, attempt, true);
    };
    for (const g of gestures) window.addEventListener(g, attempt, { capture: true, passive: true });
    if ((navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive) attempt();
  }

  /** Live only: hold the music (it fades out and keeps its place) or let it carry on. */
  hold(on: boolean): void {
    this.held = on;
    this.schedule();
  }

  private init(ctx: BaseAudioContext): void {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.musicBus = ctx.createGain();
    this.sfxBus = ctx.createGain();
    this.ambBus = ctx.createGain();
    for (const b of [this.musicBus, this.sfxBus, this.ambBus]) b.connect(this.master);
    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.initMusic(ctx);
    this.initEffects(ctx);
  }

  private initEffects(ctx: BaseAudioContext): void {
    this.touch = ctx.createGain();
    this.touch.gain.value = SFX_LEVEL;
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = SFX_TOP_HZ;
    warm.Q.value = 0.5;
    this.touch.connect(warm).connect(this.sfxBus);
    // A small, dark room: noise that dies away and dulls as it goes.
    const len = Math.round(ctx.sampleRate * 0.9);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let y = 0;
      for (let i = 0; i < len; i++) {
        const k = i / len;
        y += (Math.random() * 2 - 1 - y) * (0.35 - 0.27 * k);
        d[i] = y * Math.pow(1 - k, 3) * Math.min(1, i / 300);
      }
    }
    const room = ctx.createConvolver();
    room.buffer = ir;
    const roomLevel = ctx.createGain();
    roomLevel.gain.value = ROOM;
    warm.connect(room).connect(roomLevel).connect(this.sfxBus);
    const echo = ctx.createDelay(1);
    echo.delayTime.value = EIGHTH * 1.5;
    this.echoes.push(echo);
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 1200;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.25;
    const echoLevel = ctx.createGain();
    echoLevel.gain.value = ECHO;
    warm.connect(echo).connect(damp).connect(feedback).connect(echo);
    damp.connect(echoLevel).connect(this.sfxBus);
  }

  /** The music's voices and effects: voices → (rhythm | lush | keys | melodic) → a warm low-pass → the music bus. */
  private initMusic(ctx: BaseAudioContext): void {
    this.musicGate = ctx.createGain();
    this.musicGate.connect(this.musicBus);
    const level = ctx.createGain();
    level.gain.value = SONG_LEVEL;
    level.connect(this.musicGate);
    this.band = ctx.createGain();
    this.band.connect(level);
    // Room for a voice: a dip where speech is clearest; every pitched part rolled off well below the high mids
    // (`warm`), the drums more gently (so the hats keep a little air, above where a voice sits).
    const room = ctx.createBiquadFilter();
    room.type = 'peaking';
    room.frequency.value = 2500;
    room.Q.value = 0.7;
    room.gain.value = VOICE_DIP_DB;
    room.connect(this.band);
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = TOP_HZ;
    warm.Q.value = 0.5;
    warm.connect(room);
    const drumsTop = ctx.createBiquadFilter();
    drumsTop.type = 'lowpass';
    drumsTop.frequency.value = DRUMS_TOP_HZ;
    drumsTop.Q.value = 0.5;
    drumsTop.connect(room);
    this.rhythm = ctx.createGain();
    this.rhythm.connect(drumsTop);
    // The bass and the low toms are pitched too, but they live far below any of this: they share the drums' path.

    // A thin pulse wave (an eighth of the cycle high): the arpeggios.
    const partials = 48;
    const real = new Float32Array(partials);
    for (let k = 1; k < partials; k++) real[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * 0.125);
    this.pulse12 = ctx.createPeriodicWave(real, new Float32Array(partials));

    // Tape drift: two slow sweeps that never line up, a few cents each, added to every pitched voice.
    this.wow = ctx.createGain();
    for (const [rate, cents] of [[0.37, 4], [0.11, 5]]) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = rate;
      const depth = ctx.createGain();
      depth.gain.value = cents;
      lfo.connect(depth).connect(this.wow);
      lfo.start();
    }

    // Chorus for the pad: two short delay lines, left and right, swept in opposite directions by one slow LFO.
    this.lush = ctx.createGain();
    const dry = ctx.createGain();
    dry.gain.value = 0.8;
    this.lush.connect(dry).connect(warm);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.31;
    for (const side of [-1, 1]) {
      const delay = ctx.createDelay(0.05);
      delay.delayTime.value = 0.017;
      const depth = ctx.createGain();
      depth.gain.value = side * 0.003;
      lfo.connect(depth).connect(delay.delayTime);
      const wet = ctx.createGain();
      wet.gain.value = 0.5;
      this.lush.connect(delay).connect(wet);
      if (ctx.createStereoPanner) {
        const pan = ctx.createStereoPanner();
        pan.pan.value = side * 0.7;
        wet.connect(pan).connect(warm);
      } else wet.connect(warm);
    }
    lfo.start();

    // Echo for the arpeggios and, more quietly, the keys: three sixteenths late, each repeat darker and quieter.
    this.melodic = ctx.createGain();
    this.melodic.connect(warm);
    const echo = ctx.createDelay(1);
    echo.delayTime.value = EIGHTH * 1.5;
    this.echoes.push(echo);
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 1500;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.36;
    const echoLevel = ctx.createGain();
    echoLevel.gain.value = 0.34;
    this.melodic.connect(echo).connect(damp).connect(feedback).connect(echo);
    damp.connect(echoLevel).connect(warm);

    // A slow sweep on the keys: a very short delay, barely fed back, so they shimmer without any metallic ring.
    this.keys = ctx.createGain();
    this.keys.connect(warm);
    const flange = ctx.createDelay(0.02);
    flange.delayTime.value = 0.0055;
    const sweep = ctx.createOscillator();
    sweep.frequency.value = 0.13;
    const sweepDepth = ctx.createGain();
    sweepDepth.gain.value = 0.002;
    sweep.connect(sweepDepth).connect(flange.delayTime);
    sweep.start();
    const regen = ctx.createGain();
    regen.gain.value = 0.15;
    const flangeLevel = ctx.createGain();
    flangeLevel.gain.value = 0.5;
    this.keys.connect(flange).connect(regen).connect(flange);
    flange.connect(flangeLevel).connect(warm);
    const keysEcho = ctx.createGain();
    keysEcho.gain.value = 0.3;
    this.keys.connect(keysEcho).connect(echo);

    // The orchestra: the quartet shares the pad's chorus, so four players sound like a section. The finale is in a
    // hall: two seconds of dark, slowly fading air. Only the finale, as it is the most work for a phone here.
    const len = Math.round(ctx.sampleRate * 2);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let y = 0;
      for (let i = 0; i < len; i++) {
        const k = i / len;
        y += (Math.random() * 2 - 1 - y) * (0.3 - 0.24 * k);
        d[i] = y * Math.pow(1 - k, 2.5) * Math.min(1, i / 900);
      }
    }
    const hall = ctx.createConvolver();
    hall.buffer = ir;
    const hallLevel = ctx.createGain();
    hallLevel.gain.value = HALL;
    hall.connect(hallLevel).connect(level);
    this.quartet = ctx.createGain();
    this.quartet.connect(this.lush);
    const send = ctx.createGain();
    send.gain.value = 0.15;
    this.quartet.connect(send).connect(echo);
    this.stage = ctx.createGain();
    this.stage.gain.value = FINALE_LEVEL;
    const velvet = ctx.createBiquadFilter();
    velvet.type = 'lowpass';
    velvet.frequency.value = 3200;
    velvet.Q.value = 0.5;
    this.stage.connect(velvet).connect(level);
    velvet.connect(hall);
    const hand = ctx.createOscillator();
    hand.frequency.value = 5.2;
    this.vibrato = ctx.createGain();
    this.vibrato.gain.value = 8;
    hand.connect(this.vibrato);
    hand.start();
  }

  /** A synth bound to an offline context with a fixed mix. Drive it with at() and advanceTo(). */
  static offline(ctx: OfflineAudioContext, mix: AudioMix, songShift = 0, steady = false): ChipAudio {
    const a = new ChipAudio();
    a.steady = steady;
    a.songShift = songShift;
    a.init(ctx);
    a.master.gain.value = 1;
    a.musicBus.gain.value = mix.music * 0.55 * RECORDING.music;
    a.selectLevel = RECORDING.select;
    a.wordLevel = RECORDING.word;
    a.sfxBus.gain.value = mix.sfx;
    a.ambBus.gain.value = mix.ambient;
    return a;
  }

  /** Offline: run `fn` as if it happened at time t (seconds into the rendered window). */
  at(t: number, fn: (a: ChipAudio) => void): void {
    this.clock = t;
    try {
      fn(this);
    } finally {
      this.clock = null;
    }
  }

  /** Offline: schedule music and bubbling up to time t. */
  advanceTo(t: number): void {
    this.schedule(t);
  }

  private applyVolumes(): void {
    if (!this.ctx) return;
    const s = getSettings();
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(s.muted ? 0 : 1, t, 0.02);
    this.musicBus.gain.setTargetAtTime(s.music * 0.55, t, 0.02);
    this.sfxBus.gain.setTargetAtTime(s.sfx, t, 0.02);
    this.ambBus.gain.setTargetAtTime(s.ambient, t, 0.02);
  }

  private get now(): number {
    return this.clock ?? (this.ctx ? this.ctx.currentTime : 0);
  }

  /** For AudioParam automation, which rejects negative times. */
  private get nowParam(): number {
    return Math.max(0, this.now);
  }

  /** Add the tape drift to a voice of the song. Returns the undo, for when the voice has finished. */
  private drift(...oscs: OscillatorNode[]): () => void {
    for (const o of oscs) this.wow.connect(o.detune);
    return () => {
      for (const o of oscs) this.wow.disconnect(o.detune);
    };
  }

  private tone(
    freq: number, t0: number, dur: number,
    opts: { type?: Wave; wave?: PeriodicWave; gain?: number; slide?: number; bus?: GainNode; filter?: number; drift?: boolean; attack?: number } = {},
  ): void {
    const ctx = this.ctx;
    if (!ctx || t0 < 0) return; // t0 < 0 only offline: before the rendered window
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    if (opts.wave) osc.setPeriodicWave(opts.wave);
    else osc.type = opts.type ?? 'square';
    osc.frequency.setValueAtTime(freq, t0);
    if (opts.slide) osc.frequency.exponentialRampToValueAtTime(opts.slide, t0 + dur);
    const peak = opts.gain ?? 0.08;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + (opts.attack ?? 0.006));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let node: AudioNode = osc;
    if (opts.filter) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = opts.filter;
      osc.connect(f);
      node = f;
    }
    node.connect(g);
    g.connect(opts.bus ?? this.sfxBus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
    if (opts.drift) release(osc, node, g, this.drift(osc));
    else release(osc, node, g);
  }

  /**
   * A two-operator FM voice, the sound of a 16-bit bass: one sine bends the pitch of another, hard at
   * the start of the note and less as it rings. `ratio` is the bending sine's pitch relative to the note,
   * `index` how hard it bends. Plucked by default; `hold` keeps the note at level until it ends.
   */
  private fm(freq: number, t0: number, dur: number, o: { ratio: number; index: number; gain: number; bus: GainNode; hold?: boolean }): void {
    const ctx = this.ctx;
    if (!ctx || t0 < 0) return;
    const carrier = ctx.createOscillator();
    const bender = ctx.createOscillator();
    const depth = ctx.createGain();
    const g = ctx.createGain();
    carrier.frequency.value = freq;
    bender.frequency.value = freq * o.ratio;
    depth.gain.setValueAtTime(freq * o.index, t0);
    depth.gain.exponentialRampToValueAtTime(freq * o.index * 0.08, t0 + Math.min(dur * 0.6, 0.5));
    bender.connect(depth).connect(carrier.frequency);
    let end = t0 + dur;
    if (o.hold) {
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(o.gain, t0 + 0.006);
      g.gain.setTargetAtTime(o.gain * 0.6, t0 + 0.006, 0.14);
      g.gain.setTargetAtTime(0, t0 + dur, 0.025);
      end += 0.15;
    } else {
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(o.gain, t0 + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    }
    carrier.connect(g).connect(o.bus);
    carrier.start(t0);
    bender.start(t0);
    carrier.stop(end + 0.02);
    bender.stop(end + 0.02);
    release(carrier, bender, depth, g, this.drift(carrier, bender));
  }

  /**
   * A note on the keys: a triangle wave behind a low filter, with a soft attack (no click, no bell) and a round
   * decay. Nothing of it reaches the mids a voice uses.
   */
  private key(note: number, t0: number, dur: number, gain: number): void {
    const ctx = this.ctx;
    if (!ctx || t0 < 0 || gain <= 0) return;
    const freq = midi(note);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 0.5;
    f.frequency.value = Math.min(KEYS_TOP_HZ, freq * 2.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.018);
    g.gain.setTargetAtTime(gain * 0.2, t0 + 0.018, dur * 0.35);
    g.gain.setTargetAtTime(0, t0 + dur, 0.06);
    osc.connect(f).connect(g).connect(this.keys);
    osc.start(t0);
    osc.stop(t0 + dur + 0.4);
    release(osc, f, g, this.drift(osc));
  }

  /**
   * A held chord of the song: every frequency as a detuned pair of saws through one low-pass filter that moves
   * from cutoff[0] to cutoff[1], with a soft attack and release. Offline, a chord that is already sounding when
   * the clip opens fades in at the clip's first sample rather than being dropped.
   */
  private swell(
    freqs: number[], t0: number, dur: number,
    o: { gain: number; attack: number; release: number; cutoff: [number, number]; detune: number; bus: GainNode },
  ): void {
    const ctx = this.ctx;
    if (!ctx || t0 + dur < 0.06) return;
    const start = Math.max(0, t0);
    const stop = t0 + dur + o.release;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(o.cutoff[0], start);
    f.frequency.linearRampToValueAtTime(o.cutoff[1], t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(o.gain, start + (t0 < 0 ? 0.03 : o.attack));
    g.gain.setTargetAtTime(0, t0 + dur, o.release / 4);
    f.connect(g).connect(o.bus);
    const oscs: OscillatorNode[] = [];
    for (const freq of freqs) {
      for (const cents of [-o.detune, o.detune]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = freq;
        osc.detune.value = cents;
        osc.connect(f);
        osc.start(start);
        osc.stop(stop);
        oscs.push(osc);
      }
    }
    release(oscs[oscs.length - 1], ...oscs, f, g, this.drift(...oscs));
  }

  /**
   * Strings or horns: a saw per note through one filter that opens with the attack, the way a bow bites or a horn
   * speaks, and closes as the note settles. `section` doubles each note a little out of tune; `sing` adds vibrato.
   */
  private blow(
    notes: readonly number[], t0: number, dur: number, gain: number,
    o: { bus: GainNode; attack: number; release: number; bright: number; rest: number; sustain?: number; section?: boolean; sing?: boolean },
  ): void {
    const ctx = this.ctx;
    if (!ctx || t0 < 0 || gain < 0.001) return;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 0.6;
    f.frequency.setValueAtTime(o.rest * 0.5, t0);
    f.frequency.linearRampToValueAtTime(o.bright, t0 + o.attack);
    f.frequency.setTargetAtTime(o.rest, t0 + o.attack, Math.max(0.03, dur * 0.3));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + o.attack);
    g.gain.setTargetAtTime(gain * (o.sustain ?? 0.8), t0 + o.attack, Math.max(0.02, dur * 0.4));
    g.gain.setTargetAtTime(0, t0 + dur, o.release / 4);
    f.connect(g).connect(o.bus);
    const oscs: OscillatorNode[] = [];
    for (const note of notes) {
      for (const cents of o.section ? [-7, 7] : [0]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = midi(note);
        osc.detune.value = cents + (Math.random() * 2 - 1) * 4;
        if (o.sing) this.vibrato.connect(osc.detune);
        osc.connect(f);
        osc.start(t0);
        osc.stop(t0 + dur + o.release * 1.5);
        oscs.push(osc);
      }
    }
    release(oscs[oscs.length - 1], ...oscs, f, g, () => {
      if (o.sing) for (const osc of oscs) this.vibrato.disconnect(osc.detune);
    });
  }

  /** A short, biting bow stroke. */
  private chop(notes: readonly number[], t0: number, dur: number, gain: number): void {
    this.blow(notes, t0, dur, gain * vary(0.12), { bus: this.quartet, attack: 0.014, release: 0.12, bright: 2300, rest: 800, sustain: 0.35 });
  }

  private horns(notes: readonly number[], t0: number, dur: number, gain: number, bus: GainNode, attack = 0.07): void {
    this.blow(notes, t0, dur, gain, { bus, attack, release: 0.3, bright: 1150, rest: 750, section: true });
  }

  private timpani(note: number, t0: number, gain: number, bus: GainNode): void {
    if (gain < 0.004) return;
    const f = midi(note);
    this.tone(f * 1.06, t0, 0.8, { type: 'sine', gain, slide: f, bus });
    this.tone(f * 1.5, t0, 0.35, { type: 'sine', gain: gain * 0.35, bus });
    this.noise(t0, 0.05, gain * 0.25, 320, 'lowpass', bus);
  }

  private noise(t0: number, dur: number, gain: number, freq: number, type: BiquadFilterType, bus: GainNode): void {
    const ctx = this.ctx;
    if (!ctx || t0 < 0) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(bus);
    src.start(t0, Math.random() * 0.5);
    src.stop(t0 + dur + 0.02);
    release(src, f, g);
  }

  /**
   * A cymbal played backwards: noise that grows and brightens all the way to `t0 + dur`, then stops dead.
   * Offline, one already under way when the clip opens starts part-way up.
   */
  private riser(t0: number, dur: number, gain: number): void {
    const ctx = this.ctx;
    if (!ctx || t0 + dur < 0.1) return;
    const start = Math.max(0, t0);
    const done = (start - t0) / dur; // how far up it already is
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 0.9;
    f.frequency.setValueAtTime(400 * Math.pow(9, done), start);
    f.frequency.exponentialRampToValueAtTime(2400, t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0004 * Math.pow(gain / 0.0004, done), start);
    g.gain.exponentialRampToValueAtTime(gain, t0 + dur);
    g.gain.setTargetAtTime(0, t0 + dur, 0.012);
    src.connect(f).connect(g).connect(this.rhythm);
    src.start(start);
    src.stop(t0 + dur + 0.1);
    release(src, f, g);
  }

  // ---------- Effects ----------

  /** The song's step (eighth notes since it began) at time t. */
  private stepAt(t: number): number {
    return Math.max(0, this.step - Math.ceil((this.nextNote - t - this.songShift) / this.eighth - 1e-6));
  }

  /** The notes between `low` and `high` that sit well with the song at time t: its chord, and whatever of the scale doesn't rub against it. */
  private notes(t: number, low = LOW, high = HIGH): number[] {
    let pcs = PENTA;
    const m = this.miracle;
    if (m && t >= m.at - 0.05 && t < m.until) pcs = MIRACLE[Math.min(2, Math.floor((t - m.at + 0.05) / (m.e * 3)))].call.map((n) => n % 12);
    else if (this.musicOn) {
      const step = this.stepAt(t + 0.05); // a note just before a change belongs to the chord it rings into
      const { chords } = formAt(Math.floor(step / BAR));
      const chord = chords.reduce((a, b) => (b.at <= step % BAR ? b : a));
      const own = chord.v.map((n) => n % 12);
      pcs = [...own, ...PENTA.filter((p) => !own.some((o) => [1, 11].includes((o - p + 12) % 12)))];
    }
    const out: number[] = [];
    for (let n = low; n <= high; n++) if (pcs.includes(n % 12)) out.push(n);
    return out;
  }

  /** The first sixteenth of the song (or whole `steps` of them) at least `wait` seconds after t. */
  private onGrid(t: number, wait = 0.06, steps = 1): number {
    if (!this.musicOn) return t + wait;
    const s = (this.eighth / 2) * steps, from = this.nextNote - this.songShift;
    return from + Math.ceil((t + wait - from) / s) * s;
  }

  /** One strike of a felt mallet. `bright` 0 (muffled) to 1. Never quite the same twice. */
  private mallet(note: number, t0: number, gain: number, dur = 0.42, bright = 0.5, bend = 0): void {
    const t = t0 + (t0 > this.now ? Math.random() * 0.012 : 0);
    const f = midi(note) * Math.pow(2, ((Math.random() * 2 - 1) * 5) / 1200);
    const g = gain * vary(0.16), b = Math.max(0, bright * vary(0.35)), d = dur * vary(0.2);
    this.tone(f, t, d, { type: 'sine', gain: g, bus: this.touch, drift: true, attack: 0.004 + Math.random() * 0.005, slide: bend ? f * Math.pow(2, bend / 12) : undefined });
    // The octave carries it on a phone speaker; the fourth harmonic is the wood, gone almost at once.
    this.tone(f * 2, t, d * 0.45, { type: 'sine', gain: g * (0.14 + 0.2 * b), bus: this.touch, drift: true });
    this.tone(f * 4 * vary(0.01), t, 0.045 + Math.random() * 0.03, { type: 'sine', gain: g * (0.02 + 0.13 * b), bus: this.touch, attack: 0.003 });
    this.noise(t, 0.016, g * (0.1 + 0.12 * b), 900 + Math.random() * 900, 'bandpass', this.touch);
  }

  /** Soft electric keys: notes that swell in and ring under the song, rolled like a hand would. */
  private bloom(notes: readonly number[], t: number, gain: number, dur: number): void {
    notes.forEach((n, i) => {
      const at = t + i * (0.014 + Math.random() * 0.016), f = midi(n), g = (gain * vary(0.12)) / Math.sqrt(notes.length);
      this.tone(f, at, dur * vary(0.15), { type: 'sine', gain: g, bus: this.touch, drift: true, attack: 0.035 });
      this.tone(f * 2, at, dur * 0.4, { type: 'sine', gain: g * 0.16, bus: this.touch, drift: true, attack: 0.02 });
    });
  }

  /** A glassy touch for rare words: two soft notes at most, and only one if there was one a moment ago. */
  private chime(t: number, gain = 0.03): void {
    const pool = this.notes(t, 74, TOP);
    const again = t - this.lastChime < 5;
    this.lastChime = t;
    const a = pick(pool), b = pick(pool.filter((n) => Math.abs(n - a) > 2));
    (again || b === undefined ? [a] : [a, b]).forEach((n, i) => {
      const at = t + (i * this.eighth) / 2 + Math.random() * 0.01;
      for (const cents of [-4, 4]) this.tone(midi(n) * Math.pow(2, cents / 1200), at, 0.9 * vary(0.2), { type: 'sine', gain: (gain * vary(0.15)) / 2, bus: this.touch, drift: true, attack: 0.018 });
    });
  }

  /** `n` notes of the chord spread over the range, low to high: never the same spread as the last few. */
  private spread(t: number, n: number, low: number, high: number): number[] {
    const pool = this.notes(t, low, high);
    let out: number[] = [];
    for (let tries = 0; tries < 6; tries++) {
      out = [];
      for (const x of [...pool].sort(() => Math.random() - 0.5)) if (out.length < n && out.every((o) => Math.abs(o - x) > 2)) out.push(x);
      out.sort((a, b) => a - b);
      if (!this.recent.includes(out.join())) break;
    }
    this.recent = [...this.recent.slice(-5), out.join()];
    return out;
  }

  /** A letter picked: the next note of a little melody that wanders upwards as the word grows. */
  select(index: number): void {
    const t = this.now, pool = this.notes(t);
    let note: number;
    if (index === 0 || !this.line.length) {
      const starts = pool.slice(0, 4).filter((n) => n !== this.lastStart);
      note = this.lastStart = pick(starts);
      this.line = [];
    } else {
      const last = this.line[this.line.length - 1], before = this.line[this.line.length - 2];
      const up = pool.filter((n) => n > last), down = pool.filter((n) => n < last && n !== before).reverse();
      const r = Math.random();
      note = (r < 0.22 && this.line.length > 1 ? down[0] : r > 0.85 ? up[1] : up[0]) ?? down[1 + Math.floor(Math.random() * 3)] ?? down[0] ?? last;
    }
    this.line.push(note);
    // A hand leans on some notes and brushes past others, the more so the faster it goes.
    const quick = t - this.lastSelect < 0.11;
    this.lastSelect = t;
    this.mallet(note, t, SELECT_GAIN * this.selectLevel * (quick ? 0.65 : 1) * (this.line.length % 2 ? 1 : 0.82), 0.3, 0.35);
  }

  /** A letter taken back: the note before it, muffled. */
  deselect(): void {
    this.line.pop();
    this.mallet(this.line[this.line.length - 1] ?? pick(this.notes(this.now).slice(0, 3)), this.now, SELECT_GAIN * 0.6 * this.selectLevel, 0.14, 0.1);
  }

  /** A word served: its melody comes to rest at once, then the answer arrives in time with the song. `plain` leaves the answer out. */
  word(length: number, plain = false): void {
    const t = this.now, level = WORD_GAIN * this.wordLevel;
    const last = this.line[this.line.length - 1] ?? 71;
    this.line = [];
    // Home: the nearest chord note below where the letters got to, with a warm one under it.
    const home = this.notes(t, 60, 76).filter((n) => n !== last).reduce((a, b) => (Math.abs(b - last + 2) < Math.abs(a - last + 2) ? b : a));
    this.mallet(home, t, level, 0.5, 0.45);
    this.bloom([pick(this.notes(t, home - 12, home - 5))], t, KEYS_FX_GAIN * this.wordLevel, 0.55);
    const rushed = t - this.lastWord < 2.2;
    this.lastWord = t;
    const n = (length >= 10 ? 4 : length >= 7 ? 3 : length >= 5 ? 2 : 1) - (rushed ? 1 : 0);
    if (plain || n < 1) return;
    const at = this.onGrid(t, 0.07);
    const answer = (this.lastAnswer = pick([0, 1, 2].filter((a) => a !== this.lastAnswer)));
    if (answer === 0) {
      // A phrase on the sixteenths, up, down or turning.
      const up = this.spread(at, n, 67, 81);
      const shape = pick([up, [...up].reverse(), [...up.slice(1), up[0]]]);
      shape.forEach((m, i) => this.mallet(m, at + (i * this.eighth) / 2, level * (0.62 - i * 0.07), 0.45, 0.4));
    } else if (answer === 1) {
      // One rolled chord.
      const gap = 0.018 + Math.random() * 0.02;
      this.spread(at, n + 1, 62, 79).forEach((m, i) => this.mallet(m, at + i * gap, (level * 0.8) / Math.sqrt(n + 1), 0.6, 0.3));
    } else {
      // The keys, with a single mallet on the off-beat.
      this.bloom(this.spread(at, n + 1, 55, 74), at, KEYS_FX_GAIN * 1.5 * this.wordLevel, 0.9);
      this.mallet(pick(this.notes(at, 71, 81)), at + this.eighth, level * 0.4, 0.4, 0.3);
    }
  }

  /** A wrong word: two soft knocks on wood, sinking. */
  reject(): void {
    const t = this.now, low = this.notes(t, 50, 60);
    this.line = [];
    const a = pick(low.slice(2)), b = low.filter((n) => n < a - 1).pop() ?? low[0];
    this.mallet(a, t, 0.12, 0.16, 0.25, -0.6);
    this.mallet(b, t + 0.11 * vary(0.15), 0.12, 0.24, 0.1, -1.2);
  }

  short(): void {
    this.line = [];
    this.mallet(pick(this.notes(this.now, 55, 62)), this.now, 0.07, 0.12, 0.1);
  }

  /** The streak's heat after a word. Only a new high gets a flourish: the hotter it is, the fuller the chord. Returns whether there was one. */
  combo(level: number): boolean {
    const news = level > this.heat && level > 1;
    this.heat = level;
    if (!news) return false;
    const at = this.onGrid(this.now, 0.08), n = Math.min(level, 5);
    this.bloom(this.spread(at, Math.min(4, n), 55, 76), at, (KEYS_FX_GAIN + n * 0.008) * this.wordLevel, 0.7 + n * 0.15);
    this.spread(at, n >= 4 ? 3 : 2, 67, TOP).forEach((m, i) => this.mallet(m, at + (i * this.eighth) / 2, WORD_GAIN * this.wordLevel * 0.55, 0.5, 0.4));
    return true;
  }

  /** The streak is over: the next one starts its climb again. */
  cool(): void {
    this.heat = 0;
  }

  rare(): void {
    this.chime(this.onGrid(this.now, 0.2));
  }

  /** The soup heats up: the keys lean in, and two notes rise on the eighths. */
  phase(index: number): void {
    const at = this.onGrid(this.now, 0.02, 2);
    this.bloom(this.spread(at, 3, 50, 69), at, 0.07 + index * 0.01, 1.4);
    this.spread(at, 2, 67, 81).forEach((m, i) => this.mallet(m, at + i * this.eighth, 0.07, 0.5, 0.4));
  }

  countdown(go: boolean): void {
    const t = this.now;
    if (!go) return this.mallet(pick(this.notes(t, 64, 71)), t, 0.1, 0.35, 0.4);
    this.mallet(pick(this.notes(t, 72, 78)), t, 0.11, 0.6, 0.5);
    this.bloom(this.spread(t, 4, 52, 71), t, 0.09, 1.1);
  }

  /** Time's up: a slow fall down the chord, and the keys to rest on. */
  timeUp(): void {
    const t = this.now;
    this.line = [];
    this.heat = 0;
    this.mallet(this.notes(t, 74, 81).pop()!, t, 0.1, 0.5, 0.4);
    const at = this.onGrid(t, 0.07);
    this.spread(at, 3, 60, 76).reverse().forEach((m, i) => this.mallet(m, at + (i * this.eighth) / 2, 0.09 - i * 0.01, 0.6, 0.3));
    this.bloom(this.spread(at, 3, 48, 64), at + this.eighth * 1.5, 0.1, 1.6);
  }

  /** The score counting up: fingertips on wood, barely pitched. */
  tick(): void {
    const t = this.now;
    this.noise(t, 0.018, 0.028 * vary(0.35), 700 + Math.random() * 900, 'bandpass', this.touch);
    if (Math.random() < 0.6) this.tone(midi(pick(this.notes(t, 67, 79))), t, 0.06, { type: 'sine', gain: 0.016 * vary(0.3), bus: this.touch });
  }

  /** The result: a wide rolled chord that opens up and rings. */
  reveal(): void {
    const t = this.now, at = this.onGrid(t, 0.02);
    this.bloom(this.spread(at, 4, 50, 71), at, 0.11, 1.9);
    this.spread(at, 4, 62, 81).forEach((m, i) => this.mallet(m, at + i * 0.045 * vary(0.2), 0.065, 0.8, 0.35));
    this.chime(at + this.eighth * 2, 0.024);
  }

  click(): void {
    this.mallet(pick(this.notes(this.now, 67, 76)), this.now, 0.06, 0.12, 0.3);
  }

  /** One crouton landing in the jar: a dry little crunch, and a note that drifts up as the jar fills. */
  crunch(index: number): void {
    const t = this.now, pool = this.notes(t, 64, TOP), span = pool.length - 2;
    // Up the range and back down again, so a full jar never turns shrill.
    const k = index % (span * 2), step = k < span ? k : span * 2 - k;
    this.noise(t, 0.03 * vary(0.3), 0.07 * vary(0.3), 1300 + Math.random() * 1200, 'bandpass', this.touch);
    this.noise(t + 0.02 + Math.random() * 0.02, 0.02, 0.04 * vary(0.4), 900 + Math.random() * 900, 'bandpass', this.touch);
    this.mallet(pool[Math.min(pool.length - 1, step + Math.floor(Math.random() * 2))], t, 0.055, 0.16, 0.3);
  }

  /** An upgrade, or Double Points: a chord climbing on the sixteenths into the keys. */
  levelUp(): void {
    const at = this.onGrid(this.now, 0.1);
    this.spread(at, 4, 62, 79).forEach((m, i) => this.mallet(m, at + (i * this.eighth) / 2, 0.085, 0.55, 0.45));
    this.bloom(this.spread(at, 4, 50, 71), at + this.eighth * 1.5, 0.11, 1.8);
    this.chime(at + this.eighth * 2.5, 0.03);
  }

  /**
   * The last letter of a speedrun. The song stops where it is and the orchestra takes over on its next eighth: E flat,
   * F, and home. The effects play the same chords, so it is a win with the music turned down too.
   */
  finale(): void {
    if (!this.ctx || !this.musicOn) return this.levelUp();
    this.line = [];
    this.heat = 0;
    this.mallet(79, this.now, 0.1, 0.5, 0.45); // G belongs to the chord before and the one after
    const at = Math.max(this.nextNote, this.now), e = Math.min(this.eighth, 0.225);
    const home = at + e * 6, hold = 10 * EIGHTH, back = home + hold, bus = this.stage;
    this.miracle = { at, e, until: back };
    this.band.gain.setTargetAtTime(0, Math.max(0, at - 0.02), 0.03);
    // The keys come back alone, so a little closer than usual until the others join them.
    this.band.gain.setTargetAtTime(2, Math.max(0, back - 0.06), 0.01);
    this.band.gain.setTargetAtTime(1, Math.max(0, back + BAR * EIGHTH - 0.6), 0.15);
    const long = { bus, release: 1.2, section: true, sing: true };
    MIRACLE.forEach((c, i) => {
      const t = at + i * e * 3, last = i === 2, dur = last ? hold - 0.4 : e * 3;
      this.timpani(c.bass, t, 0.24, bus);
      this.fm(midi(c.bass), t, dur * (last ? 0.7 : 0.95), { ratio: 1, index: 1.6, gain: 0.15, bus, hold: true });
      this.blow(c.v, t, dur, 0.03, { ...long, attack: 0.05, bright: 2000, rest: 1300, release: last ? 5 : 0.25 }); // home fades under the keys
      this.horns(c.v.slice(0, 2), t, dur * 0.95, 0.03, bus, 0.05);
      // The horn call: three rising notes a chord, and at home a fourth that stays.
      c.call.forEach((n, k) => this.horns([n], t + k * e, e * 0.92, 0.075, bus, 0.03));
      this.blow([c.top], t, last ? e * 3 : dur, 0.03, { ...long, attack: 0.04, bright: 2600, rest: 1800, release: 0.3 });
      c.call.forEach((n, k) => this.mallet(n + 12 > TOP ? n : n + 12, t + k * e, 0.05, 0.6, 0.35));
    });
    // A roll under the second chord, up to the arrival.
    for (let k = 0; k < 6; k++) this.timpani(38, at + e * 3 + (k * e) / 2, 0.04 + k * 0.022, bus);
    this.noise(home, 1.8, 0.03, 3500, 'highpass', this.stage);
    this.horns([74], home + e * 3, hold - e * 3 - 0.9, 0.085, bus, 0.04);
    this.blow([79], home + e * 3, hold - e * 3 - 0.7, 0.032, { ...long, attack: 0.12, bright: 2600, rest: 1700 });
    this.timpani(43, home + e * 3, 0.16, bus);
    // Bells, settling.
    [83, 79, 74, 71, 74, 67].forEach((n, k) => this.mallet(n, home + e * (4 + k * 1.5), 0.05 - k * 0.005, 0.9, 0.3));
    // The story is told: the song begins again, with the keys alone.
    this.step = 0;
    this.nextNote = back;
    this.push = this.tale = this.pushTo = 0;
    this.eighth = EIGHTH;
    for (const echo of this.echoes) echo.delayTime.setTargetAtTime(EIGHTH * 1.5, Math.max(0, home), 1);
  }

  // ---------- Music & ambience ----------

  /** Where play is pushing the song, 0 to 1 (see "Drive"). It glides there. */
  drive(to: number, racing = false): void {
    this.pushTo = to;
    this.racing = racing;
    this.pushTime = FOLLOW;
  }

  /** The round is over, or a new one begins: the song eases back to how it was written. */
  settle(): void {
    this.setIntensity(0);
    this.pushTo = 0;
    this.pushTime = SETTLE;
  }

  /** Moves the drive, and everything that follows it smoothly, on by one step of the song at time t. */
  private glide(t: number): void {
    const was = this.push;
    const k = 1 - Math.exp(-this.eighth / this.pushTime);
    this.push += (this.pushTo - this.push) * k;
    this.tale += ((this.racing ? this.pushTo : 0) - this.tale) * k;
    if (Math.abs(this.pushTo - this.push) < 0.002) this.push = this.pushTo;
    if (!this.steady) this.eighth = EIGHTH / (1 + DRIVE_TEMPO * this.push);
    if (this.push === was) return;
    const at = Math.max(0, t);
    // Slowly: a delay line that changes length bends the pitch of what is in it.
    for (const echo of this.echoes) echo.delayTime.setTargetAtTime(this.eighth * 1.5, at, 4);
  }

  setIntensity(i: number): void {
    this.intensity = i;
    if (this.bed && this.ctx) this.bed.gain.gain.setTargetAtTime(0.035 + i * 0.025, this.nowParam, 0.5);
  }

  /**
   * Start the song, from its introduction. Recordings pass `leadIn`: the song is then placed so that its first full section
   * arrives that many seconds from now, at the end of the introduction's drum roll.
   */
  startMusic(leadIn?: number): void {
    if (!this.ctx || this.musicOn) return;
    this.musicOn = true;
    this.quiet = false;
    this.step = 0;
    this.nextNote = leadIn === undefined ? this.now + 0.1 : this.now + leadIn - INTRO_BARS * BAR * EIGHTH;
    const gate = this.musicGate.gain;
    gate.cancelScheduledValues(this.nowParam);
    gate.setTargetAtTime(1, this.nowParam, 0.01);
  }

  stopMusic(): void {
    if (!this.ctx || !this.musicOn) return;
    this.musicOn = false;
    this.musicGate.gain.cancelScheduledValues(this.nowParam);
    this.musicGate.gain.setTargetAtTime(0, this.nowParam, 0.3);
  }

  startAmbient(): void {
    if (!this.ctx || this.ambientOn) return;
    this.ambientOn = true;
    this.nextBubble = this.now;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 280;
    const g = this.ctx.createGain();
    g.gain.value = 0.0001;
    g.gain.setTargetAtTime(0.035 + this.intensity * 0.025, this.nowParam, 0.6);
    src.connect(f).connect(g).connect(this.ambBus);
    src.start(this.nowParam);
    this.bed = { src, gain: g };
  }

  stopAmbient(): void {
    this.ambientOn = false;
    if (this.bed && this.ctx) {
      const { src, gain } = this.bed;
      gain.gain.setTargetAtTime(0.0001, this.nowParam, 0.2);
      src.stop(this.nowParam + 1);
      release(src, gain);
      this.bed = null;
    }
  }

  private schedule(until?: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const live = until === undefined;
    const horizon = until ?? ctx.currentTime + 0.12;

    if (this.ambientOn) {
      while (this.nextBubble < horizon) {
        const f0 = 160 + Math.random() * 380;
        const d = 0.04 + Math.random() * 0.05;
        this.tone(f0, this.nextBubble, d, { type: 'sine', gain: 0.05 + Math.random() * 0.05, slide: f0 * (1.6 + Math.random()), bus: this.ambBus, filter: 1400 });
        const rate = [2.2, 5, 9][this.intensity] ?? 2.2;
        this.nextBubble += (-Math.log(1 - Math.random()) / rate);
      }
    }

    if (!this.musicOn) return;
    const quiet = live && (this.held || document.hidden);
    if (quiet !== this.quiet) {
      this.quiet = quiet;
      const gate = this.musicGate.gain;
      gate.cancelScheduledValues(ctx.currentTime);
      gate.setTargetAtTime(quiet ? 0 : 1, ctx.currentTime, quiet ? 0.06 : 0.2);
    }
    if (quiet) return;
    // After a hold, or a stall of the page, carry on from now rather than playing the missed notes in a burst.
    if (live && this.nextNote < ctx.currentTime - 0.2) this.nextNote = ctx.currentTime + 0.08;
    while (this.nextNote < horizon) {
      this.glide(this.nextNote);
      this.playStep(this.step, this.nextNote);
      this.nextNote += this.eighth;
      this.step++;
    }
  }

  /** Everything the song plays on one eighth note. */
  private playStep(step: number, t: number): void {
    if (t < -6) return; // offline, long before the clip: nothing here can still be sounding
    const e = this.eighth;
    const pos = step % BAR;
    const barNo = Math.floor(step / BAR);
    const { kind, bar, chords, figure, last } = formAt(barNo);
    let ci = 0;
    while (ci + 1 < chords.length && chords[ci + 1].at <= pos) ci++;
    const chord = chords[ci];
    const chordEnd = ci + 1 < chords.length ? chords[ci + 1].at : BAR;
    // How far in the boil's and the rolling boil's parts are: switched by the soup's heat, or faded in by the drive.
    const push = this.push;
    const boil = this.intensity >= 1 ? 1 : ease(push, 0.02, 0.3), roll = this.intensity >= 2 ? 1 : ease(push, 0.2, 0.45);
    const heat = roll + boil;
    /** How far into a speedrun's story this is. */
    const tale = this.tale, chase = ease(tale, 0.3, 0.6);
    /** The climb: the bass stays on the dominant and won't come home until the finale. */
    const low = tale > 0.8 ? 38 : chord.bass;
    const accent = ACCENT.includes(pos);
    const calm = kind === 'break' && push < 0.2;
    // The introduction builds one part per bar: the keys alone, then the bass, then the drums and the pad.
    const entered = kind === 'intro' ? bar : 9;

    // Pad: the atmosphere. The whole chord, dark and slow, kept well under where a voice sits.
    if (entered >= 2 && pos === chord.at) {
      const open = (calm || kind === 'hits' ? 920 : 720) + heat * 60;
      this.swell(chord.v.map(midi), t, (chordEnd - chord.at) * e - 0.05, {
        gain: calm ? 0.027 : kind === 'hits' ? 0.024 : 0.02, attack: 0.5, release: 0.6,
        cutoff: [open * 0.8, open * 1.15], detune: 7, bus: this.lush,
      });
    }

    // Keys: one note of the chord per eighth in the section's shape, or the whole chord on the accents.
    if (kind === 'hits') {
      if (accent) for (const n of chord.v) this.key(n, t, e * 2.2, KEYS_GAIN * 0.5);
    } else if (calm) {
      // The breakdown: only the figure's accents are left, quietly.
      if (accent) this.key(chord.v[figure[pos]], t, e * 4, KEYS_GAIN * 0.7);
    } else {
      const soft = kind === 'arp' ? 0.75 : 1;
      this.key(chord.v[figure[pos]], t, e * 3, (accent ? KEYS_GAIN : KEYS_GAIN * 0.65) * soft);
      // As the soup heats up, the rest of the chord lands under the figure's accents.
      if (boil && accent) {
        for (const n of chord.v.slice(0, 3)) this.key(n, t, e * 1.6, KEYS_GAIN * (0.32 * boil + 0.13 * roll));
      }
    }

    // Bass: an FM bass that follows the keys' accents, with more notes between them as the soup heats up.
    if (entered >= 1) {
      const bass = (note: number, eighths: number, gain: number) => gain > 0.004 &&
        this.fm(midi(note), t, e * eighths - 0.03, { ratio: 1, index: 2.6, gain, bus: this.rhythm, hold: true });
      const fifth = low + (low === chord.bass ? chord.fifth : 7);
      if (calm && !this.intensity) {
        if (pos === chord.at) bass(low, chordEnd - chord.at, 0.12);
      } else {
        if (pos === 0 || pos === 8) bass(low, 2.7, 0.16);
        if (pos === 3) bass(low + 12, 0.9, 0.11);
        if (pos === 5) bass(low, 0.9, 0.13);
        if (pos === 6) bass(fifth, 1.7, 0.13);
        if (pos === 11) bass(fifth, 0.9, 0.13);
        if (pos === 12) bass(low + 12, 1.7, 0.12);
        if (pos === 4 || pos === 10) bass(low, 0.8, 0.11 * boil);
        if (pos === 2 || pos === 7) bass(low + 12, 0.7, 0.1 * roll);
        // Running: the gaps that are left fill up, until it is straight eighths.
        if (pos === 1 || pos === 9 || pos === 13) bass(low, 0.8, 0.1 * chase);
      }
    }

    // Arpeggios: a thin, muted pulse running through the chord in sixteenths. It has a section of its own (two
    // bars' shapes taking turns), and at a rolling boil it chatters quietly under everything else.
    if (kind === 'arp') {
      const spread = [...chord.v, ...chord.v.map((n) => n + 12)].sort((a, b) => a - b); // G3 to B5 at most, filtered dark
      for (const half of [0, 1]) {
        const q = pos * 2 + half;
        if (ARP_RHYTHM[bar % 2][q] !== 'x') continue;
        this.tone(midi(spread[ARP_RUNS[bar % 2][q]]), t + (half * e) / 2, 0.24, {
          wave: this.pulse12, gain: half ? 0.04 : 0.052, bus: this.melodic, filter: 1300, drift: true,
        });
      }
    } else if (roll > 0.02 && tale < 0.4 && entered >= 2) {
      for (const half of [0, 1]) {
        const q = pos * 2 + half;
        // The violins take this over in a speedrun.
        this.tone(midi(chord.v[[0, 2, 1, 3][q % 4]]), t + (half * e) / 2, 0.16, { wave: this.pulse12, gain: 0.0005 + 0.0165 * roll * (1 - ease(tale, 0.1, 0.4)), bus: this.melodic, filter: 1000, drift: true });
      }
    }

    // The orchestra (see "Drive").
    if (tale > 0.02 && entered >= 2) {
      const human = () => t + Math.random() * 0.008;
      // The quartet: the cello's root and the inner voices, on the beat, then on every eighth.
      const chops = pos % 2 ? 0.7 * chase : ease(tale, 0.02, 0.2);
      this.chop([low + 12, ...chord.v.slice(0, 3)], human(), e * 0.55, CHOP_GAIN * chops * (accent ? 1 : 0.72));
      // The violins, running in sixteenths over the top of the chord.
      const run = ease(tale, 0.45, 0.75);
      for (const half of run ? [0, 1] : []) this.chop([chord.v[[3, 2, 3, 1][(pos * 2 + half) % 4]] + 12], t + (half * e) / 2, e * 0.32, RUN_GAIN * run * (half ? 0.7 : 1));
      if (pos === 0 || pos === 8) {
        const dur = (pos ? BAR - 8 : 8) * e;
        this.blow([chord.v[pos ? 2 : 1]], human(), dur * 0.95, CELLO_GAIN * ease(tale, 0.12, 0.4), { bus: this.quartet, attack: 0.16, release: 0.3, bright: 1200, rest: 1000, sustain: 1, sing: true });
        // The horns reach for the chord note nearest a line that climbs with the story, from A3 up to B4.
        const reach = 57 + 14 * ease(tale, 0.55, 1);
        const n = [...chord.v, ...chord.v.map((m) => m + 12)].reduce((a, b) => (Math.abs(b - reach) < Math.abs(a - reach) ? b : a));
        this.horns([n], human(), dur * 0.92, HORN_GAIN * ease(tale, 0.55, 0.85), this.quartet, 0.12);
      }
      const drum = ease(tale, 0.35, 0.7), heart = ease(tale, 0.75, 1);
      if (pos === 0 || pos === 8 || pos === 13) this.timpani(38, t, TIMPANI_GAIN * drum * (pos === 13 ? 0.55 : 1), this.rhythm);
      else if (pos % 2 === 0) this.timpani(38, t, TIMPANI_GAIN * 0.45 * heart, this.rhythm);
    }

    // ----- Drums -----
    if (entered < 1) return;
    const drums = this.rhythm;
    if (entered >= 2) {
      const kick = (g: number) => this.tone(125, t, 0.21, { type: 'sine', gain: g, slide: 45, bus: drums });
      const snare = (g: number) => {
        this.noise(t, 0.14, 0.085 * g, 1300, 'bandpass', drums);
        this.tone(196, t, 0.09, { type: 'triangle', gain: 0.055 * g, slide: 147, bus: drums });
      };
      const sparse = calm && !this.intensity;

      // The arrival: a crash on the first beat after a section's closing roll.
      if (pos === 0 && barNo > 0 && formAt(barNo - 1).last) this.noise(t, 0.9, 0.028, 5000, 'highpass', drums);

      // Kick on one, and pushing the keys' accents; backbeat on beats two, four and six.
      if (sparse) {
        if (pos === 0 || pos === 8) kick(0.24);
        if (pos === 2 || pos === 6 || pos === 10) this.noise(t, 0.05, 0.035, 1500, 'bandpass', drums);
      } else {
        if (pos === 0 || pos === 8) kick(0.3);
        if (pos === 3 || pos === 11) kick(0.21);
        if (boil && (pos === 5 || (pos === 7 && bar % 2 === 1))) kick(0.19 * boil);
        if (pos === 2 || pos === 6 || pos === 10) snare(1);
        if (roll && pos === 9) snare(0.32 * roll);
        if (chase && (pos === 4 || pos === 12)) kick(0.2 * chase);
      }
      // Hats: every eighth, louder off the beat; sixteenths once it boils, and an open one in the middle of the bar.
      this.noise(t, 0.035, pos % 2 ? 0.027 : 0.015, 5000, 'highpass', drums);
      if (boil) this.noise(t + e / 2, 0.022, 0.015 * boil, 5000, 'highpass', drums);
      if (roll && pos === 7) this.noise(t, 0.16, 0.018 * roll, 5000, 'highpass', drums);
      // The breakdown's last bar builds through the whole bar.
      if (calm && last && (pos === 0 || pos === 2 || pos === 4 || pos === 6 || pos === 7)) snare(0.3 + pos * 0.06);
    }

    // The seventh beat: toms climb into the next bar. A few notes most bars, a long roll every fourth bar, and at
    // the end of a section a longer one under a riser. (In the introduction, the first climb brings the drums in.)
    const build = calm && last;
    const climbFrom = last ? 16 : barNo % 4 === 3 ? 18 : barNo % 4 === 1 ? 24 : 25; // the sixteenth the climb starts on
    const hits = BAR * 2 - climbFrom;
    if (last && pos === (build ? 0 : 6)) this.riser(t, (BAR - pos) * e, build ? 0.05 : 0.04);
    for (const half of [0, 1]) {
      const k = pos * 2 + half - climbFrom;
      if (k < 0) continue;
      const at = t + (half * e) / 2;
      const rise = (k + 1) / hits;
      const note = CLIMB[hits > 4 ? Math.max(0, k + CLIMB.length - hits) : k + 6 - hits];
      this.tone(midi(note) * 1.5, at, 0.17, { type: 'sine', gain: 0.17 * (0.35 + 0.65 * Math.pow(rise, 1.5)), slide: midi(note), bus: drums });
      if (hits > 4) this.noise(at, 0.05, 0.06 * rise, 1400, 'bandpass', drums);
    }
  }
}

/**
 * Disconnect a voice once its source has stopped. Finished voices otherwise stay wired into the mix and keep
 * being processed: harmless for a few notes, but a whole round's worth made offline rendering take ~20 s.
 * A function in the chain is called instead (to undo a connection into a parameter).
 */
function release(src: AudioScheduledSourceNode, ...chain: (AudioNode | (() => void))[]): void {
  src.onended = () => {
    src.disconnect();
    for (const n of chain) {
      if (typeof n === 'function') n();
      else n.disconnect();
    }
  };
}

export const audio = new ChipAudio();

/** The sound for each gameplay event. Shared by the game screen and Soup Studio recordings. `left`: letters in the bowl, in a speedrun only. */
export function soundForEvent(a: ChipAudio, e: SessionEvent, left?: number): void {
  switch (e.type) {
    case 'select':
      a.select(e.index);
      break;
    case 'deselect':
      a.deselect();
      break;
    case 'word':
      if (left === 0) break; // the finale answers the last one
      // A new heat brings its own answer, so the word keeps to its first note.
      a.word(e.found.word.length, a.combo(e.comboLevel));
      if (e.score.goldLetters || e.found.tier >= 2) a.rare();
      a.drive(left === undefined ? streakDrive(e.comboLevel, e.found.t) : runDrive(left), left !== undefined);
      break;
    case 'double':
      a.levelUp();
      break;
    case 'combo-expired':
      a.cool();
      if (left === undefined) a.drive(0);
      break;
    case 'reject':
      if (e.comboLost) a.cool();
      if (e.comboLost && left === undefined) a.drive(0);
      if (e.reason === 'short') a.short();
      else a.reject();
      break;
    case 'phase':
      a.phase(e.index);
      a.setIntensity(e.index);
      break;
    case 'end':
      // An emptied speedrun bowl is a win, not time running out.
      if (left === 0) a.finale();
      else a.timeUp();
      // The song carries on into the results, back at its simmering arrangement.
      a.settle();
      break;
  }
}
