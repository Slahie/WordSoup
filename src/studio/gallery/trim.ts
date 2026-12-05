import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, Quality, WebMOutputFormat } from 'mediabunny';
import type { GalleryItem } from './db';

// Cuts a section out of a gallery video. The section is re-encoded so it starts and ends on exactly the frames
// chosen (copying would snap the start back to the previous key frame), in the same format as the original.

/** Shortest section that can be exported, seconds. */
export const MIN_TRIM = 0.5;

/** Bitrate for the re-encode: the original's average, so the cut looks the same as the source. */
export function trimBitrate(item: Pick<GalleryItem, 'size' | 'duration'>): number {
  const avg = item.duration > 0 ? (item.size * 8) / item.duration : 12_000_000;
  return Math.round(Math.min(60_000_000, Math.max(4_000_000, avg * 1.1)));
}

export async function trimVideo(
  blob: Blob, ext: string, start: number, end: number, bitrate: number, onProgress: (p: number) => void, signal: AbortSignal,
): Promise<Blob> {
  if (!(end - start >= MIN_TRIM)) throw new Error('Choose at least half a second');
  const mp4 = ext !== 'webm';
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const output = new Output({
    format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  try {
    const conv = await Conversion.init({
      input,
      output,
      trim: { start, end },
      video: { codec: mp4 ? 'avc' : 'vp9', quality: new Quality({ bitrate }), forceTranscode: true },
      audio: { codec: mp4 ? 'aac' : 'opus', quality: new Quality({ bitrate: 192_000 }), forceTranscode: true },
    });
    if (!conv.isValid) throw new Error(`This browser cannot encode ${mp4 ? 'MP4 (H.264/AAC)' : 'WebM (VP9/Opus)'}`);
    conv.onProgress = (p) => onProgress(p);
    const abort = () => void conv.cancel();
    signal.addEventListener('abort', abort, { once: true });
    try {
      await conv.execute();
    } finally {
      signal.removeEventListener('abort', abort);
    }
    if (signal.aborted) throw new DOMException('Trim cancelled', 'AbortError');
    const buf = output.target.buffer;
    if (!buf) throw new Error('The trim produced no data');
    return new Blob([buf], { type: mp4 ? 'video/mp4' : 'video/webm' });
  } finally {
    input.dispose();
  }
}

/** A JPEG of the video's current frame, for the trimmed copy's gallery thumbnail. */
export function frameThumb(video: HTMLVideoElement, w = 480): Promise<Blob | null> {
  if (!video.videoWidth) return Promise.resolve(null);
  const h = Math.round((w * video.videoHeight) / video.videoWidth);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(video, 0, 0, w, h);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/jpeg', 0.82));
}
