import { DISCLOSURE, HASHTAGS } from '../captions';
import { canPickFolder, downloadBlob } from '../gallery/exporter';
import { done, getBlob, open, request } from '../gallery/db';
import { makeZip, type ZipEntry } from '../gallery/zip';
import { KIND_INFO, kindLabel, type ShortKind } from './kinds';
import { hhmm, type SlotTime } from './schedule';

// Recording sessions: one video per session, kept in the studio's IndexedDB (metadata in 'sessions', the video in
// the shared 'blobs' store) and grouped by day. Every download is a dated, numbered folder:
//
//   2026-12-05/                                    (a whole day)
//     2026-12-05_0700_session-1_hidden-messages/
//       2026-12-05_0700_session-1_hidden-messages.mp4
//       title.txt

export interface SessionItem {
  id: string;
  /** Local day it was recorded, YYYY-MM-DD. */
  day: string;
  /** 1, 2, 3… in the order recorded that day. */
  number: number;
  startedAt: number;
  createdAt: number;
  /** The scheduled time it was recorded for, or null for "record now". */
  slot: SlotTime | null;
  kind: ShortKind;
  /** A long cut (30–60 s). */
  long?: boolean;
  title: string;
  summary: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  mime: string;
  ext: string;
  size: number;
  codec: string;
  seed: number;
  botSeed: number;
  personality: string;
  skill: string;
  score: number;
  downloaded: boolean;
  thumb: Blob;
}

const listeners = new Set<() => void>();
export function onSessionsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => fn());

export async function listSessions(): Promise<SessionItem[]> {
  const db = await open();
  const items = await request(db.transaction('sessions').objectStore('sessions').getAll() as IDBRequest<SessionItem[]>);
  return items.sort((a, b) => b.startedAt - a.startedAt);
}

/** The number for the next session recorded on `day`. */
export async function nextNumber(day: string): Promise<number> {
  const items = await listSessions();
  return items.filter((i) => i.day === day).reduce((m, i) => Math.max(m, i.number), 0) + 1;
}

export async function saveSession(item: SessionItem, blob: Blob): Promise<void> {
  const db = await open();
  const tx = db.transaction(['sessions', 'blobs'], 'readwrite');
  tx.objectStore('blobs').put({ id: item.id, blob });
  tx.objectStore('sessions').put(item);
  await done(tx);
  changed();
}

export async function updateSession(id: string, patch: Partial<SessionItem>): Promise<void> {
  const db = await open();
  const tx = db.transaction('sessions', 'readwrite');
  const store = tx.objectStore('sessions');
  const cur = await request(store.get(id) as IDBRequest<SessionItem | undefined>);
  if (cur) store.put({ ...cur, ...patch, id });
  await done(tx);
  changed();
}

export async function deleteSessions(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const db = await open();
  const tx = db.transaction(['sessions', 'blobs'], 'readwrite');
  for (const id of ids) {
    tx.objectStore('sessions').delete(id);
    tx.objectStore('blobs').delete(id);
  }
  await done(tx);
  changed();
}

// ---------- Names and files ----------

/** `2026-12-05_0700_session-1_hidden-messages`: sorts by date, then time (which is also session order). */
export function folderName(i: Pick<SessionItem, 'day' | 'number' | 'startedAt' | 'kind' | 'long'>): string {
  return `${i.day}_${hhmm(new Date(i.startedAt))}_session-${i.number}_${KIND_INFO[i.kind].slug}${i.long ? '-long' : ''}`;
}

export function videoName(i: SessionItem): string {
  return `${folderName(i)}.${i.ext}`;
}

/** Ready to paste: the title, then the automated-gameplay disclosure and tags the studio's captions always carry. */
export function postCaption(i: Pick<SessionItem, 'title'>): string {
  return `${i.title}\n\n🤖 ${DISCLOSURE}\n${HASHTAGS.join(' ')}`;
}

export function titleText(i: SessionItem): string {
  const when = new Date(i.startedAt);
  return [
    i.title,
    '',
    `Session ${i.number} · ${when.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })} · ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${i.slot ? ' (scheduled)' : ''}`,
    `${kindLabel(i.kind)}${i.long ? ' (long cut)' : ''} · ${i.duration.toFixed(1)} s · ${i.width}×${i.height} @ ${i.fps} fps`,
    `What happens: ${i.summary}`,
    `Video: ${videoName(i)}`,
    '',
    '--- Caption to paste ---',
    postCaption(i),
    '',
  ].join('\n');
}

async function entries(i: SessionItem, prefix: string): Promise<ZipEntry[]> {
  const blob = await getBlob(i.id);
  if (!blob) throw new Error(`Session ${i.number}'s video is missing`);
  const dir = `${prefix}${folderName(i)}/`;
  return [
    { name: `${dir}${videoName(i)}`, data: blob },
    { name: `${dir}title.txt`, data: new Blob([titleText(i)], { type: 'text/plain' }) },
  ];
}

/** One session as a ZIP of its folder (the video and title.txt). */
export async function downloadSession(i: SessionItem): Promise<void> {
  downloadBlob(await makeZip(await entries(i, '')), `${folderName(i)}.zip`);
  await updateSession(i.id, { downloaded: true });
}

/** Just the video file, named with its date, time, number and type. */
export async function downloadSessionVideo(i: SessionItem): Promise<void> {
  const blob = await getBlob(i.id);
  if (!blob) throw new Error('Video data is missing');
  downloadBlob(blob, videoName(i));
  await updateSession(i.id, { downloaded: true });
}

/** A whole day: one folder named for the date, holding each session's folder. */
export async function downloadDay(day: string, items: SessionItem[], onProgress?: (p: number) => void): Promise<void> {
  const list = [...items].sort((a, b) => a.number - b.number);
  const all: ZipEntry[] = [];
  for (const i of list) all.push(...(await entries(i, `${day}/`)));
  downloadBlob(await makeZip(all, onProgress), `wordsoup-sessions_${day}.zip`);
  for (const i of list) if (!i.downloaded) await updateSession(i.id, { downloaded: true });
}

export { canPickFolder };

/** Writes `<day>/<session folder>/…` into a folder you pick (Chromium browsers). */
export async function saveToFolder(items: SessionItem[], onProgress?: (p: number) => void): Promise<number> {
  const picker = (window as unknown as { showDirectoryPicker: (o?: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  const root = await picker({ mode: 'readwrite', id: 'wordsoup-sessions' });
  let n = 0;
  for (const i of items) {
    const blob = await getBlob(i.id);
    if (!blob) continue;
    const day = await root.getDirectoryHandle(i.day, { create: true });
    const dir = await day.getDirectoryHandle(folderName(i), { create: true });
    const vf = await (await dir.getFileHandle(videoName(i), { create: true })).createWritable();
    await blob.stream().pipeTo(vf);
    const tf = await (await dir.getFileHandle('title.txt', { create: true })).createWritable();
    await tf.write(titleText(i));
    await tf.close();
    await updateSession(i.id, { downloaded: true });
    n++;
    onProgress?.(n / items.length);
  }
  return n;
}

