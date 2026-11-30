import { DISCLOSURE, fullCaption } from '../captions';
import { getBlob, type GalleryItem } from './db';
import { makeZip, type ZipEntry } from './zip';

// Downloads and bulk export. Every video goes out with a sidecar .txt holding
// its suggested hooks and captions (with the automated-gameplay disclosure),
// so captions stay separate from the footage.

export function fileBase(i: GalleryItem): string {
  const d = new Date(i.createdAt);
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  const word = (i.moment?.words[0] ?? i.stats.longest ?? '').replace(/[^a-z]/gi, '').toLowerCase();
  const kind = { raw: 'round', clip: 'clip', vertical: 'vertical', facecam: 'facecam' }[i.kind];
  return `wordsoup-bot-${kind}-${stamp}${word ? `-${word}` : ''}`;
}

export function sidecar(i: GalleryItem): string {
  const lines = [
    `Word Soup · ${i.title}`,
    `${DISCLOSURE}`,
    `Recorded ${new Date(i.createdAt).toLocaleString()} · ${i.width}×${i.height} @ ${i.fps} fps · ${i.duration.toFixed(1)} s · quality ${i.quality}`,
    `Bot: ${i.personality} / ${i.skill} · final score ${i.stats.score.toLocaleString()} · ${i.stats.words} words · longest ${i.stats.longest.toUpperCase()} · rarest ${i.stats.rarest.toUpperCase()}`,
    '',
  ];
  i.captions.forEach((c, k) => {
    lines.push(`--- Suggestion ${k + 1} ---`, `Hook: ${c.hook}`, '', fullCaption(c), '');
  });
  return lines.join('\n');
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function downloadItem(i: GalleryItem): Promise<void> {
  const blob = await getBlob(i.id);
  if (!blob) throw new Error('Video data is missing');
  downloadBlob(blob, `${fileBase(i)}.${i.ext}`);
}

export const canPickFolder = () => typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';

/** Write the videos and their caption files into a folder the user picks (Chromium browsers). */
export async function exportToFolder(items: GalleryItem[], onProgress?: (k: number) => void): Promise<number> {
  const picker = (window as unknown as { showDirectoryPicker: (o?: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  const dir = await picker({ mode: 'readwrite', id: 'wordsoup-studio' });
  let n = 0;
  for (const i of items) {
    const blob = await getBlob(i.id);
    if (!blob) continue;
    const base = fileBase(i);
    const vf = await dir.getFileHandle(`${base}.${i.ext}`, { create: true });
    const w = await vf.createWritable();
    await blob.stream().pipeTo(w);
    const tf = await dir.getFileHandle(`${base}.txt`, { create: true });
    const tw = await tf.createWritable();
    await tw.write(sidecar(i));
    await tw.close();
    n++;
    onProgress?.(n / items.length);
  }
  return n;
}

export async function exportZip(items: GalleryItem[], onProgress?: (k: number) => void): Promise<void> {
  const entries: ZipEntry[] = [];
  for (const i of items) {
    const blob = await getBlob(i.id);
    if (!blob) continue;
    const base = fileBase(i);
    entries.push({ name: `${base}.${i.ext}`, data: blob }, { name: `${base}.txt`, data: new Blob([sidecar(i)], { type: 'text/plain' }) });
  }
  const zip = await makeZip(entries, onProgress);
  const d = new Date();
  downloadBlob(zip, `wordsoup-studio-export-${d.toISOString().slice(0, 10)}.zip`);
}
