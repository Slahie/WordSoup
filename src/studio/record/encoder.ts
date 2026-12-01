import {
  AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, Quality, WebMOutputFormat, canEncodeAudio, canEncodeVideo,
} from 'mediabunny';
import { SAMPLE_RATE } from './audioRender';

// Encoding with WebCodecs (via Mediabunny's muxers). Frames carry explicit
// timestamps from the recording clock, so output is a perfectly even 60 fps
// no matter how fast or slow the machine renders, or whether the tab is in
// the background.
//
// Preference: MP4 (H.264 + AAC) for CapCut/Premiere, then WebM (VP9/VP8 +
// Opus), then 30 fps variants. When WebCodecs isn't available at all, the
// caller falls back to real-time MediaRecorder capture.

export type Container = 'mp4' | 'webm';

export interface EncodePlan {
  container: Container;
  video: 'avc' | 'vp9' | 'vp8';
  audio: 'aac' | 'opus';
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  ext: string;
  mime: string;
}

const AUDIO_BITRATE = 192_000;
const planCache = new Map<string, Promise<EncodePlan | null>>();

export function webCodecsAvailable(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined';
}

export function choosePlan(width: number, height: number, fps: number, bitrate: number, prefer: Container): Promise<EncodePlan | null> {
  const key = `${width}x${height}@${fps}:${bitrate}:${prefer}`;
  let p = planCache.get(key);
  if (!p) {
    p = findPlan(width, height, fps, bitrate, prefer);
    planCache.set(key, p);
  }
  return p;
}

async function findPlan(width: number, height: number, fps: number, bitrate: number, prefer: Container): Promise<EncodePlan | null> {
  if (!webCodecsAvailable()) return null;
  const combos: [Container, EncodePlan['video'], EncodePlan['audio']][] = [
    ['mp4', 'avc', 'aac'],
    ['webm', 'vp9', 'opus'],
    ['webm', 'vp8', 'opus'],
  ];
  if (prefer === 'webm') combos.unshift(combos.splice(1, 1)[0]);
  for (const rate of fps > 30 ? [fps, 30] : [fps]) {
    for (const [container, video, audio] of combos) {
      try {
        const okV = await canEncodeVideo(video, { width, height, bitrate: new Quality({ bitrate }), frameRate: rate });
        if (!okV) continue;
        const okA = await canEncodeAudio(audio, { numberOfChannels: 2, sampleRate: SAMPLE_RATE, bitrate: new Quality({ bitrate: AUDIO_BITRATE }) });
        if (!okA) continue;
        return {
          container, video, audio, width, height, fps: rate, bitrate,
          ext: container === 'mp4' ? 'mp4' : 'webm', mime: container === 'mp4' ? 'video/mp4' : 'video/webm',
        };
      } catch {
        /* try the next combination */
      }
    }
  }
  return null;
}

/** One output file: a canvas video track plus an AudioBuffer track. */
export class VideoWriter {
  private output: Output<Mp4OutputFormat | WebMOutputFormat, BufferTarget>;
  private video: CanvasSource;
  private audio: AudioBufferSource;
  private started = false;

  constructor(canvas: HTMLCanvasElement, readonly plan: EncodePlan, meta: { title: string; comment: string }) {
    this.output = new Output({
      format: plan.container === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
      target: new BufferTarget(),
    });
    this.video = new CanvasSource(canvas, {
      codec: plan.video,
      quality: new Quality({ bitrate: plan.bitrate, bitrateMode: 'variable' }),
      keyFrameInterval: 1, // frequent key frames: smooth scrubbing in editors
      latencyMode: 'quality',
    });
    this.audio = new AudioBufferSource({ codec: plan.audio, quality: new Quality({ bitrate: AUDIO_BITRATE }) });
    this.output.addVideoTrack(this.video, { frameRate: plan.fps });
    this.output.addAudioTrack(this.audio);
    this.output.setMetadataTags({ title: meta.title, comment: meta.comment });
  }

  async start(audio: AudioBuffer): Promise<void> {
    await this.output.start();
    this.started = true;
    await this.audio.add(audio);
  }

  addFrame(timestamp: number): Promise<void> {
    return this.video.add(timestamp, 1 / this.plan.fps);
  }

  async finish(): Promise<Blob> {
    this.video.close();
    this.audio.close();
    await this.output.finalize();
    const buf = this.output.target.buffer;
    if (!buf) throw new Error('Encoder produced no data');
    return new Blob([buf], { type: this.plan.mime });
  }

  async cancel(): Promise<void> {
    if (this.output.state === 'finalized' || this.output.state === 'canceled') return;
    if (!this.started && this.output.state === 'pending') return;
    await this.output.cancel();
  }
}
