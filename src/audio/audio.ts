import type { SessionEvent } from '../game/session';
import { getSettings, subscribeSettings } from '../store/settings';

// Original chiptune audio, synthesised live with Web Audio: no sample files.
// Three buses (music, effects, ambient) with independent volume controls.
// The same synth can also render into an OfflineAudioContext at explicit
// timestamps, which is how Soup Studio puts the real game audio in recordings.

const midi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31, 33, 36];

type Wave = OscillatorType;

export interface AudioMix {
  music: number; // 0..1, same scale as the player settings
  sfx: number;
  ambient: number;
}

export class ChipAudio {
  private ctx: BaseAudioContext | null = null;
  /** Offline rendering: overrides the context clock (seconds; may be negative = before the window). */
  private clock: number | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private sfxBus!: GainNode;
  private ambBus!: GainNode;
  private noiseBuf!: AudioBuffer;
  private musicOn = false;
  private ambientOn = false;
  private intensity = 0; // 0 simmer, 1 boil, 2 rolling boil
  private nextNote = 0;
  private step = 0;
  private nextBubble = 0;
  private bed: { src: AudioBufferSourceNode; gain: GainNode } | null = null;

  /** Must be called from a user gesture (browser autoplay rules). */
  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.init(new Ctx());
      this.applyVolumes();
      subscribeSettings(() => this.applyVolumes());
      window.setInterval(() => this.schedule(), 25);
    }
    const live = this.ctx as AudioContext;
    if (live.state === 'suspended') void live.resume();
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
  }

  /** A synth bound to an offline context with a fixed mix. Drive it with at() and advanceTo(). */
  static offline(ctx: OfflineAudioContext, mix: AudioMix): ChipAudio {
    const a = new ChipAudio();
    a.init(ctx);
    a.master.gain.value = 1;
    a.musicBus.gain.value = mix.music * 0.55;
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

  private tone(freq: number, t0: number, dur: number, opts: { type?: Wave; gain?: number; slide?: number; bus?: GainNode; filter?: number } = {}): void {
    const ctx = this.ctx;
    if (!ctx || t0 < 0) return; // t0 < 0 only offline: before the rendered window
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = opts.type ?? 'square';
    osc.frequency.setValueAtTime(freq, t0);
    if (opts.slide) osc.frequency.exponentialRampToValueAtTime(opts.slide, t0 + dur);
    const peak = opts.gain ?? 0.08;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.006);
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
    release(osc, node, g);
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

  // ---------- Effects ----------

  select(index: number): void {
    const t = this.now;
    this.tone(midi(72 + PENTA[Math.min(index, PENTA.length - 1)]), t, 0.07, { gain: 0.06 });
  }

  deselect(): void {
    const t = this.now;
    this.tone(midi(67), t, 0.07, { gain: 0.05, slide: midi(60) });
  }

  word(length: number): void {
    const t = this.now;
    const n = Math.min(Math.max(length, 3), 9);
    for (let i = 0; i < n; i++) {
      const last = i === n - 1;
      this.tone(midi(72 + PENTA[i + 1]), t + i * 0.045, last ? 0.22 : 0.08, { gain: 0.07 });
      if (last) this.tone(midi(60 + PENTA[i + 1]), t + i * 0.045, 0.26, { type: 'triangle', gain: 0.12 });
    }
  }

  reject(): void {
    const t = this.now;
    this.tone(midi(55), t, 0.11, { gain: 0.06 });
    this.tone(midi(50), t + 0.1, 0.2, { gain: 0.06, slide: midi(43) });
  }

  short(): void {
    this.tone(midi(57), this.now, 0.08, { gain: 0.04, type: 'triangle' });
  }

  combo(level: number): void {
    const t = this.now + 0.18;
    const runs: Record<number, number[]> = { 2: [76, 79, 84], 3: [77, 81, 84, 89], 4: [79, 83, 86, 91], 5: [84, 88, 91, 96, 100] };
    (runs[Math.min(level, 5)] ?? []).forEach((m, i) => this.tone(midi(m), t + i * 0.06, 0.1, { gain: 0.05, type: 'square' }));
  }

  rare(): void {
    const t = this.now + 0.12;
    [96, 93, 91, 88, 96].forEach((m, i) => this.tone(midi(m), t + i * 0.05, 0.12, { type: 'triangle', gain: 0.1 }));
  }

  golden(): void {
    const t = this.now + 0.1;
    const run = [79, 84, 88, 91, 96];
    run.forEach((m, i) => {
      this.tone(midi(m), t + i * 0.09, 0.14, { gain: 0.07 });
      this.tone(midi(m - 12), t + i * 0.09, 0.14, { type: 'triangle', gain: 0.1 });
    });
    const c = t + run.length * 0.09;
    for (const m of [88, 91, 96]) this.tone(midi(m), c, 0.7, { gain: 0.045 });
    this.tone(midi(60), c, 0.8, { type: 'triangle', gain: 0.14 });
    [100, 103, 108, 103, 108].forEach((m, i) => this.tone(midi(m), c + 0.3 + i * 0.06, 0.1, { type: 'triangle', gain: 0.06 }));
  }

  phase(index: number): void {
    const t = this.now;
    for (let i = 0; i < (index + 1) * 2; i++) this.tone(midi(i % 2 ? 81 : 76), t + i * 0.09, 0.08, { gain: 0.045 });
  }

  countdown(go: boolean): void {
    this.tone(midi(go ? 84 : 72), this.now, go ? 0.3 : 0.1, { gain: 0.06 });
  }

  timeUp(): void {
    const t = this.now;
    [84, 79, 76, 72, 67].forEach((m, i) => this.tone(midi(m), t + i * 0.08, 0.12, { gain: 0.06 }));
    this.tone(midi(48), t + 0.4, 0.5, { type: 'triangle', gain: 0.14 });
  }

  tick(): void {
    this.tone(1600, this.now, 0.025, { gain: 0.025 });
  }

  reveal(): void {
    const t = this.now;
    this.tone(200, t, 0.5, { gain: 0.04, slide: 1200 });
    for (const m of [72, 76, 79, 84]) this.tone(midi(m), t + 0.5, 0.6, { gain: 0.04 });
    this.tone(midi(48), t + 0.5, 0.7, { type: 'triangle', gain: 0.14 });
  }

  click(): void {
    this.tone(midi(84), this.now, 0.04, { gain: 0.035 });
  }

  // ---------- Music & ambience ----------

  setIntensity(i: number): void {
    this.intensity = i;
    if (this.bed && this.ctx) this.bed.gain.gain.setTargetAtTime(0.035 + i * 0.025, this.nowParam, 0.5);
  }

  startMusic(): void {
    if (!this.ctx || this.musicOn) return;
    this.musicOn = true;
    this.step = 0;
    this.nextNote = this.now + 0.1;
  }

  stopMusic(): void {
    this.musicOn = false;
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

    if (this.musicOn) {
      // A minor, 4 bars: Am | F | Dm | E. Eighth notes.
      const chords = [[57, 60, 64], [53, 57, 60], [50, 53, 57], [52, 56, 59]];
      const bpm = [88, 96, 108][this.intensity] ?? 88;
      const eighth = 30 / bpm;
      while (this.nextNote < horizon) {
        const t = this.nextNote;
        const bar = Math.floor(this.step / 8) % 4;
        const pos = this.step % 8;
        const chord = chords[bar];
        if (pos === 0 || pos === 4 || (this.intensity >= 1 && pos % 2 === 0)) {
          this.tone(midi(chord[0] - 12), t, eighth * 1.8, { type: 'triangle', gain: 0.16, bus: this.musicBus });
        }
        const arp = [0, 1, 2, 1, 0, 1, 2, 1][pos];
        if (this.intensity >= 1 || pos % 2 === 0) {
          this.tone(midi(chord[arp] + 12), t, eighth * 0.9, { type: 'square', gain: 0.03, bus: this.musicBus, filter: 1800 });
        }
        if (this.intensity >= 1 && pos % 2 === 1) this.noise(t, 0.03, 0.05, 7000, 'highpass', this.musicBus);
        if (this.intensity >= 2) this.noise(t + eighth / 2, 0.02, 0.03, 8000, 'highpass', this.musicBus);
        this.nextNote += eighth;
        this.step++;
      }
    }
  }
}

/**
 * Disconnect a voice once its source has stopped. Finished voices otherwise stay wired into the mix and keep
 * being processed: harmless for a few notes, but a whole round's worth made offline rendering take ~20 s.
 */
function release(src: AudioScheduledSourceNode, ...chain: AudioNode[]): void {
  src.onended = () => {
    src.disconnect();
    for (const n of chain) n.disconnect();
  };
}

export const audio = new ChipAudio();

/** The sound for each gameplay event. Shared by the game screen and Soup Studio recordings. */
export function soundForEvent(a: ChipAudio, e: SessionEvent): void {
  switch (e.type) {
    case 'select':
      a.select(e.index);
      break;
    case 'deselect':
      a.deselect();
      break;
    case 'word':
      a.word(e.found.word.length);
      if (e.found.golden) a.golden();
      else if (e.found.tier >= 2) a.rare();
      if (e.comboUp) a.combo(e.comboLevel);
      break;
    case 'reject':
      if (e.reason === 'short') a.short();
      else a.reject();
      break;
    case 'phase':
      a.phase(e.index);
      a.setIntensity(e.index);
      break;
    case 'end':
      a.timeUp();
      a.stopMusic();
      break;
  }
}
