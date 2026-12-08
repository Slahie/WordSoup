import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { audio } from '../audio/audio';
import { formatCountdown, secondsUntilNextBowl } from '../game/daily';
import { rarityName } from '../game/engine';
import type { ReplayEvent } from '../game/ranked';
import { LETTER_COUNT } from '../game/rules';
import type { RunSummary } from '../game/session';
import { SPEEDRUN_RANKED_SECONDS, fmtRun } from '../game/speedrun';
import { showPostGameAd } from '../online/ads';
import { onlineEnabled, type BowlTicket } from '../online/client';
import { refreshMe, useMe } from '../online/me';
import { bestScore, bestTime } from '../store/progress';
import { useSettings } from '../store/settings';
import { useNow, type Viewport } from './hooks';
import type { SceneLayout } from './Kitchen';
import { CroutonReward } from './KitchenUi';
import { Loader, Spinner, useReveal } from './Loader';
import { OrdersFulfilled } from './OrderTicket';
import { PointsPanel, useBowlClaim } from './PointsPanel';
import { ResultAds } from './ResultAds';
import { RunShare } from './RunShare';
import type { RunVideo } from './run-video';
import { makeShareCard, shareImage, shareText, type ShareInfo } from './share';
import { SplitTimer } from './SplitTimer';
import { rectOf } from './TitleScreen';

interface Props {
  vp: Viewport;
  kind: 'ranked' | 'speedrun';
  summary: RunSummary;
  /** The best score or time on this device. */
  localBest: boolean;
  scale: number;
  /** The server's ticket and the replay to check, when this game can count. */
  ticket?: BowlTicket;
  events?: ReplayEvent[];
  video?: RunVideo;
  onAgain: () => void;
  starting: boolean;
  onLeaderboard: () => void;
  /** Opens the account dialog; `name` jumps straight to the username field. */
  onAccount: (focus?: 'name') => void;
  onKitchen: () => void;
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
  const speedrun = p.kind === 'speedrun';
  const colRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(0);
  const [card, setCard] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [meChecked, setMeChecked] = useState(false);
  useNow(1000);

  const countable = !speedrun || (!!s.time && s.time < SPEEDRUN_RANKED_SECONDS * 1000);
  const bowl = useBowlClaim(countable ? p.ticket : undefined, p.events, speedrun);
  const result = bowl.claim.state === 'done' ? bowl.claim.result : null;
  // Everything that comes from the server is gathered first, so the results appear in one piece.
  const open = useReveal(bowl.settled && meChecked, true);
  // Asked after the result is counted, so the profile already includes this bowl.
  useEffect(() => {
    if (!bowl.settled && !open) return;
    let active = true;
    void refreshMe().then(() => { if (active) setMeChecked(true); });
    return () => { active = false; };
  }, [bowl.settled, open]);
  const firstToday = result?.todayGames === 1; // ads come after the day's first game only
  const newBest = (result?.newBest ?? p.localBest) && (speedrun || s.score > 0);
  const best = result?.best ?? (speedrun ? bestTime() : bestScore());
  const score = result?.score ?? s.score;
  const place = bowl.placement.view;
  const info: ShareInfo = { speedrun, summary: { ...s, score }, streak: result?.streak ?? 0, newBest,
    rank: place ? { place: place.place, players: place.players } : null };

  // The score counts up with a soft tick. A run's time is the headline from the start.
  useEffect(() => {
    if (!open) return;
    if (speedrun) { if (s.time) audio.reveal(); return; }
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
  }, [open, speedrun, s.time, s.score, settings.reducedMotion]);

  useLayoutEffect(() => {
    p.onLayout({ bowl: null, scale: p.scale, keepOut: colRef.current ? [rectOf(colRef.current)] : [] });
  });

  useEffect(() => () => {
    if (card) URL.revokeObjectURL(card);
  }, [card]);

  // Ranked lists the best words first; a speedrun lists its splits.
  const words = speedrun ? s.words : [...s.words].sort((a, b) => b.points - a.points);
  const extraLetters = s.words.reduce((n, w) => n + w.word.length, 0) - LETTER_COUNT;
  const leave = async (next: () => void) => {
    if (leaving) return;
    setLeaving(true);
    if (firstToday) await showPostGameAd();
    setLeaving(false);
    next();
  };
  const idle = speedrun && !s.time ? 'Out of time! Empty the bowl to get on the board.'
    : speedrun && !countable ? `The leaderboard takes runs under ${SPEEDRUN_RANKED_SECONDS / 60} minutes. You’ll get there!`
    : `You played offline, so this ${speedrun ? 'run' : 'game'} isn’t on the leaderboard.`;

