import { useEffect, useState } from 'react';
import { PERSONALITIES, SKILLS, type Personality } from '../bot/profile';
import type { Farm, FarmSnapshot } from '../farm';
import { webCodecsAvailable } from '../record/encoder';
import { bitrateFor, setStudio, useStudio } from '../settings';
import { Section, Segmented, Select, Slider, Toggle, NumberField } from './controls';
import { Stage } from './Studio';

const fmtDur = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export function FarmPanel({ farm, snap, canvas }: { farm: Farm; snap: FarmSnapshot; canvas: HTMLCanvasElement }) {
  const s = useStudio();
  const running = snap.status === 'running' || snap.status === 'paused' || snap.status === 'stopping';
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  const lock = running;
  const pers = PERSONALITIES.find((p) => p.id === s.personality);

  return (
    <>
      <div className="studio-col studio-col-main">
        <Stage canvas={canvas}>
          {!running && snap.rendered === 0 && (
            <div className="studio-stage-note">
              <p>The recording frame appears here: the real game at {s.resolution === '1440p' ? '2560×1440' : '1920×1080'}, 16:9.</p>
              <p>Studio controls are drawn outside this frame and never appear in footage.</p>
            </div>
          )}
        </Stage>
        <div className="studio-progress" aria-label="Current recording progress">
          <b style={{ width: `${Math.round(snap.progress * 100)}%` }} />
        </div>
        <div className="panel studio-stats">
          <Stat k="Status" v={snap.status.toUpperCase()} />
          <Stat k="Rounds played" v={snap.rounds} />
          <Stat k="Skipped (low quality)" v={snap.skipped} />
          <Stat k="Videos saved" v={snap.saved} />
          <Stat k="Failures" v={snap.failures} bad={snap.failures > 0} />
          <Stat k="Running for" v={snap.startedAt && running ? fmtDur(Date.now() - snap.startedAt) : '—'} />
          <Stat k="Best round quality" v={snap.bestQuality || '—'} />
          <Stat k="Gallery size" v={`${snap.storageMB} MB`} />
          {snap.last && (
            <div className="studio-last">
              <div className="label">Last round</div>
              <p>
                {snap.last.personality} · {snap.last.score.toLocaleString()} pts · {snap.last.words} words · quality <b>{snap.last.quality}</b>
              </p>
              <p className="studio-dim">{snap.last.best}</p>
            </div>
          )}
        </div>
        <div className="panel studio-log" aria-label="Farm log">
          {snap.log.length ? snap.log.map((l, i) => <div key={i}>{l}</div>) : <div className="studio-dim">Nothing yet.</div>}
        </div>
      </div>

      <div className="studio-col studio-col-side panel">
        <div className="studio-actions">
          {!running ? (
            <>
              <button className="btn btn-primary" onClick={() => farm.start(canvas)}>
                {s.continuous ? 'Start farming' : 'Record one keeper'}
              </button>
            </>
          ) : (
            <>
              {snap.status === 'paused' ? (
                <button className="btn btn-primary" onClick={() => farm.resume()}>
                  Resume
                </button>
              ) : (
                <button className="btn" onClick={() => farm.pause()} disabled={snap.status === 'stopping'}>
                  Pause
                </button>
              )}
              <button className="btn" onClick={() => farm.stop()} disabled={snap.status === 'stopping'}>
                Stop
              </button>
            </>
          )}
        </div>
        {!webCodecsAvailable() && <p className="studio-warn">This browser has no WebCodecs: recordings fall back to real-time MediaRecorder capture (slower).</p>}

        <Section title="Bot">
          <Select<Personality | 'rotate'>
            label="Personality"
            value={s.personality}
            disabled={lock}
            options={[...PERSONALITIES.map((p) => ({ value: p.id as Personality | 'rotate', label: p.name })), { value: 'rotate', label: 'Rotate all (variety)' }]}
            onChange={(v) => setStudio({ personality: v })}
          />
          <p className="studio-dim studio-blurb">{pers?.blurb ?? 'Cycles through every personality, favouring Viral Mix.'}</p>
          <Select label="Skill" value={s.skill} disabled={lock} options={SKILLS.map((k) => ({ value: k.id, label: k.name }))} onChange={(v) => setStudio({ skill: v })} />
          <Slider label="Min highlight quality" hint="Rounds and clips below this are discarded" value={s.minQuality} min={0} max={100} step={1} disabled={lock} onChange={(v) => setStudio({ minQuality: v })} />
        </Section>

        <Section title="Recording">
          <Segmented
            label="Output"
            value={s.output}
            disabled={lock}
            options={[
              { value: 'raw', label: 'Raw desktop' },
              { value: 'highlights', label: 'Highlight clips' },
              { value: 'both', label: 'Both' },
            ]}
            onChange={(v) => setStudio({ output: v })}
          />
          <Select label="Resolution" value={s.resolution} disabled={lock} options={[{ value: '1080p', label: '1920×1080 (16:9)' }, { value: '1440p', label: '2560×1440 (16:9)' }]} onChange={(v) => setStudio({ resolution: v })} />
          <Select label="Frame rate" value={s.fps} disabled={lock} options={[{ value: 60, label: '60 fps' }, { value: 30, label: '30 fps' }]} onChange={(v) => setStudio({ fps: v })} />
          <Select
            label="Quality"
            hint={`${(bitrateFor(s) / 1e6).toFixed(1)} Mbps`}
            value={s.quality}
            disabled={lock}
            options={[{ value: 'standard', label: 'Standard' }, { value: 'high', label: 'High' }, { value: 'max', label: 'Maximum' }]}
            onChange={(v) => setStudio({ quality: v })}
          />
          <Select label="Format" value={s.container} disabled={lock} options={[{ value: 'mp4', label: 'MP4 (H.264/AAC)' }, { value: 'webm', label: 'WebM (VP9/Opus)' }]} onChange={(v) => setStudio({ container: v })} />
          <Select
            label="Speed"
            hint="Turbo renders as fast as your machine can; real time plays at normal speed so you can watch"
            value={s.pacing}
            disabled={lock}
            options={[{ value: 'turbo', label: 'Turbo' }, { value: 'realtime', label: 'Real time (watchable)' }]}
            onChange={(v) => setStudio({ pacing: v })}
          />
        </Section>

        <Section title="Continuous farming">
          <Toggle label="Keep farming" value={s.continuous} disabled={lock} onChange={(v) => setStudio({ continuous: v })} />
          <NumberField label="Session length" hint="0 = until stopped" value={s.sessionMinutes} min={0} max={1440} step={15} suffix="min" disabled={lock} onChange={(v) => setStudio({ sessionMinutes: v })} />
          <NumberField label="Storage limit" value={s.storageLimitMB} min={256} max={200000} step={256} suffix="MB" disabled={lock} onChange={(v) => setStudio({ storageLimitMB: v })} />
          <NumberField label="Max saved videos" value={s.maxClips} min={1} max={5000} step={10} disabled={lock} onChange={(v) => setStudio({ maxClips: v })} />
          <NumberField label="Clips per round" value={s.clipsPerRound} min={1} max={6} step={1} disabled={lock} onChange={(v) => setStudio({ clipsPerRound: v })} />
          <p className="studio-dim">Over the limits, the lowest-quality non-favourite videos are removed first. Favourites are never deleted.</p>
        </Section>
      </div>
    </>
  );
}

function Stat({ k, v, bad }: { k: string; v: string | number; bad?: boolean }) {
  return (
    <div className="studio-stat">
      <span className="label">{k}</span>
      <b className={bad ? 'bad' : ''}>{v}</b>
    </div>
  );
}
