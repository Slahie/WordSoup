import { useEffect, useMemo, useState } from 'react';
import { getBlob } from '../gallery/db';
import { unlockMonitor } from '../record/monitor';
import { KIND_INFO, SHORT_KINDS, kindLabel } from '../shorts/kinds';
import type { SessionRunner, SessionSnapshot } from '../shorts/runner';
import { GRACE_MINUTES, SLOT_TIMES, dayKey, nextSlot, slotLabel, slotStatus, type SlotStatus } from '../shorts/schedule';
import {
  canPickFolder, deleteSessions, downloadDay, downloadSession, downloadSessionVideo, listSessions, onSessionsChange, postCaption, saveToFolder,
  swapEdit, trimSession, trimSource, untrimSession, updateSession, type SessionItem,
} from '../shorts/store';
import { Stage } from './Studio';
import { TrimDialog, fmtTrim, type TrimResult } from './TrimDialog';

// Recording sessions: one button records a session now; auto-record runs the five daily sessions on schedule.
// Each session is one short vertical video of one of the types you pick, kept here by day in numbered, dated folders
// with a title you can shuffle until you download it.

function useSessions(): SessionItem[] {
  const [items, setItems] = useState<SessionItem[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void listSessions().then((v) => alive && setItems(v));
    load();
    const off = onSessionsChange(load);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return items;
}

const fmtIn = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
};
const timeOf = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayTitle = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
};
const STATUS_TEXT: Record<SlotStatus, string> = {
  upcoming: 'Upcoming', due: 'Starting…', running: 'Recording', done: 'Done', failed: 'Failed', missed: 'Missed',
};

