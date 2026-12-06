import { useEffect, useState } from 'react';
import { PERSONALITIES, SKILLS, type Personality } from '../bot/profile';
import type { Farm, FarmSnapshot } from '../farm';
import { webCodecsAvailable } from '../record/encoder';
import { unlockMonitor } from '../record/monitor';
import { bitrateFor, frameSize, setStudio, useStudio } from '../settings';
import { Section, Segmented, Select, Slider, Toggle, NumberField } from './controls';
import { Stage } from './Studio';

const fmtDur = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export function FarmPanel({ farm, snap, canvas, sessionRunning = false }: { farm: Farm; snap: FarmSnapshot; canvas: HTMLCanvasElement; sessionRunning?: boolean }) {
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
  const vertical = s.frame === 'vertical';
  const size = frameSize(s);
  const sizeFor = (resolution: '1080p' | '1440p') => {
    const z = frameSize({ frame: s.frame, resolution });
    return `${z.w}×${z.h} (${vertical ? '9:16' : '16:9'})`;
  };

  return (
    <>
      <div className="studio-col studio-col-main">
        <Stage canvas={canvas} vertical={vertical}>
          {!running && snap.rounds === 0 && snap.rendered === 0 && (
            <div className="studio-stage-note">
              {vertical ? (
                <p>Press Start to watch the bot play here, live, in a {size.w}×{size.h} vertical frame for TikTok, Reels and Shorts: the HUD on top, every word shown large, the bowl edge to edge, and the bottom kept clear for your caption.</p>
              ) : (
                <p>Press Start to watch the bot play here, live: the real game at {size.w}×{size.h}, 16:9.</p>
              )}
              <p>Recordings look like normal gameplay. Studio controls and the bot label sit on top of this frame and never appear in footage.</p>
            </div>
          )}
          {running && <OnAir snap={snap} live={s.live} />}
          {running && (
            <div className="studio-bottag" title="Live view only: recordings have no label">
              AUTOMATED GAMEPLAY
            </div>
          )}
          {running && snap.view === 'sim' && (
            <div className="studio-sim" aria-hidden="true">
              <b>{s.live ? 'NEXT BOWL…' : 'FARMING AT FULL SPEED'}</b>
              <span>{snap.viewNote}</span>
              <span className="studio-dim">
                {s.live
                  ? 'The bot plays each bowl off-screen first (about a second) to see if it is worth recording, then you watch it here.'
                  : 'Live view is off: rounds play off-screen. Kept rounds fast-forward here while they record.'}
              </span>
            </div>
          )}
        </Stage>
        <div className="studio-progress" aria-label="Progress of the round on screen">
          <b style={{ width: `${Math.round(snap.progress * 100)}%` }} />
        </div>
        <div className="studio-stagebar">
          <p aria-live="polite">{running ? stageCaption(snap, s.live) : 'Live view plays every round at normal speed with sound. Turn it off to farm at full speed.'}</p>
          <button className="btn studio-small" aria-pressed={s.live} onClick={() => setStudio({ live: !s.live })} title="Watch every round at normal speed. Off: farm at full speed (recordings are identical either way).">
            Live view: {s.live ? 'ON' : 'OFF'}
          </button>
          <button
            className="btn studio-small"
            aria-pressed={s.liveSound}
            onClick={() => {
              unlockMonitor();
              setStudio({ liveSound: !s.liveSound });
            }}
            title="Play the game's sound while you watch (recordings always include it)"
          >
            Sound: {s.liveSound ? 'ON' : 'OFF'}
          </button>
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
              <button
                className="btn btn-primary"
                disabled={sessionRunning}
                title={sessionRunning ? 'A recording session is running (Sessions tab)' : undefined}
                onClick={() => {
                  unlockMonitor();
                  farm.start(canvas);
                }}
              >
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
          <Select label="Skill" value={s.skill} disabled={lock || s.personality === 'normal'} options={SKILLS.map((k) => ({ value: k.id, label: k.name }))} onChange={(v) => setStudio({ skill: v })} />
          {s.skill === 'inhuman' && s.personality !== 'normal' && (
            <p className="studio-dim studio-blurb">Inhuman also spells sentences to the viewer, one word at a time, whenever the bowl has the letters.</p>
          )}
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
          <Segmented
            label="Frame"
            value={s.frame}
            disabled={lock}
            options={[
              { value: 'landscape', label: 'Landscape 16:9' },
              { value: 'vertical', label: 'Vertical 9:16' },
            ]}
            onChange={(v) => setStudio({ frame: v })}
          />
          {vertical && (
            <p className="studio-dim studio-blurb">For TikTok, Reels and Shorts: words appear large above the bowl, and the bottom fifth stays clear for the caption. Burned-in hook text (if on) goes in that space.</p>
          )}
          <Select label="Resolution" value={s.resolution} disabled={lock} options={[{ value: '1080p', label: sizeFor('1080p') }, { value: '1440p', label: sizeFor('1440p') }]} onChange={(v) => setStudio({ resolution: v })} />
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

/** Badge on the stage saying what you're looking at (outside the frame: never recorded). */
function OnAir({ snap, live }: { snap: FarmSnapshot; live: boolean }) {
  if (snap.status === 'paused') return <div className="studio-onair paused"><i />PAUSED</div>;
  if (snap.view === 'watch') return <div className="studio-onair live"><i />LIVE</div>;
  if (snap.view === 'round') return live && !document.hidden ? <div className="studio-onair rec"><i />LIVE · RECORDING</div> : <div className="studio-onair fast"><i />RECORDING · FAST</div>;
  if (snap.view === 'clip') return <div className="studio-onair fast"><i />SAVING CLIP · FAST</div>;
  return null;
}

function stageCaption(snap: FarmSnapshot, live: boolean): string {
  switch (snap.view) {
    case 'sim':
      return `Next bowl: ${snap.viewNote}`;
    case 'watch':
      return `Watching: ${snap.viewNote}`;
    case 'round':
      return `Recording the full round (${live ? 'live' : 'full speed'}): ${snap.viewNote}`;
    case 'clip':
      return `Saving ${snap.viewNote}`;
    default:
      return snap.phase;
  }
}

function Stat({ k, v, bad }: { k: string; v: string | number; bad?: boolean }) {
  return (
    <div className="studio-stat">
      <span className="label">{k}</span>
      <b className={bad ? 'bad' : ''}>{v}</b>
    </div>
  );
}
