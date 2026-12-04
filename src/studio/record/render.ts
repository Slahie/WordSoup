import type { AudioMix } from '../../audio/audio';
import type { Dictionary } from '../../game/dictionary';
import { Compositor, thumbnail, type FrameOptions } from '../render/compositor';
import { measureGameLayout, type FrameKind } from '../render/layout';
import { FPS, Replay, type RoundRecord } from '../sim';
import { renderAudio } from './audioRender';
import { VideoWriter, choosePlan, type Container, type EncodePlan } from './encoder';
import { MonitorTrack } from './monitor';

// Renders part of a simulated round to a video file: replays the recorded
// inputs into a fresh session, composites each frame and encodes it on the
// recording clock. Frames before the clip are simulated (cheaply) so the
// clip opens on exactly the right game state. The same loop drives the live
// view: in real-time mode it plays at normal speed with sound; in turbo it runs
// as fast as it can while still letting the browser paint the preview.

export interface RenderSettings {
  /** Landscape: 1 = 1920×1080, 4/3 = 2560×1440. Vertical: 2 = 1080×1920, 8/3 = 1440×2560. */
  dpr: number;
  frame: FrameKind;
  fps: 60 | 30;
  bitrate: number;
  container: Container;
  mix: AudioMix;
}

export interface RenderControl {
  /** Canvas to render into (shown as the live preview). */
  canvas?: HTMLCanvasElement;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** Awaited between frames: resolves when not paused. */
  gate?: () => Promise<void>;
  /** Frame to grab the gallery thumbnail from. */
  thumbFrame?: number;
  /** Checked every frame: true plays at normal speed (live view), false renders as fast as possible. */
  realtime?: () => boolean;
  /** Checked every frame: true plays the soundtrack through the speakers while in real time. */
  listen?: () => boolean;
  /** True while the farm is paused (the live sound stops until it resumes). */
  paused?: () => boolean;
}

export interface RenderResult {
  blob: Blob;
  mime: string;
  ext: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  thumb: Blob;
  codec: string;
  method: 'webcodecs' | 'mediarecorder';
}

const WARMUP_FRAMES = 4 * FPS; // effects (bubbles, steam, heat glow) settle before the first frame

export async function renderClip(
  dict: Dictionary, record: RoundRecord, startF: number, endF: number, frame: FrameOptions, set: RenderSettings, ctl: RenderControl = {},
): Promise<RenderResult> {
  const L = await measureGameLayout(set.dpr, set.frame);
  const width = Math.round(L.view.w * set.dpr), height = Math.round(L.view.h * set.dpr);
  const plan = await choosePlan(width, height, set.fps, set.bitrate, set.container);
  const audio = await renderAudio(record.cues, startF, endF, set.mix);
  throwIfAborted(ctl.signal);
  if (!plan) return recordRealtime(dict, record, startF, endF, frame, set, ctl, audio);

  const replay = new Replay(dict, record);
  const comp = new Compositor(L, replay, dict, ctl.canvas);
  const writer = new VideoWriter(comp.canvas, plan, { title: 'Word Soup gameplay', comment: 'Automated gameplay recorded with Soup Studio (bot play, not a ranked result).' });
  const step = Math.round(FPS / plan.fps);
  const thumbF = Math.min(endF - 1, Math.max(startF, ctl.thumbFrame ?? Math.round((startF + endF) / 2)));
  let thumb: Blob | null = null;
  const pacer = new Pacer(ctl, ctl.listen ? new MonitorTrack(audio) : null);
  try {
    await writer.start(audio);
    while (replay.frame < endF - 1) {
      const f = replay.frame + 1;
      if (f < startF - WARMUP_FRAMES) {
        replay.step();
        comp.hud.tick(replay.session, f / FPS);
        if (f % 600 === 0) await pacer.yield();
        continue;
      }
      comp.step();
      if (f < startF && f % 30 === 0) await pacer.yield();
      if (f < startF || (f - startF) % step !== 0) continue;
      comp.draw(frame);
      await writer.addFrame((f - startF) / FPS);
      if (f >= thumbF && !thumb) thumb = await thumbnail(comp.canvas);
      ctl.onProgress?.((f - startF) / (endF - startF));
      await pacer.frame((f - startF) / FPS);
    }
    if (!replay.verifyThrough(endF - 1)) throw new Error('Replay diverged from the simulated round');
    const blob = await writer.finish();
    return {
      blob, mime: plan.mime, ext: plan.ext, width, height, fps: plan.fps, duration: (endF - startF) / FPS, thumb: thumb ?? (await thumbnail(comp.canvas)),
      codec: `${plan.video}+${plan.audio}`, method: 'webcodecs',
    };
  } catch (e) {
    await writer.cancel().catch(() => {});
    throw e;
  } finally {
    pacer.dispose();
    comp.dispose();
  }
}