export function SessionsPanel({ runner, snap }: { runner: SessionRunner; snap: SessionSnapshot }) {
  const items = useSessions();
  const [, tick] = useState(0);
  const [busy, setBusy] = useState('');
  const [trimming, setTrimming] = useState<SessionItem | null>(null);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 20_000);
    return () => clearInterval(id);
  }, []);
  const now = Date.now();
  const today = dayKey(new Date(now));
  const sched = snap.schedule;
  const running = snap.status === 'running';
  const next = nextSlot(sched, now);
  const byDay = useMemo(() => {
    const m = new Map<string, SessionItem[]>();
    for (const i of items) m.set(i.day, [...(m.get(i.day) ?? []), i]);
    for (const list of m.values()) list.sort((a, b) => b.number - a.number);
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [items]);
  const sessionFor = (id?: string) => (id ? items.find((i) => i.id === id) : undefined);

  const run = async (label: string, fn: (p: (k: number) => void) => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn((k) => setBusy(`${label} ${Math.round(k * 100)}%`));
      setBusy('');
    } catch (e) {
      setBusy((e as DOMException).name === 'AbortError' ? '' : `Failed: ${(e as Error).message}`);
    }
  };

  const saveTrim = async (id: string, r: TrimResult, download: boolean) => {
    const saved = await trimSession(id, r);
    if (download) await downloadSessionVideo(saved);
    return `Saved${download ? ' and downloaded' : ''}: ${fmtTrim(r.start)}–${fmtTrim(r.end)} (${(r.end - r.start).toFixed(1)} s).`;
  };

  return (
    <>
      {trimming && (
        <TrimDialog
          item={trimSource(trimming)} selection={trimming.trim} onClose={() => setTrimming(null)}
          actions={[
            { label: 'Save and download', run: (r) => saveTrim(trimming.id, r, true) },
            { label: 'Save', run: (r) => saveTrim(trimming.id, r, false) },
          ]}
        />
      )}
      <div className="studio-col studio-sess-stagecol">
        <Stage canvas={runner.canvas} vertical>
          {!running && !snap.lastId && (
            <div className="studio-stage-note">
              <p>Each recording session plays one bowl and makes one short vertical video for TikTok, Reels, Shorts and Facebook.</p>
            </div>
          )}
          {running && snap.current && (
            <div className="studio-onair rec">
              <i />
              SESSION {snap.current.number} · RECORDING
            </div>
          )}
        </Stage>
        <div className="studio-progress" aria-label="Recording progress">
          <b style={{ width: `${Math.round(snap.progress * 100)}%` }} />
        </div>
        <p className="studio-sess-phase" aria-live="polite">
          {running && snap.current ? `${kindLabel(snap.current.kind)}${snap.current.long ? ' (long)' : ''} · ${snap.phase}` : snap.phase}
        </p>
        <div className="panel studio-log" aria-label="Session log">
          {snap.log.length ? snap.log.map((l, i) => <div key={i}>{l}</div>) : <div className="studio-dim">Nothing yet.</div>}
        </div>
      </div>

      <div className="studio-col studio-col-main studio-sess-main">
        <div className="panel studio-sess-control">
          <div className="studio-modes" role="group" aria-label="Video types to make">
            {SHORT_KINDS.map((k) => {
              const on = sched.kinds.includes(k);
              return (
                <button key={k} className="btn studio-mode" aria-pressed={on} disabled={on && sched.kinds.length === 1} title={KIND_INFO[k].blurb} onClick={() => runner.toggleKind(k)}>
                  {KIND_INFO[k].name}
                </button>
              );
            })}
          </div>
          <p className="studio-dim studio-sess-note">
            {sched.kinds.length === 1 ? 'Every session makes this type.' : 'Each session makes one of the types you picked, shuffled.'} About 1 in 3 is a longer cut (around 30–60 s).
          </p>
          <div className="studio-actions">
            {!running ? (
              <button
                className="btn btn-primary"
                onClick={() => {
                  unlockMonitor();
                  void runner.record(null);
                }}
              >
                Record a session now
              </button>
            ) : (
              <button className="btn" onClick={() => runner.stop()}>
                Stop session
              </button>
            )}
            <button className="btn toggle" aria-pressed={sched.auto} onClick={() => runner.setAuto(!sched.auto)} title="Record the five daily sessions automatically">
              Auto-record: {sched.auto ? 'ON' : 'OFF'}
            </button>
          </div>
          <p className="studio-dim studio-sess-note">
            {sched.auto
              ? next
                ? `Next session ${next.day === today ? 'today' : 'tomorrow'} at ${slotLabel(next.slot)} (in ${fmtIn(next.at - now)}).`
                : 'All of today’s sessions are finished.'
              : 'Auto-record is off: sessions only run when you press the button.'}{' '}
            Sessions run while this Studio tab stays open and the computer is awake; a session up to {GRACE_MINUTES} minutes late still starts.
          </p>
          <ol className="studio-slots" aria-label="Today's schedule">
            {SLOT_TIMES.map((slot) => {
              const st = running && snap.current?.slot === slot ? 'running' : slotStatus(sched, today, slot, now);
              const rec = sched.slots[today]?.[slot];
              const item = sessionFor(rec?.sessionId);
              return (
                <li key={slot} className={`studio-slot ${st}`}>
                  <b>{slotLabel(slot)}</b>
                  <span className="studio-slot-state">{st === 'due' && !sched.auto ? 'Due (auto-record off)' : STATUS_TEXT[st]}</span>
                  <span className="studio-slot-what">{item ? `#${item.number} · ${KIND_INFO[item.kind].name}` : st === 'running' && snap.current ? KIND_INFO[snap.current.kind].name : '?'}</span>
                  {st === 'failed' && (
                    <button className="btn studio-small" disabled={running} onClick={() => void runner.record(null)} title="Record a session now instead">
                      Record now
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </div>

        {busy && <p className="studio-busy">{busy}</p>}
        {!byDay.length ? (
          <div className="panel studio-empty">No sessions yet. Press “Record a session now”, or turn on auto-record.</div>
        ) : (
          byDay.map(([day, list]) => (
            <section key={day} className="studio-sess-day" aria-label={dayTitle(day)}>
              <header className="panel studio-toolbar">
                <h3 className="studio-sess-dayname">{dayTitle(day)}</h3>
                <span className="studio-dim">
                  {day} · {list.length} session{list.length === 1 ? '' : 's'}
                </span>
                <button className="btn studio-small" disabled={!!busy} onClick={() => void run('Zipping', (p) => downloadDay(day, list, p))} title={`One folder named ${day}, with a numbered folder per session`}>
                  Download day (ZIP)
                </button>
                {canPickFolder() && (
                  <button className="btn studio-small" disabled={!!busy} onClick={() => void run('Saving', (p) => saveToFolder(list, p))} title="Write the day's folders into a folder on this computer">
                    Save day to folder…
                  </button>
                )}
              </header>
              <div className="studio-sess-grid">
                {list.map((i) => (
                  <SessionCard key={i.id} item={i} runner={runner} fresh={i.id === snap.lastId} busy={running} onTrim={() => setTrimming(i)} />
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </>
  );
}

function SessionCard({ item, runner, fresh, busy, onTrim }: { item: SessionItem; runner: SessionRunner; fresh: boolean; busy: boolean; onTrim: () => void }) {
  const [thumb, setThumb] = useState<string | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    const u = URL.createObjectURL(item.thumb);
    setThumb(u);
    return () => URL.revokeObjectURL(u);
  }, [item.thumb]);
  useEffect(() => () => {
    if (video) URL.revokeObjectURL(video);
  }, [video]);

  // A new edit or trim (or going back) replaces what the player was showing.
  useEffect(() => setVideo(null), [item.trim?.start, item.trim?.end, item.edit?.seed]);

  const play = async () => {
    const b = await getBlob(item.id);
    if (b) setVideo(URL.createObjectURL(b));
  };
  const act = (label: string, fn: () => Promise<void>) => () => {
    setNote(label);
    fn().then(() => setNote(''), (e: Error) => setNote(`Failed: ${e.message}`));
  };
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => setNote(`${what} copied`), () => setNote('Copy failed'));

  return (
    <article className={`panel studio-sess-card${fresh ? ' fresh' : ''}`}>
      <div className="studio-sess-media">
        {video ? (
          <video src={video} controls autoPlay playsInline loop={item.kind === 'speedrun' || item.kind === 'clear'} />
        ) : (
          <button className="studio-thumb" onClick={() => void play()} aria-label={`Play session ${item.number}`}>
            {thumb && <img src={thumb} alt="" />}
            <span className="studio-play">▶</span>
          </button>
        )}
        <span className="studio-badge d">{item.duration.toFixed(1)}s</span>
      </div>
      <div className="studio-card-body">
        <div className="studio-card-head">
          <span className="studio-sess-num">#{item.number}</span>
          <span className="studio-kind">{kindLabel(item.kind).toUpperCase()}{item.long ? ' · LONG' : ''}</span>
          <span className="studio-dim">
            {item.day} · {timeOf(item.startedAt)}
            {item.slot ? ' · scheduled' : ''}
            {item.trim ? ' · trimmed' : ''}
            {item.downloaded ? ' · downloaded' : ''}
          </span>
        </div>
        <div className="studio-sess-title">
          <span className="label">Title</span>
          <p>{item.title}</p>
          <div className="studio-row">
            <button className="btn studio-small" onClick={() => void updateSession(item.id, { title: runner.shuffleTitle(item.kind, item.title) })} title="Pick another title for this video type">
              Shuffle title
            </button>
            <button className="btn studio-small" onClick={() => copy(item.title, 'Title')}>
              Copy title
            </button>
            <button className="btn studio-small" onClick={() => copy(postCaption(item), 'Caption')} title="The title with the automated-gameplay note and hashtags">
              Copy caption
            </button>
          </div>
        </div>
        <p className="studio-dim studio-sess-summary">{item.summary}</p>
        <div className="studio-row studio-card-actions">
          <button className="btn studio-small btn-primary" onClick={act('Zipping…', () => downloadSession(item))} title="A ZIP of this session's dated, numbered folder: the video and title.txt">
            Download folder
          </button>
          <button className="btn studio-small" onClick={act('Downloading…', () => downloadSessionVideo(item))}>
            Video only
          </button>
          {item.kind !== 'run' && <button className="btn studio-small" disabled={busy} onClick={() => void runner.redo(item)} title="Cut the same round a different way. This version is kept, so you can go back.">
            Redo edits
          </button>}
          {item.last && (
            <button className="btn studio-small" disabled={busy} onClick={act('Switching…', () => swapEdit(item.id))} title="Switch to the version from before Redo edits. Press again to switch back.">
              Last edit
            </button>
          )}
          <button className="btn studio-small" disabled={busy} onClick={() => { setVideo(null); onTrim(); }} title="Keep just the part you want. Downloads then use the trimmed video.">
            Trim
          </button>
          {item.trim && (
            <button className="btn studio-small" onClick={act('Restoring…', () => untrimSession(item.id))} title="Undo the trim">
              Use full video
            </button>
          )}
          {!confirm ? (
            <button className="btn studio-small" onClick={() => setConfirm(true)}>
              Delete
            </button>
          ) : (
            <>
              <button className="btn studio-small studio-danger" onClick={() => void deleteSessions([item.id])}>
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
