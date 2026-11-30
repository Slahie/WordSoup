import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { audio } from './audio/audio';
import { bowlNumber, easternDateKey } from './game/daily';
import { loadDictionary, type Dictionary } from './game/dictionary';
import { fitGameBowl } from './game/engine';
import type { RunSummary } from './game/session';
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

type Mode = 'daily' | 'practice';
type Screen =
  | { name: 'title' }
  | { name: 'game'; mode: Mode; key: number; day: string } // day is pinned when the game starts
  | { name: 'results'; mode: Mode; day: string; summary: RunSummary; outcome: RecordOutcome | null; fresh: boolean };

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
  const bowl = bowlNumber(dateKey);

  const loadDict = useCallback(() => {
    setDictState('loading');
    loadDictionary()
      .then((d) => {
        setDict(d);
        setDictState('ready');
      })
      .catch(() => setDictState('error'));
  }, []);
  useEffect(loadDict, [loadDict]);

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

  const record = getDailyRecord(dateKey);

  const play = (mode: Mode, day = dateKey) => {
    audio.unlock();
    audio.click();
    setScreen({ name: 'game', mode, key: Date.now(), day });
  };
  const start = () => play(record ? 'practice' : 'daily');

  const finish = (mode: Mode, day: string, summary: RunSummary) => {
    const outcome = mode === 'daily' ? recordDaily(day, bowlNumber(day), summary) : null;
    setScreen({ name: 'results', mode, day, summary, outcome, fresh: true });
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
          onStart={start}
          onViewResult={() => record && setScreen({ name: 'results', mode: 'daily', day: dateKey, summary: record.summary, outcome: null, fresh: false })}
          onMenu={(tab) => setMenu(tab)}
          onRetry={loadDict}
          onLayout={onLayout}
          toast={showToast}
        />
      )}

      {!studioOpen && screen.name === 'game' && dict && (
        <GameScreen
          key={screen.key}
          vp={vp}
          mode={screen.mode}
          dateKey={screen.day}
          dict={dict}
          onStarted={(empty) => screen.mode === 'daily' && markDailyStarted(screen.day, bowlNumber(screen.day), empty)}
          onFinish={(summary) => finish(screen.mode, screen.day, summary)}
          onQuit={(summary, started) => {
            if (screen.mode === 'daily' && started) finish('daily', screen.day, summary);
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
          onPractice={() => play('practice', screen.day)}
          onMenu={() => setScreen({ name: 'title' })}
          onLayout={onLayout}
          toast={showToast}
        />
      )}

      {menu && !studioOpen && <Menu initialTab={menu} onClose={() => setMenu(null)} />}
      {StudioGate && (
        <Suspense fallback={null}>
          <StudioGate dict={dict} onOpenChange={setStudioOpen} />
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
