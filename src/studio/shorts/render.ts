import type { Dictionary } from '../../game/dictionary';
import { makeCanvas } from '../../render/palette';
import { Compositor, thumbnail } from '../render/compositor';
import { measureGameLayout, type GameLayout } from '../render/layout';
import { SAMPLE_RATE, normalize, renderAudio } from '../record/audioRender';
import { VideoWriter, choosePlan } from '../record/encoder';
import { breathe, throwIfAborted, type RenderControl, type RenderResult, type RenderSettings } from '../record/render';
import { DT, FPS, READY_FRAMES, Replay, roundStarts, type RoundRecord } from '../sim';
import { Director } from './director';
import { outFrame, type EditedCut } from './edit';
import { fitSegments, type Segment, type ShortCut } from './plan';

// Renders a session video: the cut's segments of a simulated round, in the vertical frame, with the director's
// edit on top. Jump cuts step the game through the frames in between (so the soup, effects and HUD carry on
// exactly), and only frames inside a segment are encoded. A looping video blends its first moments over its last,
// in picture and sound, and starts just after them, so the end runs straight back into the start.

const WARMUP = 4 * FPS; // effects settle before the first frame drawn
const SAMPLES_PER_FRAME = SAMPLE_RATE / FPS;
/** Fade at each jump cut, so the sound effects never click. */
const CUT_FADE = Math.round(0.004 * SAMPLE_RATE);

export async function renderShort(dict: Dictionary, rec: RoundRecord, cut: EditedCut, set: RenderSettings, ctl: RenderControl = {}): Promise<RenderResult> {
  const L = await measureGameLayout(set.dpr, 'vertical', cut.kind === 'run');
  const width = Math.round(L.view.w * set.dpr), height = Math.round(L.view.h * set.dpr);
  const plan = await choosePlan(width, height, set.fps, set.bitrate, set.container);
  if (!plan) throw new Error('Recording sessions need WebCodecs video encoding (current Chrome or Edge)');
  const step = Math.round(FPS / plan.fps);
  const segs = fitSegments(cut.segments, step, rec.totalFrames);
  const frames: number[] = [];
  for (const s of segs) for (let f = s.startF; f < s.endF; f += step) frames.push(f);
  const loop = cut.loopSeconds > 0 ? Math.round(cut.loopSeconds * plan.fps) : 0;
  const count = frames.length - loop;
  if (count < 3 * loop || count < plan.fps) throw new Error('The cut is too short to record');
  const audio = await buildAudio(rec, cut, segs, set.mix, loop * step);
  throwIfAborted(ctl.signal);

  const out = ctl.canvas ?? makeCanvas(width, height);
  if (out.width !== width) out.width = width;
  if (out.height !== height) out.height = height;
  const g = out.getContext('2d', { alpha: false })!;
  const dir = new Director(cut, L, rec);
  const main = new Playback(L, dict, rec);
  // A second copy of the round, a few seconds behind, supplies the start of the video for the loop blend.
  const head = loop ? new Playback(L, dict, rec) : null;
  const headOut = head ? makeCanvas(width, height) : null;
  const hg = headOut?.getContext('2d', { alpha: false }) ?? null;
  const writer = new VideoWriter(out, plan, { title: 'Word Soup gameplay', comment: 'Automated gameplay recorded with Soup Studio (bot play, not a ranked result).' });
  let lastYield = performance.now();
  const pause = async () => {
    throwIfAborted(ctl.signal);
    await ctl.gate?.();
    await breathe();
    lastYield = performance.now();
  };
  let thumb: Blob | null = null;
  try {
    await writer.start(audio);
    for (let j = 0; j < count; j++) {
      const f = frames[loop + j];
      const comp = await main.at(f, pause);
      comp.draw(dir.options(f));
      dir.render(g, comp, f);
      const into = j - (count - loop);
      if (head && hg && headOut && into >= 0) {
        const hf = frames[into];
        const hc = await head.at(hf, pause);
        hc.draw(dir.options(hf));
        dir.render(hg, hc, hf);
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = (into + 1) / (loop + 1);
        g.drawImage(headOut, 0, 0);
        g.globalAlpha = 1;
      }
      await writer.addFrame(j / plan.fps);
      if (!thumb && f >= cut.thumbF) thumb = await thumbnail(out);
      ctl.onProgress?.((j + 1) / count);
      if (performance.now() - lastYield > 14) await pause();
    }
    main.verify();
    const blob = await writer.finish();
    return {
      blob, mime: plan.mime, ext: plan.ext, width, height, fps: plan.fps, duration: count / plan.fps, thumb: thumb ?? (await thumbnail(out)),
      codec: `${plan.video}+${plan.audio}`, method: 'webcodecs',
    };
  } catch (e) {
    await writer.cancel().catch(() => {});
    throw e;
  } finally {
    main.dispose();
    head?.dispose();
  }
}

/** Plays a record's rounds (nearly always just one) for drawing, forwards only. */
class Playback {
  private i = 0;
  private comp: Compositor;
  private readonly rounds: RoundRecord[];
  private readonly starts: number[];

