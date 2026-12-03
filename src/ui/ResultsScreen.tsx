import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { audio } from '../audio/audio';
import { formatBowlNumber, formatCountdown, secondsUntilNextBowl } from '../game/daily';
import { rarityName } from '../game/engine';
import type { RunSummary } from '../game/session';
import { ApiError, sendPending, type BonusTicket, type RankedResult, type Ticket } from '../online/client';
import type { ReplayEvent } from '../game/ranked';
import { noteLifetime } from '../online/me';
import { AwardLine, PointsPanel, useBonusClaim } from './PointsPanel';
import { PlacementLadder } from './PlacementLadder';
import { showPostGameAd } from '../online/ads';
import type { DailyRecord, RecordOutcome } from '../store/progress';
import { useSettings } from '../store/settings';
import { useNow, type Viewport } from './hooks';
import type { SceneLayout } from './Kitchen';
import { PastaWord, pastaWordWidth } from './PastaWord';
import { makeShareCard, shareImage, shareText, type ShareInfo } from './share';
import { RunShare } from './RunShare';
import type { RunVideo } from './run-video';
import { rectOf } from './TitleScreen';
import { ResultAds } from './ResultAds';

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
  ticket?: Ticket;
  rankingNote?: string;
  onPractice: () => void;
  starting: boolean;
  bonus?: BonusTicket;
  events?: ReplayEvent[];
  video?: RunVideo;
  onLeaderboard: () => void;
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
  const [rank, setRank] = useState<RankedResult | null>(null);
  const [rankError, setRankError] = useState('');
  const [rankRetry, setRankRetry] = useState(false);
  const verifying = useRef(false);
  const [leaving, setLeaving] = useState(false);
  useNow(1000);

  const practice = p.mode === 'practice';
  const points = useBonusClaim(p.bonus, p.events);
  const top = rank ? Math.ceil(rank.rank * 100 / rank.players) : null;
  // The server's streak (verified ranked days) once it is known; this device's count until then.
  const streak = rank?.streak ?? p.streak;
  // A ranked daily still being verified is not "unranked"; one that failed or was never ranked is.
  const unranked = !rank && (!p.ticket || (Boolean(rankError) && !rankRetry));
  const info: ShareInfo = { bowl: p.bowl, summary: rank ? { ...s, score: rank.score } : s,
    streak, practice, unranked, percentile: top !== null && rank && rank.players >= 20 ? 100 - top : null,
    rank: rank ? { place: rank.rank, players: rank.players } : null };

  const verify = useCallback(async () => {
    if (!p.ticket || verifying.current) return;
    verifying.current = true;
    setRankError('');
    try {
      const result = await sendPending(p.ticket.id);
      if (result.lifetime != null) noteLifetime(result.lifetime);
      setRank(result);
    } catch (error) {
      setRankRetry(!(error instanceof ApiError) || !['replay', 'closed', 'ticket', 'pending'].includes(error.code));
      setRankError(error instanceof ApiError ? error.message : 'Connection interrupted. Your replay is saved for retry.');
    } finally { verifying.current = false; }
  }, [p.ticket]);

  useEffect(() => {
    if (!p.ticket || rank) return;
    const retry = () => { void verify(); };
    retry();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [p.ticket, rank, verify]);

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
  const leave = async (next: () => void) => {
    if (leaving) return;
    setLeaving(true);
    if (p.fresh && rank) await showPostGameAd();
    next();
  };

  return (
    <div className="screen results">
      <div className="col" ref={colRef}>
        <h1>
          {practice ? 'PRACTICE BOWL' : `THE DAILY BOWL ${formatBowlNumber(p.bowl)}`}
          {practice && (
            <>
              <br />
              <span style={{ color: p.bonus ? 'var(--gold)' : 'var(--broth-hi)', fontSize: 9 }}>
                {p.bonus ? 'EARNS LIFETIME POINTS' : 'NOT RANKED'}
              </span>
            </>
          )}
        </h1>

        <div className="score-big">
          <span className="num" aria-label={`${s.score} points`}>
            {shown.toLocaleString()}
          </span>
          <span className="label">{p.outcome?.newBest && s.score > 0 ? 'NEW PERSONAL BEST!' : 'POINTS'}</span>
        </div>

        {practice && p.bonus ? <PointsPanel {...points} /> : (
        <div className={`panel rank ${rank?.newBest || rank?.climbed ? 'rank-earned' : ''}`} aria-live="polite">
          <div className="label">Daily ranking</div>
          {rank ? <>
            <span className="sr-only">#{rank.rank.toLocaleString()} of {rank.players.toLocaleString()}</span>
            <PlacementLadder period="daily" known={{ place: rank.rank, players: rank.players }} />
            {rank.newBest && <p>New ranked personal best!</p>}
            {rank.climbed > 0 && <p>You climbed {rank.climbed.toLocaleString()} all-time positions.</p>}
            {rank.score !== s.score && <p>Verified score {rank.score.toLocaleString()}</p>}
            {rank.points != null && rank.lifetime != null && rank.multiplier != null && rank.streak != null &&
              <AwardLine award={{ points: rank.points, lifetime: rank.lifetime, multiplier: rank.multiplier, streak: rank.streak }} />}
          </> : p.ticket ? <>
            <p>{rankError || 'Verifying your replay…'}</p>
            {rankError && rankRetry && <button className="btn" onClick={() => { void verify(); }}>Retry verification</button>}
          </> : <p>{p.rankingNote || (unfinished ? 'This bowl was left unfinished.' : practice
            ? 'Practice bowl · Unranked' : p.fresh ? 'Unranked · Score saved on this device.' :
              'Score saved on this device. Ranked history is available in Account.')}</p>}
          <button className="btn" onClick={p.onLeaderboard}>Leaderboard</button>
        </div>
        )}

        {s.golden && (
          <div className="panel golden">
            <div className="label" style={{ marginBottom: 12 }}>
              {practice ? 'This bowl’s golden word' : 'Today’s golden word'}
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
          <Row k={rank ? 'Ranked personal best' : 'Local personal best'} v={(rank?.best ?? p.best).toLocaleString()} />
          <Row k="Daily streak" v={`${streak} DAY${streak === 1 ? '' : 'S'}`} />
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
          <RunShare video={p.video} resultText={shareText(info)} />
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
          <button className="btn" disabled={leaving || p.starting} onClick={() => { void leave(p.onPractice); }}>
            {p.starting ? 'Serving…' : 'New bowl'}
          </button>
          <button className="btn" disabled={leaving} onClick={() => { void leave(p.onMenu); }}>
            Menu
          </button>
        </div>
        <p className="center-note">
          NEXT BOWL IN {formatCountdown(secondsUntilNextBowl())}
        </p>
        {rank && p.fresh && <ResultAds />}
      </div>
    </div>
  );
}
