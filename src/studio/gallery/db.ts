import type { CaptionSuggestion } from '../captions';

// The private video gallery, persisted in IndexedDB so recordings survive
// browser restarts. Metadata (with a small JPEG thumbnail) and video blobs live
// in separate stores, so listing the gallery never loads any video into memory.

export type ItemKind = 'raw' | 'clip' | 'vertical' | 'facecam';

export interface ItemStats {
  score: number;
  words: number;
  longest: string;
  rarest: string;
  rarestTier: number;
  maxCombo: number;
  goldenFound: boolean;
  golden: string;
}

export interface GalleryItem {
  id: string;
  kind: ItemKind;
  createdAt: number;
  title: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  mime: string;
  ext: string;
  size: number;
  codec: string;
  quality: number;
  favorite: boolean;
  personality: string;
  skill: string;
  seed: number;
  botSeed: number;
  stats: ItemStats;
  /** For clips: the headline moment. */
  moment?: { kind: string; title: string; words: string[]; longestLen: number; tier: number; combo: number };
  captions: CaptionSuggestion[];
  featuredWords: string[];
  parentId?: string;
  /** Seconds into the parent gameplay video where this facecam starts (facecam items). */
  offset?: number;
  thumb: Blob;
}

const DB_NAME = 'wordsoup-studio';
// 2: recording sessions (shorts/store.ts) keep their metadata in 'sessions' and their videos in 'blobs'.
const VERSION = 2;
let dbp: Promise<IDBDatabase> | null = null;

export function open(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    dbp.catch(() => (dbp = null));
  }
  return dbp;
}

export function done(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

const listeners = new Set<() => void>();
export function onGalleryChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => fn());

export function newId(): string {
  return `${Date.now().toString(36)}-${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;
}

export async function listItems(): Promise<GalleryItem[]> {
  const db = await open();
  const items = await request(db.transaction('items').objectStore('items').getAll() as IDBRequest<GalleryItem[]>);
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveItem(item: GalleryItem, blob: Blob): Promise<void> {
  const db = await open();
  const tx = db.transaction(['items', 'blobs'], 'readwrite');
  tx.objectStore('blobs').put({ id: item.id, blob });
  tx.objectStore('items').put(item);
  await done(tx);
  changed();
}

export async function getBlob(id: string): Promise<Blob | null> {
  const db = await open();
  const row = await request(db.transaction('blobs').objectStore('blobs').get(id) as IDBRequest<{ id: string; blob: Blob } | undefined>);
  return row?.blob ?? null;
}

export async function updateItem(id: string, patch: Partial<GalleryItem>): Promise<void> {
  const db = await open();
  const tx = db.transaction('items', 'readwrite');
  const store = tx.objectStore('items');
  const cur = await request(store.get(id) as IDBRequest<GalleryItem | undefined>);
  if (cur) store.put({ ...cur, ...patch, id });
  await done(tx);
  changed();
}

export async function deleteItems(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const db = await open();
  const tx = db.transaction(['items', 'blobs'], 'readwrite');
  for (const id of ids) {
    tx.objectStore('items').delete(id);
    tx.objectStore('blobs').delete(id);
  }
  await done(tx);
  changed();
}

/** Bytes used by saved videos (by our own accounting) and the browser's quota picture. */
export async function storageUsage(): Promise<{ bytes: number; count: number; quota: number | null; usage: number | null }> {
  const items = await listItems();
  const est = navigator.storage?.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  return { bytes: items.reduce((s, i) => s + i.size, 0), count: items.length, quota: est?.quota ?? null, usage: est?.usage ?? null };
}

/** Ask the browser not to evict the gallery under storage pressure. */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

/**
 * Keep the gallery within limits by deleting the lowest-quality, non-favourite gameplay videos (oldest first
 * among equals). Returns false when the limits can't be met without touching favourites or facecam footage.
 */
export async function enforceLimits(maxBytes: number, maxItems: number): Promise<{ ok: boolean; removed: number }> {
  const items = await listItems();
  let bytes = items.reduce((s, i) => s + i.size, 0);
  let count = items.filter((i) => i.kind === 'raw' || i.kind === 'clip').length;
  const victims = items
    .filter((i) => !i.favorite && (i.kind === 'raw' || i.kind === 'clip') && !items.some((c) => c.parentId === i.id))
    .sort((a, b) => a.quality - b.quality || a.createdAt - b.createdAt);
  const remove: string[] = [];
  while ((bytes > maxBytes || count > maxItems) && victims.length) {
    const v = victims.shift()!;
    remove.push(v.id);
    bytes -= v.size;
    count--;
  }
  await deleteItems(remove);
  return { ok: bytes <= maxBytes && count <= maxItems, removed: remove.length };
}
