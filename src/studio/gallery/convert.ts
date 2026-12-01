import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, Quality } from 'mediabunny';

/** Optional conversion of a WebM recording (fallback format) to MP4 (H.264/AAC) for editors that prefer it. */
export async function convertToMp4(blob: Blob, bitrate: number, onProgress: (p: number) => void): Promise<Blob> {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  try {
    const conv = await Conversion.init({
      input,
      output,
      video: { codec: 'avc', quality: new Quality({ bitrate }), forceTranscode: true },
      audio: { codec: 'aac', quality: new Quality({ bitrate: 192_000 }), forceTranscode: true },
    });
    if (!conv.isValid) throw new Error('This browser cannot encode MP4 (H.264/AAC)');
    conv.onProgress = (p) => onProgress(p);
    await conv.execute();
    const buf = output.target.buffer;
    if (!buf) throw new Error('Conversion produced no data');
    return new Blob([buf], { type: 'video/mp4' });
  } finally {
    input.dispose();
  }
}
