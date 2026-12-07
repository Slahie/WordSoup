import { lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { audio } from './audio/audio';
import { bowlNumber, easternDateKey } from './game/daily';
import { loadDictionary, type Dictionary } from './game/dictionary';
import type { RunSummary } from './game/session';
import type { ReplayEvent } from './game/ranked';
import {
  ApiError, CaptchaCancelled, hasPendingResult, onPendingChange, onlineEnabled, preserveResult, reportError, sendPending,
  reportLeft, startBonus, startRanked,
  type BonusTicket, type Ticket,
} from './online/client';
import { readAuthReturn } from './online/auth-flow';
import {
  currentStreak, getDailyRecord, markDailyStarted, personalBest, recordDaily, type RecordOutcome,
} from './store/progress';
import { useSettings } from './store/settings';
import { FirstBowlDialog, firstBowlSeen } from './ui/FirstBowlDialog';
import { GameScreen, gameBowlFit } from './ui/GameScreen';
import { useViewport, type Viewport } from './ui/hooks';
import { KitchenBackground, sameLayout, type SceneLayout } from './ui/Kitchen';
import { Menu } from './ui/Menu';
import { ResultsScreen } from './ui/ResultsScreen';
import { TitleScreen } from './ui/TitleScreen';
import { VersusResults, type OpponentState } from './ui/VersusResults';
import { versusResult, type Match } from './online/match';
import type { RunVideo } from './ui/run-video';
import { KitchenDialog } from './ui/KitchenUi';
import { DialogLoader } from './ui/Loader';
import { refreshMe } from './online/me';

// Developer-only content studio. __SOUP_STUDIO__ is false in public builds, so this import is compiled out.
const StudioGate = __SOUP_STUDIO__ ? lazy(() => import('./studio-gate/StudioGate')) : null;
const OnlineDialog = lazy(() => import('./ui/OnlineDialog'));
const MultiplayerDialog = lazy(() => import('./ui/MultiplayerDialog'));

type Mode = 'daily' | 'practice';
type Screen =
  | { name: 'title' }
  | { name: 'game'; mode: Mode; key: number; day: string; ticket?: Ticket; seed?: number; bonus?: BonusTicket }
  | { name: 'results'; mode: Mode; day: string; summary: RunSummary; outcome: RecordOutcome | null;
      fresh: boolean; ticket?: Ticket; seed?: number; rankingNote?: string; bonus?: BonusTicket; events?: ReplayEvent[]; video?: RunVideo }
  | { name: 'versus'; key: number; seed: number; round: number; day: string }
  | { name: 'versus-results'; round: number; summary: RunSummary; events?: ReplayEvent[]; video?: RunVideo };

const freshOpponent = (name: string): OpponentState => ({ name, score: 0, words: 0, final: null, left: false, wantsRematch: false });

/** Pixel size shared by every screen (matches the gameplay bowl), so the kitchen never changes resolution. */
function pixelScale(vp: Viewport): number {
  return gameBowlFit(vp).device;
}

export default function App() {
  const vp = useViewport();
  const settings = useSettings();
  const [dict, setDict] = useState<Dictionary | null>(null);
  const [dictState, setDictState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [dateKey, setDateKey] = useState(() => easternDateKey());
  const [screen, setScreen] = useState<Screen>({ name: 'title' });
  const [menu, setMenu] = useState<null | 'settings' | 'help'>(null);
  const [layout, setLayout] = useState<SceneLayout>(() => ({ bowl: null, scale: pixelScale(vp), keepOut: [] }));
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [studioOpen, setStudioOpen] = useState(false);
  const [authReturn, setAuthReturn] = useState(() => onlineEnabled ? readAuthReturn() : null);
  const [online, setOnline] = useState<null | 'account' | 'leaderboard'>(authReturn ? 'account' : null);
  const [focusName, setFocusName] = useState(false);
  const [kitchenOpen, setKitchenOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [firstBowl, setFirstBowl] = useState(false);
  const startRequest = useRef<AbortController | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [lobbyOpen, setLobbyOpen] = useState(false);
  const [match, setMatch] = useState<Match | null>(null);
  const [opponent, setOpponent] = useState<OpponentState | null>(null);
  const [rematchSent, setRematchSent] = useState(false);
  const [versusPays, setVersusPays] = useState(false); // false without a ticket, or past the daily allowance
  // 1v1 point tickets: the host's comes with the bowl it serves; a guest requests one for the signed bowl.
  const hostTicket = useRef<BonusTicket | null>(null);
  const versusTicket = useRef<Promise<BonusTicket | null>>(Promise.resolve(null));
  const bowl = bowlNumber(dateKey);
  // Re-render when a pending ranked result is saved or settles, so its retry button is never stale.
  const [, pendingChanged] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onPendingChange(pendingChanged), []);

  const loadDict = useCallback(() => {
    setDictState('loading');
    loadDictionary()
      .then((d) => {
        setDict(d);
        setDictState('ready');
        // Returning players: learn the crouton balance for the title's upgrade badge, once the bowl is ready.
        window.setTimeout(() => { void refreshMe(); }, 1500);
      })
      .catch(() => { setDictState('error'); void reportError('dictionary'); });
  }, []);
  useEffect(loadDict, [loadDict]);

  // index.html's loader covers the page until the fonts and word list are in, so the menu appears finished.
  // A slow connection gets the menu anyway, with the Play button still loading.
  useEffect(() => {
    const show = () => document.getElementById('boot')?.classList.add('done');
    const timer = window.setTimeout(show, 6000);
    if (dictState !== 'loading') void document.fonts.ready.then(show, show);
    return () => clearTimeout(timer);
  }, [dictState]);

  // One song for the whole visit, from the menu on. It waits while Soup Studio is open (which has its own sound).
  useEffect(() => audio.autoplay(), []);
  useEffect(() => audio.hold(studioOpen), [studioOpen]);

  useEffect(() => {
    const id = window.setInterval(() => setDateKey(easternDateKey()), 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 1800);
    return () => clearTimeout(id);
  }, [toast]);

  const onLayout = useCallback((l: SceneLayout) => setLayout((prev) => (sameLayout(prev, l) ? prev : l)), []);
  const showToast = useCallback((text: string) => setToast({ id: Date.now(), text }), []);
  const onStudioOpen = useCallback((open: boolean) => {
    if (open) {
      startRequest.current?.abort();
      startRequest.current = null;
      setStarting(false);
    }
    setStudioOpen(open);
  }, []);

  // 1v1: follow the opponent for the life of the match.
  useEffect(() => {
    if (!match) return;
    const off = match.on((e) => {
      switch (e.type) {
        case 'start':
          beginRound(match, e.seed, e.round, e.sig);
          break;
        case 'score':
          setOpponent((o) => o && { ...o, score: e.score, words: e.words });
          break;
        case 'final':
          setOpponent((o) => o && { ...o, final: e.result, score: e.result.score, words: e.result.words });
          break;
        case 'rematch':
          setOpponent((o) => o && { ...o, wantsRematch: true });
          break;
        case 'left':
          setOpponent((o) => o && { ...o, left: true, wantsRematch: false });
          break;
      }
    });
    return () => { off(); };
  }, [match]);
  useEffect(() => () => match?.leave(), [match]);

  function beginRound(m: Match, seed: number, round: number, sig?: string) {
    audio.unlock();
    if (m.role === 'host') {
      const t = hostTicket.current;
      versusTicket.current = Promise.resolve(t && t.seed === seed ? t : null);
    } else {
      versusTicket.current = onlineEnabled && sig ? startBonus('versus', undefined, { seed, sig }).catch(() => null) : Promise.resolve(null);
    }
    const ticket = versusTicket.current;
    setVersusPays(false);
    void ticket.then((t) => { if (versusTicket.current === ticket) setVersusPays(Boolean(t?.id)); });
    setRematchSent(false);
    setOpponent(freshOpponent(m.opponent?.name ?? 'Opponent'));
    // The day is fixed for the round: the date ticking over at midnight must not restart a match in progress.
    setScreen({ name: 'versus', key: Date.now(), seed, round, day: easternDateKey() });
  }
  const versusSeed = useCallback(async () => {
    hostTicket.current = null;
    const t = await startBonus('versus');
    hostTicket.current = t;
    return { seed: t.seed, sig: t.sig };
  }, []);

  const leaveMatch = () => {
    match?.leave();
    setMatch(null);
    setOpponent(null);
    setRematchSent(false);
    setScreen({ name: 'title' });
  };

  const record = getDailyRecord(dateKey);

  const play = (mode: Mode, day = dateKey, ticket?: Ticket, seed = ticket?.seed, bonus?: BonusTicket) => {
    startRequest.current?.abort();
    startRequest.current = null;
    setStarting(false);
    audio.unlock();
    audio.click();
    // A dialog opened while the bowl was loading would otherwise cover a running (ranked) clock.
    setMenu(null);
    setOnline(null);
    setLobbyOpen(false);
    setKitchenOpen(false);
    setScreen({ name: 'game', mode, key: Date.now(), day, ticket, seed, bonus });
  };
  /** Extra bowls are fresh server-issued bowls that earn verified lifetime points. */
  const practice = async () => {
    if (starting) return;
    if (!onlineEnabled || !navigator.onLine) { play('practice', dateKey, undefined, record?.seed); return; }
    audio.unlock();
    const request = new AbortController();
    startRequest.current = request;
    setStarting(true);
    try {
      const bonus = await startBonus('practice', request.signal);
      if (request !== startRequest.current) return;
      if (!bonus.id) showToast('Daily points limit reached. This casual bowl won’t earn points.');
      play('practice', dateKey, undefined, bonus.seed, bonus);
    } catch (error) {
      if (request !== startRequest.current) return;
      if (error instanceof CaptchaCancelled) { startRequest.current = null; setStarting(false); return; }
      showToast('You’re offline. This casual bowl won’t earn points.');
      play('practice', dateKey, undefined, record?.seed);
    }
  };
  const start = async (explained = false) => {
    if (starting) return;
    if (!onlineEnabled || !navigator.onLine) { play(record ? 'practice' : 'daily'); return; }
    if (!explained && !record && !firstBowlSeen()) { setFirstBowl(true); return; }
    audio.unlock();
    const request = new AbortController();
    startRequest.current = request;
    setStarting(true);
    try {
      const ticket = await startRanked(request.signal);
      if (request === startRequest.current) play('daily', ticket.day, ticket);
    } catch (error) {
      if (request !== startRequest.current) return;
      if (error instanceof CaptchaCancelled) { startRequest.current = null; setStarting(false); return; }
      if (error instanceof ApiError && error.code === 'attempt') {
        startRequest.current = null;
        setStarting(false);
        await practice();
      } else {
        showToast('Ranked is unavailable right now. This casual bowl won’t earn points.');
        void reportError('ranked_start');
        play(record ? 'practice' : 'daily');
      }
    }
  };

  const recovering = useRef(false);
  const recoverResult = async (automatic = false) => {
    if (recovering.current) return;
    recovering.current = true;
    setRestoring(true);
    try {
      const value = await sendPending();
      showToast(`Ranked result verified · #${value.rank}`);
    } catch (error) {
      // Another account's result (after switching sign-in) stays quiet unless the player asked.
      if (automatic && error instanceof ApiError && error.code === 'pending') return;
      showToast(error instanceof ApiError ? error.message : 'Unable to check the result. Try again.');
    } finally {
      recovering.current = false;
      setRestoring(false);
    }
  };
  // A ranked result still waiting after a reload (or a dropped connection) is sent without a tap,
  // well inside the 20 minutes the server keeps the ticket open. The results screen sends its own.
  const screenName = useRef(screen.name);
  screenName.current = screen.name;
  useEffect(() => {
    if (!onlineEnabled) return;
    const resend = () => { if (screenName.current === 'title' && hasPendingResult()) void recoverResult(true); };
    resend();
    window.addEventListener('online', resend);
    return () => window.removeEventListener('online', resend);
    // recoverResult only uses stable setters and refs.
  }, []);

  const finish = (game: Extract<Screen, { name: 'game' }>, summary: RunSummary, events?: ReplayEvent[], video?: RunVideo) => {
    const { day, mode, ticket, seed, bonus } = game;
    const outcome = mode === 'daily' ? recordDaily(day, bowlNumber(day), summary, seed) : null;
    if (ticket && events) preserveResult(ticket, events);
    setScreen({ name: 'results', mode, day, summary, outcome, fresh: true, seed, video, ticket: events ? ticket : undefined,
      bonus: bonus?.id && events ? bonus : undefined, events: bonus?.id ? events : undefined,
      rankingNote: ticket && !events ? 'This became a casual game because it was paused or left early, so it’s not on the leaderboard. You get a new ranked try tomorrow!' : undefined });
  };

  const scale = pixelScale(vp);

  return (
    <div className={`app ${settings.highContrast ? 'hc' : ''} ${settings.reducedMotion ? 'reduced' : ''}`}>
      <KitchenBackground layout={{ ...layout, scale }} vp={vp} scanlines={settings.scanlines} />

      {!studioOpen && screen.name === 'title' && (
        <TitleScreen
          vp={vp}
          bowl={bowl}
          dictState={dictState}
          record={record}
          onStart={() => { void start(); }}
          onMultiplayer={onlineEnabled ? () => { audio.unlock(); audio.click(); setLobbyOpen(true); } : undefined}
          starting={starting}
          onKitchen={onlineEnabled ? () => { audio.unlock(); audio.click(); setKitchenOpen(true); } : undefined}
          onOnline={setOnline}
          pending={onlineEnabled && hasPendingResult()}
          restoring={restoring}
          onRetryRanked={() => { void recoverResult(); }}
          onMenu={(tab) => setMenu(tab)}
          onRetry={loadDict}
          onLayout={onLayout}
        />
      )}

      {!studioOpen && screen.name === 'game' && dict && (
        <GameScreen
          key={screen.key}
          vp={vp}
          mode={screen.mode}
          dateKey={screen.day}
          dict={dict}
          seed={screen.seed}
          ranked={Boolean(screen.ticket)}
          earning={Boolean(screen.bonus?.id)}
          pays={Boolean(screen.ticket || screen.bonus?.id)}
          upgrades={screen.mode === 'practice' ? screen.bonus?.upgrades : undefined}
          onStarted={(empty) => screen.mode === 'daily' && markDailyStarted(screen.day, bowlNumber(screen.day), empty, screen.seed)}
          onFinish={(summary, events, video) => finish(screen, summary, events, video)}
          onLeave={(reason, second) => { if (screen.ticket) reportLeft(screen.ticket, reason, second); }}
          onQuit={(summary, started) => {
            if (screen.mode === 'daily' && started) finish(screen, summary);
            else setScreen({ name: 'title' });
          }}
          onLayout={onLayout}
        />
      )}

      {!studioOpen && screen.name === 'versus' && dict && match && opponent && (
        <GameScreen
          key={screen.key}
          vp={vp}
          mode="practice"
          dateKey={screen.day}
          dict={dict}
          seed={screen.seed}
          ranked={false}
          earning
          pays={versusPays}
          versus={{ name: opponent.name, score: opponent.score, left: opponent.left }}
          onScore={(score, words) => match.sendScore(score, words)}
          onStarted={() => {}}
          onFinish={(summary, events, video) => {
            match.sendFinal(versusResult(summary));
            setScreen({ name: 'versus-results', round: screen.round, summary, events, video });
          }}
          onQuit={() => {
            leaveMatch();
            showToast('You left the match.');
          }}
          onLayout={onLayout}
        />
      )}

      {!studioOpen && screen.name === 'versus-results' && opponent && (
        <VersusResults
          round={screen.round}
          summary={screen.summary}
          opponent={opponent}
          rematchSent={rematchSent}
          events={screen.events}
          video={screen.video}
          ticket={versusTicket.current}
          scale={scale}
          onRematch={() => { setRematchSent(true); match?.requestRematch(); }}
          onMenu={leaveMatch}
          onLayout={onLayout}
        />
      )}

      {!studioOpen && screen.name === 'results' && (
        <ResultsScreen
          vp={vp}
          mode={screen.mode}
          bowl={bowlNumber(screen.day)}
          summary={screen.summary}
          outcome={screen.outcome}
          official={getDailyRecord(screen.day)}
          streak={currentStreak(dateKey)}
          best={personalBest()}
          fresh={screen.fresh}
          scale={scale}
          ticket={screen.ticket}
          rankingNote={screen.rankingNote}
          onPractice={() => { void practice(); }}
          starting={starting}
          bonus={screen.bonus}
          events={screen.events}
          video={screen.video}
          onLeaderboard={() => setOnline('leaderboard')}
          onAccount={(focus) => { setFocusName(focus === 'name'); setOnline('account'); }}
          onKitchen={() => setKitchenOpen(true)}
          onMenu={() => setScreen({ name: 'title' })}
          onLayout={onLayout}
          toast={showToast}
        />
      )}

      {firstBowl && !studioOpen && <FirstBowlDialog onClose={() => setFirstBowl(false)}
        onPlay={() => { setFirstBowl(false); void start(true); }} />}
      {menu && !studioOpen && <Menu initialTab={menu} onClose={() => setMenu(null)} />}
      {online && !studioOpen && <Suspense fallback={<DialogLoader />}>
        <OnlineDialog screen={online} bowl={bowl} authReturn={authReturn} focusName={focusName} onClose={() => {
          setAuthReturn(null);
          setFocusName(false);
          setOnline(null);
        }} />
      </Suspense>}
      {kitchenOpen && !studioOpen && <KitchenDialog onClose={() => setKitchenOpen(false)} />}
      {lobbyOpen && !studioOpen && <Suspense fallback={<DialogLoader />}>
        <MultiplayerDialog
          onClose={() => setLobbyOpen(false)}
          seedProvider={versusSeed}
          onStart={(m, seed, sig) => {
            setLobbyOpen(false);
            setMatch(m);
            beginRound(m, seed, m.round, sig);
          }}
        />
      </Suspense>}
      {StudioGate && (
        <Suspense fallback={null}>
          <StudioGate dict={dict} onOpenChange={onStudioOpen} />
        </Suspense>
      )}
      {toast && (
        <div className="toast panel" key={toast.id} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
