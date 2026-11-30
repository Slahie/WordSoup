import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { audio } from '../audio/audio';
import { formatBowlNumber, formatCountdown, secondsUntilNextBowl } from '../game/daily';
import { rarityName } from '../game/engine';
import type { RunSummary } from '../game/session';
import type { DailyRecord, RecordOutcome } from '../store/progress';
import { useSettings } from '../store/settings';
import { useNow, type Viewport } from './hooks';
import type { SceneLayout } from './Kitchen';
import { PastaWord, pastaWordWidth } from './PastaWord';
import { copyText, makeShareCard, shareImage, shareText, type ShareInfo } from './share';
import { rectOf } from './TitleScreen';

interface Props {
  vp: Viewport;
  mode: 'daily' | 'practice';
  bowl: number;
  summary: RunSummary;
  outcome: RecordOutcome | null;
  official: DailyRecord | null;
  streak: number;
  best: number;
  fresh: boolean; // just played (animate the reveal)
  scale: number;
  onPractice: () => void;
  onMenu: () => void;
  onLayout: (l: SceneLayout) => void;
  toast: (msg: string) => void;
}

function Row({ k, v, gold }: { k: string; v: string; gold?: boolean }) {
  return (
    <div className="row">
      <span className="k">{k}</span>
      <span className="dots" />
      <span className={`v ${gold ? 'gold' : ''}`}>{v}</span>
    </div>
  );
}

export function ResultsScreen(p: Props) {
  const settings = useSettings();
  const s = p.summary;
  const colRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(p.fresh ? 0 : s.score);
  const [card, setCard] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useNow(1000);

  const practice = p.mode === 'practice';
  const info: ShareInfo = { bowl: p.bowl, summary: s, streak: p.streak, practice, percentile: null };

  // Score count-up with arcade ticks.
  useEffect(() => {
    if (!p.fresh) return;
    const dur = settings.reducedMotion ? 400 : 1500;
    const t0 = performance.now();
    let raf = 0, lastTick = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      setShown(Math.round(s.score * e));
      if (now - lastTick > 70 && k < 1) {
        audio.tick();
        lastTick = now;
      }
      if (k < 1) raf = requestAnimationFrame(step);
      else audio.reveal();
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [p.fresh, s.score, settings.reducedMotion]);

  useLayoutEffect(() => {
    p.onLayout({ bowl: null, scale: p.scale, keepOut: colRef.current ? [rectOf(colRef.current)] : [] });
  });

  useEffect(() => () => {
    if (card) URL.revokeObjectURL(card);
  }, [card]);

  const words = [...s.words].sort((a, b) => b.points - a.points);
  const goldenScale = Math.max(2, Math.min(5, Math.floor(Math.min(p.vp.w - 60, 460) / pastaWordWidth(s.golden || 'SOUP'))));
  const unfinished = !!p.official?.unfinished && !practice;

  return (
    <div className="screen results">
      <div className="col" ref={colRef}>
        <h1>
          {practice ? 'PRACTICE BOWL' : 'THE DAILY BOWL'} {formatBowlNumber(p.bowl)}
          {practice && (
            <>
              <br />
              <span style={{ color: 'var(--broth-hi)', fontSize: 9 }}>NOT RANKED</span>
            </>
          )}
        </h1>

        <div className="score-big">
          <span className="num" aria-label={`${s.score} points`}>
            {shown.toLocaleString()}
          </span>
          <span className="label">{p.outcome?.newBest && s.score > 0 ? 'NEW PERSONAL BEST!' : 'POINTS'}</span>
        </div>

        <div className="panel rank">
          <div className="label">Global ranking</div>
          <div className="big">COMING SOON</div>
          <p>
            {practice
              ? 'Practice games are never ranked.'
              : unfinished
                ? 'This official bowl was left unfinished.'
                : 'Your official score is saved on this device. World ranks and the score graph will appear here once online leaderboards open.'}
          </p>
        </div>

        {s.golden && (
          <div className="panel golden">
            <div className="label" style={{ marginBottom: 12 }}>
              Today's golden word
            </div>
            <PastaWord text={s.golden} scale={goldenScale} state={s.goldenFound ? 'gold' : 'normal'} animate={s.goldenFound} />
            <div className={`state ${s.goldenFound ? 'found' : 'missed'}`}>{s.goldenFound ? 'FOUND IT! +1000' : 'NOT FOUND THIS TIME'}</div>
          </div>
        )}

        <div className="panel table">
          <Row k="Words served" v={String(s.words.length)} />
          <Row k="Longest word" v={s.longest ? `${s.longest.toUpperCase()} (${s.longest.length})` : '—'} />
          <Row k="Rarest word" v={s.rarest ? `${s.rarest.word.toUpperCase()} · ${rarityName(s.rarest.tier)}` : '—'} gold={!!s.rarest && s.rarest.tier >= 2} />
          <Row k="Highest heat" v={`×${s.maxCombo.toFixed(1)}`} />
          <Row k="Golden word" v={s.goldenFound ? 'FOUND' : 'MISSED'} gold={s.goldenFound} />
          <Row k="Personal best" v={p.best.toLocaleString()} />
          <Row k="Daily streak" v={`${p.streak} DAY${p.streak === 1 ? '' : 'S'}`} />
          {practice && p.official && <Row k="Official score today" v={p.official.summary.score.toLocaleString()} />}
        </div>

        {words.length > 0 && (
          <div className="panel">
            <div className="label" style={{ marginBottom: 10 }}>
              Your words
            </div>
            <div className="words">
              {words.map((w) => (
                <div key={w.word} className={`t${w.tier}`}>
                  <span>
                    {w.word}
                    {w.golden ? ' ★' : ''}
                  </span>
                  <span>{w.points}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="buttons">
          <button
            className="btn btn-primary"
            onClick={async () => {
              audio.click();
              const ok = await copyText(shareText(info));
              p.toast(ok ? 'RESULT COPIED!' : 'COPY FAILED');
            }}
          >
            Share result
          </button>
          <button
            className="btn"
            disabled={busy}
            onClick={async () => {
              audio.click();
              setBusy(true);
              try {
                const blob = await makeShareCard(info);
                setCard(URL.createObjectURL(blob));
                const how = await shareImage(blob, info);
                if (how === 'downloaded') p.toast('CARD SAVED');
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Plating…' : 'Share card'}
          </button>
        </div>
        {card && <img className="share-preview" src={card} alt="Your Word Soup share card" />}
        <div className="buttons">
          <button className="btn" onClick={p.onPractice}>
            Play again
          </button>
          <button className="btn" onClick={p.onMenu}>
            Menu
          </button>
        </div>
        <p className="center-note">
          NEXT BOWL IN {formatCountdown(secondsUntilNextBowl())}
        </p>
      </div>
    </div>
  );
}