  if (!open) {
    return <div className="screen results results-loading"><div className="panel" ref={colRef}><Loader label={speedrun ? 'Checking your run…' : 'Tasting your soup…'} /></div></div>;
  }
  return (
    <div className="screen results">
      <div className="col reveal" ref={colRef}>
        <h1>{speedrun ? 'SPEEDRUN' : 'RANKED'}</h1>

        <div className="score-big">
          {speedrun && s.time ? <SplitTimer ms={s.time} size={Math.min(84, p.vp.w * 0.2)} />
            : <span className="num" aria-label={speedrun ? undefined : `${s.score} points`}>{speedrun ? 'TIME’S UP' : shown.toLocaleString()}</span>}
          <span className="label">{newBest ? 'NEW PERSONAL BEST!' : !speedrun ? 'POINTS' : s.time ? 'YOUR TIME' : 'NO TIME'}</span>
        </div>

        {!!result?.croutons && <CroutonReward croutons={result.croutons} balance={result.balance} fresh onKitchen={p.onKitchen} />}

        <PointsPanel {...bowl} speedrun={speedrun} idle={idle} onLeaderboard={p.onLeaderboard} />

        {meChecked && <SaveScore onAccount={p.onAccount} />}

        {s.orders && <OrdersFulfilled words={s.orders} />}

        <div className="panel table">
          {!newBest && !!best && <Row k="Personal best" v={speedrun ? fmtRun(best) : best.toLocaleString()} />}
          <Row k="Words served" v={String(s.words.length)} />
          <Row k="Longest word" v={s.longest ? `${s.longest.toUpperCase()} (${s.longest.length})` : '—'} />
          {speedrun ? s.time && <Row k="Extra letters" v={String(extraLetters)} /> : <>
            <Row k="Rarest word" v={s.rarest ? `${s.rarest.word.toUpperCase()} · ${rarityName(s.rarest.tier)}` : '—'} gold={!!s.rarest && s.rarest.tier >= 2} />
            <Row k="Highest heat" v={`×${s.maxCombo.toFixed(1)}`} />
          </>}
          {!!result && <Row k="Daily streak" v={`${result.streak} DAY${result.streak === 1 ? '' : 'S'}`} />}
        </div>

        {words.length > 0 && (
          <div className="panel">
            <div className="label" style={{ marginBottom: 10 }}>
              {speedrun ? 'Your splits' : 'Your words'}
            </div>
            <div className="words">
              {words.map((w) => (
                <div key={w.word} className={speedrun ? 't0' : `t${w.tier}`}>
                  <span>
                    {w.word}
                  </span>
                  <span>{speedrun ? fmtRun(Math.round(w.t * 1000)) : w.points}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="buttons">
          <button className="btn btn-primary" disabled={leaving || p.starting} onClick={() => { void leave(p.onAgain); }}>
            {p.starting ? <><Spinner /> Serving…</> : speedrun ? 'New run' : 'Play again'}
          </button>
          <button className="btn" disabled={leaving} onClick={() => { void leave(p.onMenu); }}>
            Menu
          </button>
        </div>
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
            {busy ? <><Spinner /> Plating…</> : 'Share card'}
          </button>
        </div>
        {card && <img className="share-preview" src={card} alt="Your Word Soup share card" />}
        <p className="center-note">
          DAILY BOARD RESETS IN {formatCountdown(secondsUntilNextBowl())}
        </p>
        {firstToday && <ResultAds />}
      </div>
    </div>
  );
}

/** Shown only to guests (no session, or an anonymous one), once the profile is known: log in, or pick a username. */
function SaveScore({ onAccount }: { onAccount: (focus?: 'name') => void }) {
  const me = useMe(false);
  if (!onlineEnabled || me?.registered) return null;
  const unnamed = !!me && me.username.startsWith('guest_');
  return (
    <div className="panel save-score">
      <div className="label">Keep your score</div>
      <p>Log in to keep your points, streak and rank, and play from any device.</p>
      <div className="buttons">
        <button className="btn btn-primary" onClick={() => { audio.click(); onAccount(); }}>Log in</button>
        {unnamed && <button className="btn" onClick={() => { audio.click(); onAccount('name'); }}>Pick a username</button>}
      </div>
    </div>
  );
}
