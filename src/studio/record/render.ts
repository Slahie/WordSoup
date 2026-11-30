import type { AudioMix } from '../../audio/audio';
import type { Dictionary } from '../../game/dictionary';
import { Compositor, thumbnail, type FrameOptions } from '../render/compositor';
import { measureGameLayout } from '../render/layout';
import { FPS, Replay, type RoundRecord } from '../sim';
import { renderAudio } from './audioRender';
import { VideoWriter, choosePlan, type Container, type EncodePlan } from './encoder';

// Renders part of a simulated round to a video file: replays the recorded
// inputs into a fresh session, composites each frame and encodes it on the
// recording clock. Frames before the clip are simulated (cheaply) so the
// clip opens on exactly the right game state.

export interface RenderSettings {
  dpr: number; // 1 = 1920×1080, 4/3 = 2560×1440
  fps: 60 | 30;
  bitrate: number;
  container: Container;
  mix: AudioMix;
  pacing: 'turbo' | 'realtime';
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
  const L = await measureGameLayout(set.dpr);
  const width = Math.round(1920 * set.dpr), height = Math.round(1080 * set.dpr);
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
  const pacer = new Pacer(set.pacing);
  try {
    await writer.start(audio);
    while (replay.frame < endF - 1) {
      const f = replay.frame + 1;
      if (f < startF - WARMUP_FRAMES) {
        replay.step();
        comp.hud.tick(replay.session, f / FPS);
        if (f % 600 === 0) await pacer.yield(ctl);
        continue;
      }
      comp.step();
      if (f < startF || (f - startF) % step !== 0) continue;
      comp.draw(frame);
      await writer.addFrame((f - startF) / FPS);
      if (f >= thumbF && !thumb) thumb = await thumbnail(comp.canvas);
      ctl.onProgress?.((f - startF) / (endF - startF));
      await pacer.frame(ctl, (f - startF) / FPS);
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
    comp.dispose();
  }
}

/** Keeps the page responsive (turbo) or plays at normal speed (real time). */
class Pacer {
  private wall0 = performance.now();
  private lastYield = performance.now();
  constructor(private mode: 'turbo' | 'realtime') {}

  async frame(ctl: RenderControl, videoT: number): Promise<void> {
    throwIfAborted(ctl.signal);
    if (ctl.gate) {
      const before = performance.now();
      await ctl.gate();
      this.wall0 += performance.now() - before; // paused time doesn't count
    }
    if (this.mode === 'realtime' && !document.hidden) {
      const due = this.wall0 + videoT * 1000;
      if (performance.now() < due - 4) await waitUntil(due);
      this.lastYield = performance.now();
      return;
    }
    if (performance.now() - this.lastYield > 14) await this.yield(ctl);
  }

  async yield(ctl: RenderControl): Promise<void> {
    throwIfAborted(ctl.signal);
    await nextTask();
    this.lastYield = performance.now();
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

function waitUntil(due: number): Promise<void> {
  return new Promise((res) => {
    const tick = () => (performance.now() >= due - 2 ? res() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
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
  const L = await measureGameLayout(set.dpr);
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