/**
 * Plays a simulated round on the canvas at normal speed, with sound, without recording it (the live view
 * of rounds that aren't kept). Returns early as soon as `stopWhen()` turns true, e.g. live view switched off.
 */
export async function previewRound(
  dict: Dictionary, record: RoundRecord, frame: FrameOptions, set: { dpr: number; frame: FrameKind; mix: AudioMix }, ctl: RenderControl & { stopWhen: () => boolean },
): Promise<void> {
  if (ctl.stopWhen()) return;
  const L = await measureGameLayout(set.dpr, set.frame);
  const end = record.totalFrames;
  const track = ctl.listen ? new MonitorTrack(await renderAudio(record.cues, 0, end, set.mix)) : null;
  throwIfAborted(ctl.signal);
  const replay = new Replay(dict, record);
  const comp = new Compositor(L, replay, dict, ctl.canvas);
  const pacer = new Pacer({ ...ctl, realtime: () => true }, track);
  try {
    while (replay.frame < end - 1) {
      if (ctl.stopWhen()) return;
      comp.step();
      const f = replay.frame, t = f / FPS;
      // Falling behind (slow machine): skip drawing a frame rather than slow the game down.
      if (pacer.behind(t) < 1 / 30) comp.draw(frame);
      ctl.onProgress?.(f / end);
      await pacer.frame(t);
    }
  } finally {
    pacer.dispose();
    comp.dispose();
  }
}

/** Plays at normal speed (live view, with sound) or as fast as possible (turbo), and handles pausing. */
class Pacer {
  private base = 0; // wall-clock ms at video time 0, valid while `synced`
  private synced = false;
  private lastYield = performance.now();

  constructor(private ctl: RenderControl, private track: MonitorTrack | null) {}

  private get realtime(): boolean {
    return !!this.ctl.realtime?.() && !document.hidden;
  }

  /** Seconds behind the real-time clock (0 when not playing in real time). */
  behind(t: number): number {
    return this.realtime && this.synced ? (performance.now() - (this.base + t * 1000)) / 1000 : 0;
  }

  async frame(t: number): Promise<void> {
    const ctl = this.ctl;
    throwIfAborted(ctl.signal);
    if (ctl.gate) {
      if (ctl.paused?.()) this.track?.stop();
      const before = performance.now();
      await ctl.gate();
      this.base += performance.now() - before; // paused time doesn't count
      throwIfAborted(ctl.signal);
    }
    if (this.realtime) {
      const now = performance.now();
      // (Re)start the clock here after turbo or a hidden tab; drop the debt if the machine fell far behind.
      if (!this.synced || now - (this.base + t * 1000) > 250) {
        this.base = now - t * 1000;
        this.synced = true;
      }
      const due = this.base + t * 1000;
      if (now < due - 4) await waitUntil(due);
      this.track?.sync(t, ctl.listen?.() ?? false);
      this.lastYield = performance.now();
      return;
    }
    this.synced = false;
    this.track?.stop();
    if (performance.now() - this.lastYield > 14) await this.yield();
  }

  async yield(): Promise<void> {
    throwIfAborted(this.ctl.signal);
    await breathe();
    this.lastYield = performance.now();
  }

  dispose(): void {
    this.track?.stop();
  }
}

