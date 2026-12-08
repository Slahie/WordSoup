import { PAL } from '../render/palette';
import { drawSplitTimer } from './SplitTimer';

const fps = 24;
const formats = ['video/mp4;codecs=avc1.42001f', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm'];
/** Players post these videos: the site address tells viewers where to play. */
const WATERMARK = 'wordsoup.io';

export type RunVideo = Promise<File | null>;

/**
 * Record the same bowl pixels the player sees, without a soundtrack. The only thing added is the site address,
 * in small white text in the strip under the bowl's rim, and a speedrun's timer (in ms) in the bottom left corner.
 */
export function recordRun(bowl: HTMLCanvasElement, runTime?: () => number) {
  const canvas = document.createElement('canvas');
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) return;
  let stream: MediaStream | undefined;
  try {
    const mimeType = formats.find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) return;
    canvas.width = canvas.height = 384;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.font = '10px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const draw = () => {
      ctx.fillStyle = PAL.bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bowl, 4, 4, 376, 376);
      ctx.fillStyle = '#0c0a07';
      for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) ctx.fillText(WATERMARK, 192 + dx, 379 + dy);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(WATERMARK, 192, 379);
      if (runTime) drawSplitTimer(ctx, runTime(), 4, 380, 31);
    };
    draw();
    stream = canvas.captureStream(fps);
    const tracks = stream.getTracks();
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 420_000 });
    const chunks: Blob[] = [];
    let bytes = 0;
    let failed = false;
    let ended = false;
    let lastFrame = 0;
    let done!: (file: File | null) => void;
    const video: RunVideo = new Promise((resolve) => { done = resolve; });
    const finish = () => {
      if (ended) return;
      ended = true;
      tracks.forEach((track) => track.stop());
      const type = recorder.mimeType.split(';')[0] || mimeType.split(';')[0];
      done(!failed && bytes > 0 ? new File(chunks, `word-soup-run.${type === 'video/mp4' ? 'mp4' : 'webm'}`, { type }) : null);
      chunks.length = 0;
    };
    const stop = (discard = false) => {
      failed ||= discard;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        failed = true;
        finish();
      }
      return video;
    };
    recorder.ondataavailable = ({ data }) => {
      if (failed || !data.size) return;
      bytes += data.size;
      if (bytes > 16 * 1024 * 1024) {
        chunks.length = 0;
        stop(true);
      } else {
        chunks.push(data);
      }
    };
    recorder.onerror = () => {
      failed = true;
      finish();
    };
    recorder.onstop = finish;
    recorder.start(1000);
    return {
      stop,
      frame(paused: boolean) {
        if (ended || failed || recorder.state === 'inactive') return;
        try {
          if (paused) {
            if (recorder.state === 'recording') recorder.pause();
            return;
          }
          if (recorder.state === 'paused') recorder.resume();
          const now = performance.now();
          if (now - lastFrame < 1000 / fps - 1) return;
          lastFrame = now;
          draw();
        } catch {
          stop(true);
        }
      },
    };
  } catch {
    stream?.getTracks().forEach((track) => track.stop());
    return;
  }
}
