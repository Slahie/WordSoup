import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { getBlob, type GalleryItem } from '../gallery/db';
import { MIN_TRIM, frameThumb, trimBitrate, trimVideo } from '../gallery/trim';

// Trim a video to just the part you want: drag the two handles (or set them from the playhead with I and O) and
// preview the selection. The Gallery and Sessions tabs each supply what their buttons do with the cut.

export const fmtTrim = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(2).padStart(5, '0')}`;
};

type Handle = 'start' | 'end';

/** The video to trim; `id` names its data in the blobs store. */
export type TrimSource = Pick<GalleryItem, 'id' | 'title' | 'duration' | 'width' | 'height' | 'fps' | 'ext' | 'size' | 'thumb'>;
export interface TrimResult { blob: Blob; start: number; end: number; thumb: Blob }
/** A button: `run` handles the finished cut and returns the message to show. The first one is the main button. */
export interface TrimAction { label: string; run: (r: TrimResult) => Promise<string> }

export function TrimDialog({ item, selection, actions, onClose }: {
  item: TrimSource; selection?: { start: number; end: number }; actions: TrimAction[]; onClose: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [duration, setDuration] = useState(item.duration);
  const [start, setStart] = useState(selection?.start ?? 0);
  const [end, setEnd] = useState(selection?.end ?? item.duration);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [busy, setBusy] = useState<string>('');
  const [note, setNote] = useState('');
  const abort = useRef<AbortController | null>(null);
  const frame = 1 / Math.max(1, item.fps || 30);
  const range = useRef({ start, end, loop });
  range.current = { start, end, loop };

  useEffect(() => {
    let url: string | null = null;
    void getBlob(item.id).then((b) => {
      if (!b) return setNote('Video data is missing.');
      setBlob(b);
      url = URL.createObjectURL(b);
      setSrc(url);
    });
    root.current?.focus();
    return () => {
      if (url) URL.revokeObjectURL(url);
      abort.current?.abort();
    };
  }, [item.id]);

  // Follow playback; stop (or loop) at the end of the selection.
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const v = video.current;
      if (!v) return;
      const { start: s, end: e, loop: l } = range.current;
      if (v.currentTime >= e - 0.01 || v.ended) {
        if (l) v.currentTime = s;
        else {
          v.pause();
          v.currentTime = e;
        }
      }
      setNow(v.currentTime);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing]);

  const seek = (t: number) => {
    const v = video.current;
    const c = Math.max(0, Math.min(duration, t));
    if (v) v.currentTime = c;
    setNow(c);
  };
  const setHandle = (h: Handle, t: number) => {
    if (h === 'start') {
      const s = Math.max(0, Math.min(t, end - MIN_TRIM));
      setStart(s);
      seek(s);
    } else {
      const e = Math.min(duration, Math.max(t, start + MIN_TRIM));
      setEnd(e);
      seek(e);
    }
  };
  const togglePlay = () => {
    const v = video.current;
    if (!v) return;
    if (!v.paused) return v.pause();
    if (v.currentTime < start || v.currentTime >= end - 0.02) v.currentTime = start;
    void v.play();
  };

  const timeAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * duration;
  };
  const drag = (h: Handle | 'seek') => (e: ReactPointerEvent) => {
    if (busy) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    video.current?.pause();
    const apply = (x: number) => (h === 'seek' ? seek(timeAt(x)) : setHandle(h, timeAt(x)));
    apply(e.clientX);
    const move = (ev: PointerEvent) => apply(ev.clientX);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const handleKeys = (h: Handle) => (e: ReactKeyboardEvent) => {
    const cur = h === 'start' ? start : end;
    const step = e.shiftKey ? 1 : frame;
    const to = { ArrowLeft: cur - step, ArrowDown: cur - step, ArrowRight: cur + step, ArrowUp: cur + step, Home: 0, End: duration }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    setHandle(h, to);
  };

  const onKey = (e: ReactKeyboardEvent) => {
    // Keep Escape and shortcuts inside the dialog (Studio closes on Escape).
    e.stopPropagation();
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (k === 'escape') return void (!busy && onClose());
    if (busy) return;
    if (k === 'i') setHandle('start', now);
    else if (k === 'o') setHandle('end', now);
    else if (k === ' ') {
      if ((e.target as HTMLElement).tagName === 'BUTTON') return;
      togglePlay();
    } else if (k === 'arrowleft') seek(now - (e.shiftKey ? 1 : frame));
    else if (k === 'arrowright') seek(now + (e.shiftKey ? 1 : frame));
    else return;
    e.preventDefault();
  };

  const runTrim = async (action: TrimAction) => {
    if (!blob) return;
    video.current?.pause();
    const ctl = new AbortController();
    abort.current = ctl;
    setNote('');
    setBusy('Trimming 0%');
    try {
      const out = await trimVideo(blob, item.ext, start, end, trimBitrate(item), (p) => setBusy(`Trimming ${Math.round(p * 100)}%`), ctl.signal);
      seek(start);
      await new Promise((r) => setTimeout(r, 120));
      const thumb = (video.current && (await frameThumb(video.current))) || item.thumb;
      setNote(await action.run({ blob: out, start, end, thumb }));
    } catch (e) {
      setNote((e as DOMException).name === 'AbortError' ? 'Trim cancelled.' : `Trim failed: ${(e as Error).message}`);
    } finally {
      abort.current = null;
      setBusy('');
    }
  };

  const pct = (t: number) => `${(duration > 0 ? (t / duration) * 100 : 0).toFixed(3)}%`;
  const len = end - start;

  return (
    <div className="studio-trim-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="panel studio-trim" role="dialog" aria-modal="true" aria-label={`Trim ${item.title}`} tabIndex={-1} ref={root} onKeyDown={onKey}>
        <div className="studio-trim-head">
          <h3>Trim</h3>
          <span className="studio-dim">{item.title}</span>
          <button className="btn studio-small" onClick={onClose} disabled={!!busy}>
            Close
          </button>
        </div>

        <div className="studio-trim-video" style={{ aspectRatio: `${item.width} / ${item.height}` }}>
          {src && (
            <video
              ref={video}
              src={src}
              playsInline
              preload="auto"
              onClick={togglePlay}
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d) && d > 0) {
                  setDuration(d);
                  setEnd((x) => Math.min(x, d) || d);
                }
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => {
                setPlaying(false);
                setNow(video.current?.currentTime ?? 0);
              }}
              onSeeked={() => setNow(video.current?.currentTime ?? 0)}
            />
          )}
        </div>

        <div className="studio-trim-timeline">
          <div className="studio-trim-track" ref={track} onPointerDown={drag('seek')}>
            <div className="studio-trim-out" style={{ left: 0, width: pct(start) }} />
            <div className="studio-trim-sel" style={{ left: pct(start), width: pct(len) }} />
            <div className="studio-trim-out" style={{ left: pct(end), right: 0 }} />
            <div className="studio-trim-head-line" style={{ left: pct(now) }} />
            {(['start', 'end'] as const).map((h) => (
              <div
                key={h}
                className={`studio-trim-handle ${h}`}
                style={{ left: pct(h === 'start' ? start : end) }}
                role="slider"
                tabIndex={0}
                aria-label={h === 'start' ? 'Trim start' : 'Trim end'}
                aria-valuemin={0}
                aria-valuemax={Math.round(duration * 100) / 100}
                aria-valuenow={Math.round((h === 'start' ? start : end) * 100) / 100}
                aria-valuetext={fmtTrim(h === 'start' ? start : end)}
                onPointerDown={drag(h)}
                onKeyDown={handleKeys(h)}
              />
            ))}
          </div>
          <div className="studio-trim-times">
            <span>0:00.00</span>
            <span className="studio-trim-now">{fmtTrim(now)}</span>
            <span>{fmtTrim(duration)}</span>
          </div>
        </div>

        <div className="studio-row studio-trim-controls">
          <button className="btn studio-small" onClick={() => seek(now - frame)} disabled={!!busy} title="Back one frame (←)">
            ◀ Frame
          </button>
          <button className="btn studio-small" onClick={togglePlay} disabled={!!busy || !src} title="Play the selection (Space)">
            {playing ? 'Pause' : 'Play selection'}
          </button>
          <button className="btn studio-small" onClick={() => seek(now + frame)} disabled={!!busy} title="Forward one frame (→)">
            Frame ▶
          </button>
          <button className="btn studio-small toggle" aria-pressed={loop} onClick={() => setLoop(!loop)}>
            Loop: {loop ? 'ON' : 'OFF'}
          </button>
          <span className="studio-trim-gap" />
          <button className="btn studio-small" onClick={() => setHandle('start', now)} disabled={!!busy} title="Start the selection at the playhead (I)">
            Set start here (I)
          </button>
          <button className="btn studio-small" onClick={() => setHandle('end', now)} disabled={!!busy} title="End the selection at the playhead (O)">
            Set end here (O)
          </button>
        </div>

        <dl className="studio-trim-facts">
          <div><dt>Start</dt><dd>{fmtTrim(start)}</dd></div>
          <div><dt>End</dt><dd>{fmtTrim(end)}</dd></div>
          <div><dt>Length</dt><dd>{len.toFixed(2)} s</dd></div>
        </dl>

        <div className="studio-row studio-trim-actions">
          {busy ? (
            <>
              <span className="studio-busy">{busy}</span>
              <button className="btn studio-small" onClick={() => abort.current?.abort()}>
                Cancel
              </button>
            </>
          ) : (
            <>
              {actions.map((action, i) => (
                <button key={action.label} className={i ? 'btn' : 'btn btn-primary'} onClick={() => void runTrim(action)} disabled={!blob}>
                  {action.label}
                </button>
              ))}
              <button className="btn studio-small" onClick={() => { setStart(0); setEnd(duration); }}>
                Reset
              </button>
            </>
          )}
        </div>
        <p className="studio-dim" aria-live="polite">
          {note || 'Drag the handles or use I and O at the playhead. Arrow keys step one frame (Shift: one second). The cut is re-encoded so it starts and ends on exactly these frames.'}
        </p>
      </div>
    </div>
  );
}