/** A macrotask that background tabs don't throttle (unlike setTimeout). */
const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
const waiting: (() => void)[] = [];
if (channel) channel.port1.onmessage = () => waiting.shift()?.();
export function nextTask(): Promise<void> {
  return new Promise((res) => {
    if (!channel) return setTimeout(res, 0);
    waiting.push(res);
    channel.port2.postMessage(0);
  });
}

let lastPaint = 0;
/**
 * Yields to the event loop. While the page is visible it also lets the browser paint at least every ~50 ms:
 * back-to-back message-channel tasks alone can starve rendering, which left the preview (and the whole
 * studio UI) frozen on a black frame while a turbo recording ran.
 */
export async function breathe(): Promise<void> {
  if (document.hidden || performance.now() - lastPaint < 50) return nextTask();
  await new Promise<void>((res) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        res();
      }
    };
    requestAnimationFrame(() => void nextTask().then(finish)); // resume just after the paint
    setTimeout(finish, 120); // rAF never fires if the tab is hidden meanwhile
  });
  lastPaint = performance.now();
}

/** Waits for a wall-clock time on animation frames (one paint per frame); falls back to a timer when hidden. */
function waitUntil(due: number): Promise<void> {
  return new Promise((res) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        res();
      }
    };
    const tick = () => (performance.now() >= due - 2 ? finish() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
    setTimeout(finish, Math.max(0, due - performance.now()) + 100);
  });
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Recording stopped', 'AbortError');
}

/**
 * Fallback for browsers without WebCodecs: capture the canvas and the rendered soundtrack in real time with
 * MediaRecorder. Slower (1× speed) and timing depends on the machine keeping up, but needs no special APIs.
 */
async function recordRealtime(
  dict: Dictionary, record: RoundRecord, startF: number, endF: number, frame: FrameOptions, set: RenderSettings, ctl: RenderControl, audio: AudioBuffer,
): Promise<RenderResult> {
  const L = await measureGameLayout(set.dpr, set.frame);
  const replay = new Replay(dict, record);
  const comp = new Compositor(L, replay, dict, ctl.canvas);
  const fps = set.fps;
  const types = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t));
  if (!mime) throw new Error('This browser cannot record video (no WebCodecs or MediaRecorder support)');
  while (replay.frame < startF - 1) {
    if (replay.frame + 1 >= startF - WARMUP_FRAMES) comp.step();
    else replay.step();
  }
  const stream = comp.canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  const actx = new AudioContext({ sampleRate: audio.sampleRate });
  const dest = actx.createMediaStreamDestination();
  const src = actx.createBufferSource();
  src.buffer = audio;
  src.connect(dest);
  for (const t of dest.stream.getAudioTracks()) stream.addTrack(t);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: set.bitrate, audioBitsPerSecond: 192_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise<void>((res) => (rec.onstop = () => res()));
  let thumb: Blob | null = null;
  try {
    await actx.resume();
    rec.start(1000);
    const wall0 = performance.now();
    src.start();
    const step = Math.round(FPS / fps);
    while (replay.frame < endF - 1) {
      throwIfAborted(ctl.signal);
      const f = replay.frame + 1;
      comp.step();
      if ((f - startF) % step !== 0) continue;
      comp.draw(frame);
      track.requestFrame();
      if (!thumb && f >= (ctl.thumbFrame ?? startF)) thumb = await thumbnail(comp.canvas);
      ctl.onProgress?.((f - startF) / (endF - startF));
      const due = wall0 + ((f - startF) / FPS) * 1000;
      const wait = due - performance.now();
      if (wait > 1) await new Promise((r) => setTimeout(r, wait));
    }
    rec.stop();
    await done;
  } finally {
    src.disconnect();
    void actx.close();
    comp.dispose();
    if (rec.state !== 'inactive') rec.stop();
  }
  const blob = new Blob(chunks, { type: mime.split(';')[0] });
  return {
    blob, mime: mime.split(';')[0], ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm', width: comp.width, height: comp.height, fps,
    duration: (endF - startF) / FPS, thumb: thumb ?? (await thumbnail(comp.canvas)), codec: mime, method: 'mediarecorder',
  };
}

export type { EncodePlan };
