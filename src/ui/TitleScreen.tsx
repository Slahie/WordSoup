import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { audio } from '../audio/audio';
import { formatBowlNumber, formatCountdown, secondsUntilNextBowl } from '../game/daily';
import { BOWL_FOOTPRINT, SoupEngine, bowlScale } from '../game/engine';
import { BOWL_CX, BOWL_CY, BUFFER_SIZE, RIM_OUTER_RADIUS } from '../game/rules';
import { GameSession } from '../game/session';
import type { Rect } from '../render/kitchen';
import type { DailyRecord } from '../store/progress';
import { getSettings, updateSettings, useSettings } from '../store/settings';
import type { Viewport } from './hooks';
import { useNow } from './hooks';
import { Icon } from './Icon';
import type { SceneLayout } from './Kitchen';
import { PastaWord, pastaWordWidth } from './PastaWord';
import { chefRank } from '../game/chef';
import { useMe } from '../online/me';

interface Props {
  vp: Viewport;
  bowl: number;
  dictState: 'loading' | 'ready' | 'error';
  record: DailyRecord | null;
  onStart: () => void;
  starting: boolean;
  onUnranked?: () => void;
  onOnline: (screen: 'leaderboard' | 'account') => void;
  pending: boolean;
  restoring: boolean;
  onRetryRanked: () => void;
  onMultiplayer?: () => void;
  onMenu: (tab: 'settings' | 'help') => void;
  onRetry: () => void;
  onLayout: (l: SceneLayout) => void;
}

export function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

/** Clear space kept between the bowl (including its mat) and any text or button. */
const BOWL_GAP = 18;

