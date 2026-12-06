import { useEffect, useMemo, useState } from 'react';
import { rarityName } from '../../game/engine';
import { fullCaption } from '../captions';
import { convertToMp4 } from '../gallery/convert';
import { deleteItems, getBlob, listItems, newId, onGalleryChange, saveItem, storageUsage, updateItem, type GalleryItem, type ItemKind } from '../gallery/db';
import { canPickFolder, downloadBlob, downloadItem, exportToFolder, exportZip, fileBase } from '../gallery/exporter';
import { bitrateFor, getStudio } from '../settings';
import { Segmented } from './controls';
import { TrimDialog, fmtTrim, type TrimAction, type TrimResult } from './TrimDialog';

type SortKey = 'quality' | 'rarity' | 'length' | 'score' | 'date';

export function useGallery(): GalleryItem[] {
  const [items, setItems] = useState<GalleryItem[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void listItems().then((v) => alive && setItems(v));
    load();
    const off = onGalleryChange(load);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return items;
}

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const fmtMB = (b: number) => `${(b / 1048576).toFixed(b > 100 * 1048576 ? 0 : 1)} MB`;

export function GalleryPanel({ onFacecam }: { onFacecam: (id: string) => void }) {
  const items = useGallery();
  const [kind, setKind] = useState<'all' | ItemKind>('all');
  const [favOnly, setFavOnly] = useState(false);
  const [minQ, setMinQ] = useState(0);
  const [sort, setSort] = useState<SortKey>('date');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string>('');
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [trimming, setTrimming] = useState<GalleryItem | null>(null);
  const [usage, setUsage] = useState<{ bytes: number; quota: number | null; usage: number | null }>({ bytes: 0, quota: null, usage: null });

  useEffect(() => {
    void storageUsage().then(setUsage);
  }, [items]);

  const shown = useMemo(() => {
    const key: Record<SortKey, (i: GalleryItem) => number> = {
      quality: (i) => i.quality,
      rarity: (i) => Math.max(i.moment?.tier ?? -1, i.stats.rarestTier) * 100 + (i.moment?.longestLen ?? i.stats.longest.length),
      length: (i) => Math.max(i.moment?.longestLen ?? 0, i.stats.longest.length),
      score: (i) => i.stats.score,
      date: (i) => i.createdAt,
    };
    return items
      .filter((i) => (kind === 'all' || i.kind === kind) && (!favOnly || i.favorite) && i.quality >= minQ)
      .sort((a, b) => key[sort](b) - key[sort](a) || b.createdAt - a.createdAt);
  }, [items, kind, favOnly, minQ, sort]);

  const chosen = shown.filter((i) => selected.has(i.id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const run = async (label: string, fn: (progress: (p: number) => void) => Promise<void>) => {
    setBusy(label);
    try {
      await fn((p) => setBusy(`${label} ${Math.round(p * 100)}%`));
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') setBusy(`Failed: ${(e as Error).message}`);
      else setBusy('');
      return;
    }
    setBusy('');
  };

  return (
    <div className="studio-gallery">
      <div className="panel studio-toolbar">
        <Segmented
          label="Type"
          value={kind}
          options={[
            { value: 'all', label: 'All' },
            { value: 'raw', label: 'Full rounds' },
            { value: 'clip', label: 'Clips' },
            { value: 'vertical', label: 'Vertical' },
            { value: 'facecam', label: 'Facecam' },
          ]}
          onChange={setKind}
        />
        <label className="studio-inline">
          Sort
          <select className="studio-select" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort by">
            <option value="date">Newest</option>
            <option value="quality">Highlight quality</option>
            <option value="rarity">Rarity</option>
            <option value="length">Word length</option>
            <option value="score">Score</option>
          </select>
        </label>
        <label className="studio-inline">
          Min quality
          <input type="range" min={0} max={100} step={5} value={minQ} onChange={(e) => setMinQ(Number(e.target.value))} aria-label="Minimum quality" />
          <b className="studio-val">{minQ}</b>
        </label>
        <button className="btn toggle" aria-pressed={favOnly} onClick={() => setFavOnly(!favOnly)}>
          ★ Favourites
        </button>
        <span className="studio-dim">
          {shown.length} of {items.length} · {fmtMB(usage.bytes)}
          {usage.quota ? ` · browser quota ${fmtMB(usage.quota)}` : ''}
        </span>
      </div>

      <div className="panel studio-toolbar">
        <button className="btn" onClick={() => setSelected(chosen.length === shown.length && shown.length ? new Set() : new Set(shown.map((i) => i.id)))}>
          {chosen.length === shown.length && shown.length ? 'Select none' : 'Select all'}
        </button>
        <span className="studio-dim">{chosen.length} selected</span>
        {canPickFolder() && (
          <button className="btn" disabled={!chosen.length || !!busy} onClick={() => void run('Exporting', async (p) => void (await exportToFolder(chosen, p)))}>
            Export to folder
          </button>
        )}
        <button className="btn" disabled={!chosen.length || !!busy} onClick={() => void run('Zipping', (p) => exportZip(chosen, p))}>
          Download ZIP
        </button>
        {!confirmBulk ? (
          <button className="btn" disabled={!chosen.length} onClick={() => setConfirmBulk(true)}>
            Delete selected
          </button>
        ) : (
          <>
            <button
              className="btn studio-danger"
              onClick={() => {
                void deleteItems(chosen.map((i) => i.id));
                setSelected(new Set());
                setConfirmBulk(false);
              }}
            >
              Delete {chosen.length}?
            </button>
            <button className="btn" onClick={() => setConfirmBulk(false)}>
              Keep
            </button>
          </>
        )}
        {busy && <span className="studio-busy">{busy}</span>}
      </div>

      {!shown.length ? (
        <div className="panel studio-empty">{items.length ? 'Nothing matches these filters.' : 'No videos yet. Start farming on the Farm tab.'}</div>
      ) : (
        <div className="studio-grid">
          {shown.map((i) => (
            <Card
              key={i.id} item={i} selected={selected.has(i.id)} onSelect={() => toggle(i.id)} onTrim={() => setTrimming(i)}
              onFacecam={() => onFacecam(i.kind === 'facecam' && i.parentId ? i.parentId : i.id)}
            />
          ))}
        </div>
      )}
      {trimming && <TrimDialog item={trimming} actions={trimActions(trimming)} onClose={() => setTrimming(null)} />}
    </div>
  );
}

function trimActions(item: GalleryItem): TrimAction[] {
  const span = (r: TrimResult) => `${fmtTrim(r.start)}–${fmtTrim(r.end)}`;
  const length = (r: TrimResult) => `${(r.end - r.start).toFixed(1)} s`;
  return [
    { label: `Download trimmed ${item.ext.toUpperCase()}`, run: async (r) => {
      downloadBlob(r.blob, `${fileBase(item)}-trim-${r.start.toFixed(1)}s-${r.end.toFixed(1)}s.${item.ext}`);
      return `Downloaded ${span(r)} (${length(r)}).`;
    } },
    { label: 'Save to gallery', run: async (r) => {
      await saveItem({
        ...item, id: newId(), kind: item.kind === 'raw' ? 'clip' : item.kind, createdAt: Date.now(), favorite: false,
        title: `${item.title} · trimmed ${span(r)}`, duration: r.end - r.start, size: r.blob.size, mime: r.blob.type, thumb: r.thumb,
      }, r.blob);
      return `Saved to the gallery: ${span(r)} (${length(r)}).`;
    } },
  ];
}

function Card({ item, selected, onSelect, onTrim, onFacecam }: {
  item: GalleryItem; selected: boolean; onSelect: () => void; onTrim: () => void; onFacecam: () => void;
}) {
  const [thumb, setThumb] = useState<string | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const [cap, setCap] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    const u = URL.createObjectURL(item.thumb);
    setThumb(u);
    return () => URL.revokeObjectURL(u);
  }, [item.thumb]);
  useEffect(() => () => {
    if (video) URL.revokeObjectURL(video);
  }, [video]);

  const play = async () => {
    const b = await getBlob(item.id);
    if (b) setVideo(URL.createObjectURL(b));
  };
  const c = item.captions[cap % Math.max(1, item.captions.length)];
  const kindLabel = { raw: 'FULL ROUND', clip: 'CLIP', vertical: 'VERTICAL', facecam: 'FACECAM' }[item.kind];
  const s = item.stats;

  const convert = async () => {
    setNote('Converting…');
    try {
      const blob = await getBlob(item.id);
      if (!blob) throw new Error('missing data');
      const mp4 = await convertToMp4(blob, bitrateFor(getStudio()), (p) => setNote(`Converting ${Math.round(p * 100)}%`));
      await saveItem({ ...item, id: newId(), createdAt: Date.now(), mime: 'video/mp4', ext: 'mp4', size: mp4.size, codec: 'avc+aac', favorite: false, title: `${item.title} (MP4)` }, mp4);
      setNote('Saved an MP4 copy');
    } catch (e) {
      setNote(`Conversion failed: ${(e as Error).message}`);
    }
  };

  return (
    <article className={`panel studio-card ${selected ? 'sel' : ''}`}>
      <div className="studio-media" style={{ aspectRatio: `${item.width} / ${item.height}` }}>
        {video ? (
          <video src={video} controls autoPlay playsInline />
        ) : (
          <button className="studio-thumb" onClick={() => void play()} aria-label={`Play ${item.title}`}>
            {thumb && <img src={thumb} alt="" />}
            <span className="studio-play">▶</span>
          </button>
        )}
        <span className="studio-badge q">Q {item.quality}</span>
        <span className="studio-badge d">{fmtTime(item.duration)}</span>
      </div>
      <div className="studio-card-body">
        <div className="studio-card-head">
          <label className="studio-check">
            <input type="checkbox" checked={selected} onChange={onSelect} aria-label="Select" />
          </label>
          <span className="studio-kind">{kindLabel}</span>
          <span className="studio-dim">
            {item.width}×{item.height} · {item.fps}fps · {item.ext.toUpperCase()} · {fmtMB(item.size)}
          </span>
        </div>
        <h4 className="studio-card-title">{item.title}</h4>
        {item.kind !== 'facecam' && (
          <dl className="studio-facts">
            <div><dt>Final score</dt><dd>{s.score.toLocaleString()}</dd></div>
            <div><dt>Longest</dt><dd>{s.longest ? `${s.longest.toUpperCase()} (${s.longest.length})` : '—'}</dd></div>
            <div><dt>Rarest</dt><dd>{s.rarest ? `${s.rarest.toUpperCase()}${s.rarestTier > 0 ? ` · ${rarityName(s.rarestTier)}` : ''}` : '—'}</dd></div>
            <div><dt>Best heat</dt><dd>×{s.maxCombo.toFixed(1)}</dd></div>
          </dl>
        )}
        {c && (
          <div className="studio-caption">
            <div className="label">Suggested hook</div>
            <p className="studio-hook">“{c.hook}”</p>
            <p>{c.caption}</p>
            <div className="studio-row">
              <button className="btn studio-small" onClick={() => void navigator.clipboard.writeText(fullCaption(c)).then(() => setNote('Caption copied'))}>
                Copy caption
              </button>
              {item.captions.length > 1 && (
                <button className="btn studio-small" onClick={() => setCap(cap + 1)}>
                  Next idea ({(cap % item.captions.length) + 1}/{item.captions.length})
                </button>
              )}
            </div>
          </div>
        )}
        <div className="studio-row studio-card-actions">
          <button className="btn studio-small" aria-pressed={item.favorite} onClick={() => void updateItem(item.id, { favorite: !item.favorite })} title="Favourite (never auto-deleted)">
            {item.favorite ? '★' : '☆'}
          </button>
          <button className="btn studio-small" onClick={() => void downloadItem(item).catch((e) => setNote(e.message))}>
            Download
          </button>
          <button className="btn studio-small" onClick={onTrim} title="Cut out just the part you want">
            Trim…
          </button>
          {(item.kind === 'raw' || item.kind === 'clip' || item.kind === 'facecam') && (
            <button className="btn studio-small" onClick={onFacecam}>
              Facecam…
            </button>
          )}
          {item.ext === 'webm' && item.kind !== 'facecam' && (
            <button className="btn studio-small" onClick={() => void convert()}>
              To MP4
            </button>
          )}
          {!confirm ? (
            <button className="btn studio-small" onClick={() => setConfirm(true)}>
              Delete
            </button>
          ) : (
            <>
              <button className="btn studio-small studio-danger" onClick={() => void deleteItems([item.id])}>
                Sure?
              </button>
              <button className="btn studio-small" onClick={() => setConfirm(false)}>
                No
              </button>
            </>
          )}
        </div>
        {note && <p className="studio-dim">{note}</p>}
      </div>
    </article>
  );
}
