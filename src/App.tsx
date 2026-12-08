import { lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { audio } from './audio/audio';
import { loadDictionary, type Dictionary } from './game/dictionary';
import type { RunSummary } from './game/session';
import type { ReplayEvent } from './game/ranked';
import { fmtRun } from './game/speedrun';
import {
  ApiError, CaptchaCancelled, hasPendingResult, onPendingChange, onlineEnabled, reportError, reportLeft, sendPending, startBowl,
  type BowlTicket,
} from './online/client';
import { readAuthReturn } from './online/auth-flow';
import { bestTime, recordBest } from './store/progress';
import { useSettings } from './store/settings';
import { GameScreen, gameBowlFit } from './ui/GameScreen';
import { useViewport, type Viewport } from './ui/hooks';
import { KitchenBackground, sameLayout, type SceneLayout } from './ui/Kitchen';
import { Menu } from './ui/Menu';
import { ModeDialog } from './ui/ModeDialog';
import { ResultsScreen } from './ui/ResultsScreen';
import { TitleScreen } from './ui/TitleScreen';
import { VersusResults, type OpponentState } from './ui/VersusResults';
import { versusResult, type Match } from './online/match';
import type { RunVideo } from './ui/run-video';
import { KitchenDialog } from './ui/KitchenUi';
import { DialogLoader } from './ui/Loader';
import { noteResult, refreshMe, useMe } from './online/me';

// Developer-only content studio. __SOUP_STUDIO__ is false in public builds, so this import is compiled out.
const StudioGate = __SOUP_STUDIO__ ? lazy(() => import('./studio-gate/StudioGate')) : null;
const OnlineDialog = lazy(() => import('./ui/OnlineDialog'));
const MultiplayerDialog = lazy(() => import('./ui/MultiplayerDialog'));

type Solo = 'ranked' | 'speedrun';
type Screen =
  | { name: 'title' }
  | { name: 'game'; kind: Solo; key: number; seed: number; ticket?: BowlTicket }
  | { name: 'results'; kind: Solo; key: number; summary: RunSummary; localBest: boolean; ticket?: BowlTicket; events?: ReplayEvent[]; video?: RunVideo }
  | { name: 'versus'; key: number; seed: number; round: number }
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
  const [screen, setScreen] = useState<Screen>({ name: 'title' });
  const [menu, setMenu] = useState<null | 'settings' | 'help'>(null);
  const [layout, setLayout] = useState<SceneLayout>(() => ({ bowl: null, scale: pixelScale(vp), keepOut: [] }));
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [studioOpen, setStudioOpen] = useState(false);
  const [authReturn, setAuthReturn] = useState(() => onlineEnabled ? readAuthReturn() : null);
  const [online, setOnline] = useState<null | 'account' | 'leaderboard'>(authReturn ? 'account' : null);
  const [boardMode, setBoardMode] = useState<'ranked' | 'speedrun'>('speedrun');
  const [focusName, setFocusName] = useState(false);
  const [kitchenOpen, setKitchenOpen] = useState(false);
  const [picking, setPicking] = useState(false); // choosing Ranked or Speedrun
  const [starting, setStarting] = useState<Solo | null>(null);
  const startRequest = useRef<AbortController | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [lobbyOpen, setLobbyOpen] = useState(false);
  const [match, setMatch] = useState<Match | null>(null);
  const [opponent, setOpponent] = useState<OpponentState | null>(null);
  const [rematchSent, setRematchSent] = useState(false);
  const [versusPays, setVersusPays] = useState(false); // false without a ticket
  // 1v1 point tickets: the host's comes with the bowl it serves; a guest requests one for the signed bowl.
  const hostTicket = useRef<BowlTicket | null>(null);
  const versusTicket = useRef<Promise<BowlTicket | null>>(Promise.resolve(null));
  const me = useMe(false);
  // Re-render when a pending result is saved or settles, so its retry button is never stale.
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
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 1800);
    return () => clearTimeout(id);
  }, [toast]);

  const onLayout = useCallback((l: SceneLayout) => setLayout((prev) => (sameLayout(prev, l) ? prev : l)), []);
  const showToast = useCallback((text: string) => setToast({ id: Date.now(), text }), []);
  /** Drops a bowl that is still being fetched. */
  const cancelStart = useCallback(() => {
    startRequest.current?.abort();
    startRequest.current = null;
    setStarting(null);
  }, []);
  const onStudioOpen = useCallback((open: boolean) => {
    if (open) cancelStart();
    setStudioOpen(open);
  }, [cancelStart]);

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
      versusTicket.current = onlineEnabled && sig ? startBowl('versus', undefined, { seed, sig }).catch(() => null) : Promise.resolve(null);
    }
    const ticket = versusTicket.current;
    setVersusPays(false);
    void ticket.then((t) => { if (versusTicket.current === ticket) setVersusPays(Boolean(t?.id)); });
    setRematchSent(false);
    setOpponent(freshOpponent(m.opponent?.name ?? 'Opponent'));
    setScreen({ name: 'versus', key: Date.now(), seed, round });
  }
  const versusSeed = useCallback(async () => {
    hostTicket.current = null;
    const t = await startBowl('versus');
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

  const play = (kind: Solo, ticket?: BowlTicket) => {
    cancelStart();
    audio.click();
    // A dialog opened while the bowl was loading would otherwise cover a running clock.
    setPicking(false);
    setMenu(null);
    setOnline(null);
    setLobbyOpen(false);
    setKitchenOpen(false);
    setScreen({ name: 'game', kind, key: Date.now(), ticket, seed: ticket?.seed ?? crypto.getRandomValues(new Uint32Array(1))[0] });
  };
  /** Every game is a fresh bowl from the server, so every game counts. Offline, it's just for fun. */
  const start = async (kind: Solo) => {
    if (starting) return;
    audio.unlock();
    if (!onlineEnabled) { play(kind); return; }
    const request = new AbortController();
    startRequest.current = request;
    setStarting(kind);
    try {
      const ticket = await startBowl(kind, request.signal);
      if (request === startRequest.current) play(kind, ticket);
    } catch (error) {
      if (request !== startRequest.current) return;
      if (error instanceof CaptchaCancelled) { cancelStart(); return; }
      // Too many restarts in a minute: wait, rather than start a game that can't count.
      if (error instanceof ApiError && error.status === 429) { cancelStart(); showToast(error.message); return; }
      if (navigator.onLine) void reportError('ranked_start');
      showToast(`Can’t connect. This ${kind === 'speedrun' ? 'run' : 'game'} won’t count.`);
      play(kind);
    }
  };

  const recovering = useRef(false);
  const recoverResult = async (automatic = false) => {
    if (recovering.current) return;
    recovering.current = true;
    setRestoring(true);
    try {
      const value = await sendPending();
      noteResult(value);
      showToast(value.time ? `Speedrun counted · ${fmtRun(value.time)}` : `Last game counted · +${value.points.toLocaleString()} points`);
    } catch (error) {
      // Another account's result (after switching sign-in) stays quiet unless the player asked.
      if (automatic && error instanceof ApiError && error.code === 'pending') return;
      showToast(error instanceof ApiError ? error.message : 'Unable to check the result. Try again.');
    } finally {
      recovering.current = false;
      setRestoring(false);
    }
  };
  // A result still waiting after a reload (or a dropped connection) is sent without a tap,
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
    cancelStart();
    setScreen({ name: 'results', kind: game.kind, key: game.key, summary, localBest: recordBest(summary, game.kind === 'speedrun'),
      ticket: events && game.ticket, events, video });
  };
  const openBoard = (mode: 'ranked' | 'speedrun') => { setBoardMode(mode); setOnline('leaderboard'); };

  const scale = pixelScale(vp);

  return (
    <div className={`app ${settings.highContrast ? 'hc' : ''} ${settings.reducedMotion ? 'reduced' : ''}`}>
      <KitchenBackground layout={{ ...layout, scale }} vp={vp} scanlines={settings.scanlines} />

      {!studioOpen && screen.name === 'title' && (
        <TitleScreen
          vp={vp}
          dictState={dictState}
          onStart={() => { audio.unlock(); audio.click(); setPicking(true); }}
          onMultiplayer={onlineEnabled ? () => { audio.unlock(); audio.click(); setLobbyOpen(true); } : undefined}
          onKitchen={onlineEnabled ? () => { audio.unlock(); audio.click(); setKitchenOpen(true); } : undefined}
          onOnline={(screen) => { if (screen === 'leaderboard') openBoard('speedrun'); else setOnline(screen); }}
          pending={onlineEnabled && hasPendingResult()}
          restoring={restoring}
          onRetryResult={() => { void recoverResult(); }}
          onMenu={(tab) => setMenu(tab)}
          onRetry={loadDict}
          onLayout={onLayout}
        />
      )}

      {!studioOpen && screen.name === 'game' && dict && (
        <GameScreen
          key={`${screen.name}${screen.key}`}
          vp={vp}
          kind={screen.kind}
          dict={dict}
          seed={screen.seed}
          pays={screen.kind === 'ranked' && Boolean(screen.ticket)}
          upgrades={screen.ticket?.upgrades}
          best={me?.bestTime ?? bestTime()}
          onRestart={() => { void start('speedrun'); }}
          onFinish={(summary, events, video) => finish(screen, summary, events, video)}
          onLeave={(reason, second) => { if (screen.ticket && screen.kind === 'ranked') reportLeft(screen.ticket, reason, second); }}
          onQuit={() => { cancelStart(); setScreen({ name: 'title' }); }}
          onLayout={onLayout}
        />
      )}

      {!studioOpen && screen.name === 'versus' && dict && match && opponent && (
        <GameScreen
          key={`${screen.name}${screen.key}`}
          vp={vp}
          kind="versus"
          dict={dict}
          seed={screen.seed}
          pays={versusPays}
          versus={{ name: opponent.name, score: opponent.score, left: opponent.left }}
          onScore={(score, words) => match.sendScore(score, words)}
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
          key={`${screen.name}${screen.key}`}
          vp={vp}
          kind={screen.kind}
          summary={screen.summary}
          localBest={screen.localBest}
          scale={scale}
          ticket={screen.ticket}
          events={screen.events}
          video={screen.video}
          onAgain={() => { void start(screen.kind); }}
          starting={Boolean(starting)}
          onLeaderboard={() => openBoard(screen.kind === 'speedrun' ? 'speedrun' : 'ranked')}
          onAccount={(focus) => { setFocusName(focus === 'name'); setOnline('account'); }}
          onKitchen={() => setKitchenOpen(true)}
          onMenu={() => { cancelStart(); setScreen({ name: 'title' }); }}
          onLayout={onLayout}
          toast={showToast}
        />
      )}

      {picking && !studioOpen && <ModeDialog starting={starting} onPick={(kind) => { void start(kind); }}
        onClose={() => { cancelStart(); setPicking(false); }} />}
      {menu && !studioOpen && <Menu initialTab={menu} onClose={() => setMenu(null)} />}
      {online && !studioOpen && <Suspense fallback={<DialogLoader />}>
        <OnlineDialog screen={online} mode={boardMode} authReturn={authReturn} focusName={focusName} onClose={() => {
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
        <div className="toast panel" key={`toast${toast.id}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