  constructor(private L: GameLayout, private dict: Dictionary, rec: RoundRecord) {
    this.rounds = rec.rounds ?? [rec];
    this.starts = roundStarts(rec);
    this.comp = new Compositor(L, new Replay(dict, this.rounds[0]), dict);
  }

  /** The compositor, stepped to source frame f. */
  async at(f: number, pause: () => Promise<void>): Promise<Compositor> {
    let i = this.i;
    while (i + 1 < this.starts.length && f >= this.starts[i + 1]) i++;
    if (i !== this.i) {
      this.verify();
      this.comp.dispose();
      this.i = i;
      this.comp = new Compositor(this.L, new Replay(this.dict, this.rounds[i]), this.dict);
    }
    await advance(this.comp, f - this.starts[i], pause);
    return this.comp;
  }

  /** Throws unless the round played just as it was simulated. */
  verify(): void {
    if (!this.comp.replay.verifyThrough(this.comp.frame)) throw new Error('Replay diverged from the simulated round');
  }

  dispose(): void {
    this.comp.dispose();
  }
}

/** Steps a compositor's replay up to source frame `target` (cheaply until the warm-up before it). */
async function advance(comp: Compositor, target: number, pause: () => Promise<void>): Promise<void> {
  const r = comp.replay;
  while (r.frame < target) {
    const f = r.frame + 1;
    if (f < target - WARMUP) {
      r.step();
      if (f === READY_FRAMES) comp.hud.start(f * DT);
      comp.hud.tick(r.session, f * DT);
      if (f % 600 === 0) await pause();
      continue;
    }
    comp.step();
    if (f < target && f % 30 === 0) await pause();
  }
}

/**
 * The soundtrack: each segment rendered on its own and joined (with a tiny fade at every cut). With jump cuts the
 * music is a separate continuous bed, so the tune doesn't skip at the cuts. A loop blends its start over its end.
 */
async function buildAudio(rec: RoundRecord, cut: ShortCut, segs: Segment[], mix: RenderSettings['mix'], loopFrames: number): Promise<AudioBuffer> {
  const cues = [...rec.cues, ...cut.extraCues].sort((a, b) => a.f - b.f);
  const frames = segs.reduce((s, x) => s + x.endF - x.startF, 0);
  const out = new AudioBuffer({ length: Math.round(frames * SAMPLES_PER_FRAME), numberOfChannels: 2, sampleRate: SAMPLE_RATE });
  // Every type but the full speedrun is cut to the beat.
  const steady = cut.kind !== 'run';
  const fxMix = cut.continuousMusic ? { ...mix, music: 0 } : mix;
  let at = 0;
  for (const s of segs) {
    // Under jump cuts the song plays on: the effects follow the song that is heard, not the one that was cut away.
    const heard = cut.continuousMusic ? (segs[0].startF - s.startF) / FPS + at / SAMPLE_RATE : 0;
    const part = await renderAudio(cues, s.startF, s.endF, fxMix, true, heard, steady);
    const n = Math.round((s.endF - s.startF) * SAMPLES_PER_FRAME);
    mixInto(out, part, at, n, segs.length > 1 ? CUT_FADE : 0);
    at += n;
  }
  if (cut.continuousMusic) {
    // The bed follows the play that is shown: what happened in a cut-out stretch counts at the cut.
    const shown = cues.map((c) => ({ ...c, f: c.f < segs[0].startF ? c.f : segs[0].startF + outFrame(segs, c.f) }));
    const bed = await renderAudio(shown, segs[0].startF, segs[0].startF + frames, { music: mix.music, sfx: 0, ambient: 0 }, true, 0, steady);
    mixInto(out, bed, 0, out.length, 0);
  }
  const loop = Math.round(loopFrames * SAMPLES_PER_FRAME);
  return normalize(loop ? loopAudio(out, loop) : out, !loop);
}

function mixInto(out: AudioBuffer, src: AudioBuffer, at: number, n: number, fade: number): void {
  for (let c = 0; c < out.numberOfChannels; c++) {
    const d = out.getChannelData(c), s = src.getChannelData(Math.min(c, src.numberOfChannels - 1));
    const len = Math.min(n, s.length, d.length - at);
    for (let i = 0; i < len; i++) {
      const g = fade ? Math.min(1, i / fade, (len - i) / fade) : 1;
      d[at + i] += s[i] * g;
    }
  }
}

/** Drops the first `x` samples and blends them over the last `x`, so the end flows into the new start. */
function loopAudio(buf: AudioBuffer, x: number): AudioBuffer {
  const L = buf.length, n = L - x;
  const out = new AudioBuffer({ length: n, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const a = buf.getChannelData(c), d = out.getChannelData(c);
    for (let j = 0; j < n; j++) {
      const into = j - (n - x);
      if (into < 0) d[j] = a[x + j];
      else {
        const k = (into + 1) / (x + 1);
        d[j] = a[x + j] * (1 - k) + a[into] * k;
      }
    }
  }
  return out;
}
