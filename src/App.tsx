import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { audio } from './audio/audio';
import { bowlNumber, easternDateKey } from './game/daily';
import { loadDictionary, type Dictionary } from './game/dictionary';
import { fitGameBowl } from './game/engine';
import type { RunSummary } from './game/session';
import type { ReplayEvent } from './game/ranked';
import {
  ApiError, authClient, hasPendingResult, onlineEnabled, preserveResult, reportError, sendPending, startRanked, type Ticket,
} from './online/client';
import {
  currentStreak, getDailyRecord, markDailyStarted, personalBest, recordDaily, type RecordOutcome,
} from './store/progress';
import { useSettings } from './store/settings';
import { GAME_BOTTOM_BLOCK, GameScreen } from './ui/GameScreen';
import { useViewport, type Viewport } from './ui/hooks';
import { KitchenBackground, sameLayout, type SceneLayout } from './ui/Kitchen';
import { Menu } from './ui/Menu';
import { ResultsScreen } from './ui/ResultsScreen';
import { TitleScreen } from './ui/TitleScreen';

// Developer-only content studio. __SOUP_STUDIO__ is false in public builds, so this import is compiled out.
const StudioGate = __SOUP_STUDIO__ ? lazy(() => import('./studio-gate/StudioGate')) : null;
const OnlineDialog = lazy(() => import('./ui/OnlineDialog'));

type Mode = 'daily' | 'practice';
type Screen =
  | { name: 'title' }
  | { name: 'game'; mode: Mode; key: number; day: string; ticket?: Ticket; seed?: number }
  | { name: 'results'; mode: Mode; day: string; summary: RunSummary; outcome: RecordOutcome | null;
      fresh: boolean; ticket?: Ticket; seed?: number; rankingNote?: string };

/** Pixel size shared by every screen (matches the gameplay bowl), so the kitchen never changes resolution. */
function pixelScale(vp: Viewport): number {
  return fitGameBowl(vp.w, vp.h, vp.dpr, GAME_BOTTOM_BLOCK).device;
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
  const [online, setOnline] = useState<null | 'account' | 'leaderboard'>(null);
  const [starting, setStarting] = useState(false);
  const startRequest = useRef<AbortController | null>(null);
  const [restoring, setRestoring] = useState(false);
  const bowl = bowlNumber(dateKey);

  const loadDict = useCallback(() => {
    setDictState('loading');
    loadDictionary()
      .then((d) => {
        setDict(d);
        setDictState('ready');
      })
      .catch(() => { setDictState('error'); void reportError('dictionary'); });
  }, []);
  useEffect(loadDict, [loadDict]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (onlineEnabled && (params.has('code') || params.has('error'))) {
      void authClient().catch(() => {});
      setOnline('account');
    }
  }, []);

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

  const record = getDailyRecord(dateKey);

  const play = (mode: Mode, day = dateKey, ticket?: Ticket, seed = ticket?.seed) => {
    startRequest.current?.abort();
    startRequest.current = null;
    setStarting(false);
    audio.unlock();
    audio.click();
    setScreen({ name: 'game', mode, key: Date.now(), day, ticket, seed });
  };
  const start = async () => {
    if (starting) return;
    if (!onlineEnabled || !navigator.onLine) { play(record ? 'practice' : 'daily'); return; }
    audio.unlock();
    const request = new AbortController();
    startRequest.current = request;
    setStarting(true);
    try {
      const ticket = await startRanked(request.signal);
      if (request === startRequest.current) play('daily', ticket.day, ticket);
    } catch (error) {
      if (request !== startRequest.current) return;
      if (error instanceof ApiError && error.code === 'attempt') {
        showToast('Today’s ranked attempt has already been started.');
        play('practice');
      } else {
        showToast('Online play is unavailable. Starting an unranked bowl.');
        void reportError('ranked_start');
        play(record ? 'practice' : 'daily');
      }
    }
  };

  const recoverResult = async () => {
    setRestoring(true);
    try {
      const value = await sendPending();
      showToast(`Ranked result verified · #${value.rank}`);
    } catch (error) {
      showToast(error instanceof ApiError ? error.message : 'Unable to check the result. Try again.');
    } finally { setRestoring(false); }
  };

  const finish = (game: Extract<Screen, { name: 'game' }>, summary: RunSummary, events?: ReplayEvent[]) => {
    const { day, mode, ticket, seed } = game;
    const outcome = mode === 'daily' ? recordDaily(day, bowlNumber(day), summary, seed) : null;
    if (ticket && events) preserveResult(ticket, events);
    setScreen({ name: 'results', mode, day, summary, outcome, fresh: true, seed, ticket: events ? ticket : undefined,
      rankingNote: ticket && !events ? 'This run was interrupted. The score is saved on this device.' : undefined });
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
          onViewResult={() => record && setScreen({ name: 'results', mode: 'daily', day: dateKey, summary: record.summary, seed: record.seed, outcome: null, fresh: false })}
          starting={starting}
          onUnranked={onlineEnabled ? () => play('practice', dateKey, undefined, record?.seed) : undefined}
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
          onStarted={(empty) => screen.mode === 'daily' && markDailyStarted(screen.day, bowlNumber(screen.day), empty, screen.seed)}
          onFinish={(summary, events) => finish(screen, summary, events)}
          onQuit={(summary, started) => {
            if (screen.mode === 'daily' && started) finish(screen, summary);
            else setScreen({ name: 'title' });
          }}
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
          onPractice={() => play('practice', screen.day, undefined, screen.seed)}
          onLeaderboard={() => setOnline('leaderboard')}
          onMenu={() => setScreen({ name: 'title' })}
          onLayout={onLayout}
          toast={showToast}
        />
      )}

      {menu && !studioOpen && <Menu initialTab={menu} onClose={() => setMenu(null)} />}
      {online && !studioOpen && <Suspense fallback={null}>
        <OnlineDialog screen={online} onClose={() => setOnline(null)} />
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