export function TitleScreen(p: Props) {
  const settings = useSettings();
  const me = useMe();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const midRef = useRef<HTMLDivElement>(null);
  const [engineReady, setEngineReady] = useState(false);
  const [mid, setMid] = useState<{ w: number; h: number } | null>(null);
  useNow(1000);

  // Three zones: the title pinned to the top, the buttons pinned to the bottom, and
  // the bowl filling everything in between, sized from the measured space.
  useLayoutEffect(() => {
    const el = midRef.current!;
    const measure = () =>
      setMid((prev) => {
        const next = { w: el.clientWidth, h: el.clientHeight };
        return prev && prev.w === next.w && prev.h === next.h ? prev : next;
      });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const avail = mid
    ? Math.max(120, Math.min(mid.w * 0.94, (mid.h - BOWL_GAP * 2) / (BOWL_FOOTPRINT * 2), 680))
    : Math.min(p.vp.w * 0.8, p.vp.h * 0.4);
  const { device, css } = bowlScale(avail, p.vp.dpr);

  const logoW = pastaWordWidth('WORD SOUP');
  // Short landscape screens (phones on their side) put the logo and bowl left, the buttons right.
  const landscape = p.vp.w > p.vp.h && p.vp.h < 560 && p.vp.w >= 560;
  const logoScale = landscape
    ? Math.max(2, Math.min(3, Math.floor((p.vp.w * 0.4) / logoW)))
    : Math.max(3, Math.min(8, Math.floor(Math.min(p.vp.w * 0.9, 780) / logoW), Math.floor((p.vp.h * 0.15) / 22)));
  // The logo sits between the corner buttons when there's room, otherwise just below them.
  const headTop = landscape ? 10 : (p.vp.w - logoW * logoScale) / 2 < 66 ? 64 : 14;

  // Attract-mode soup: real physics, no timer, no selection.
  useEffect(() => {
    const session = new GameSession({ mode: 'attract', seed: (Math.random() * 2 ** 32) >>> 0, dict: null });
    const eng = new SoupEngine(canvasRef.current!, session, getSettings);
    eng.start();
    setEngineReady(true);
    return () => eng.stop();
  }, []);

  useLayoutEffect(() => {
    const c = canvasRef.current!.getBoundingClientRect();
    const keep = [...rootRef.current!.querySelectorAll('[data-keep]')].map(rectOf);
    p.onLayout({
      bowl: { cx: c.left + (c.width * BOWL_CX) / BUFFER_SIZE, cy: c.top + (c.height * BOWL_CY) / BUFFER_SIZE, r: (c.width * RIM_OUTER_RADIUS) / BUFFER_SIZE },
      scale: device,
      keepOut: keep,
    });
  });

  const played = !!p.record;

  return (
    <div className={`screen title ${landscape ? 'landscape' : ''}`} ref={rootRef}>
      <div className="corner left" data-keep>
        <button
          className="btn btn-icon"
          aria-label={settings.muted ? 'Unmute' : 'Mute'}
          onClick={() => {
            audio.unlock();
            updateSettings({ muted: !settings.muted });
          }}
        >
          <Icon name={settings.muted ? 'mute' : 'sound'} />
        </button>
        <span className="bowl-tag" title={`Daily Bowl ${formatBowlNumber(p.bowl)}`} aria-label={`Daily Bowl ${formatBowlNumber(p.bowl)}`} data-keep>
          {formatBowlNumber(p.bowl)}
        </span>
      </div>
      <div className="corner right" data-keep>
        <button className="btn btn-icon" aria-label="How to play" onClick={() => p.onMenu('help')}>
          <Icon name="help" />
        </button>
        <button className="btn btn-icon" aria-label="Settings" onClick={() => p.onMenu('settings')}>
          <Icon name="menu" />
        </button>
      </div>

      <header className="title-head" style={{ paddingTop: headTop }}>
        <h1 className="sr-only">Word Soup</h1>
        <div className="logo" data-keep>
          <PastaWord text="WORD SOUP" scale={logoScale} animate label="Word Soup" />
        </div>
        <p className="tag" data-keep>
          90 Seconds. How many words can you get?
        </p>
      </header>

      <div className="title-mid" ref={midRef}>
        <div className={`bowl-wrap ${settings.scanlines ? 'scan' : ''}`} style={{ width: css, height: css, opacity: engineReady && mid ? 1 : 0 }}>
          <canvas
            ref={canvasRef}
            className="pixel"
            width={Math.round(BUFFER_SIZE * device)}
            height={Math.round(BUFFER_SIZE * device)}
            style={{ width: css, height: css }}
            aria-hidden="true"
          />
        </div>
      </div>

      <footer className="title-foot">
        {me && ((me.points ?? 0) > 0 || (me.streak ?? 0) > 0) && (
          <button className="chef-chip" data-keep onClick={() => p.onOnline('account')} aria-label="Open your account">
            <Icon name="star" size={2} />
            <b>{chefRank(me.points ?? 0).title}</b>
            <span>{(me.points ?? 0).toLocaleString()} pts</span>
            {(me.streak ?? 0) > 1 && <span className="chip-streak"><Icon name="flame" size={2} /> {me.streak}</span>}
          </button>
        )}

        <div className="play-row" data-keep>
          {p.dictState === 'error' ? (
            <button className="btn btn-primary" onClick={p.onRetry}>
              Retry loading
            </button>
          ) : (
            <button className="btn btn-primary play-main" onClick={p.onStart} disabled={p.dictState !== 'ready' || p.starting}>
              {p.starting ? 'Opening bowl…' : p.dictState === 'loading' ? (
                'Heating the stove…'
              ) : (
                <>
                  <Icon name="play" size={3} /> {played ? 'Play' : 'Start cooking'}
                </>
              )}
            </button>
          )}
          {p.onMultiplayer && (
            <button className="btn btn-big" onClick={p.onMultiplayer} disabled={p.dictState !== 'ready' || p.starting}>
              <Icon name="versus" size={3} /> Multiplayer
            </button>
          )}
        </div>

        <div className="modes" data-keep>
          {p.onUnranked && (
            <button className="btn" onClick={p.onUnranked} disabled={p.dictState !== 'ready' || p.starting}>
              <Icon name="bowl" size={2} /> Practice
            </button>
          )}
          <button className="btn" onClick={() => p.onOnline('leaderboard')}><Icon name="trophy" size={2} /> Leaderboard</button>
          <button className="btn" onClick={() => p.onOnline('account')}><Icon name="user" size={2} /> Account</button>
          {p.pending && <button className="btn" disabled={p.restoring || p.starting} onClick={p.onRetryRanked}>Retry ranked result</button>}
        </div>

        <div className="note" data-keep>
          {p.dictState === 'error'
            ? "Couldn't load the dictionary. Check your connection."
            : played
              ? `NEXT DAILY BOWL IN ${formatCountdown(secondsUntilNextBowl())}`
              : p.onUnranked ? 'Your first online bowl today counts for the leaderboard.' : 'Daily scores are saved on this device.'}
        </div>
        <p className="title-credit" data-keep>Slahie Studios</p>
      </footer>
    </div>
  );
}
