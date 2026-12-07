import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { audio, soundForEvent } from '../audio/audio';
import type { Dictionary } from '../game/dictionary';
import { dailySeed } from '../game/daily';
import { HUD_GAP_RATIO, SoupEngine, bowlScale, fitGameBowl } from '../game/engine';
import type { ReplayEvent } from '../game/ranked';
import type { LeaveReason } from '../online/client';
import { BOWL_CX, BOWL_CY, RIM_OUTER_RADIUS, comboMultiplier } from '../game/rules';
import { CROUTON_POINTS, croutonsSoFar, type Upgrades } from '../game/upgrades';
import { GameSession, type RunSummary, type SessionEvent, type WordStatus } from '../game/session';
import { PAL } from '../render/palette';
import { FULL_BOWL_VIEW, PORTRAIT_BOWL_VIEW } from '../render/renderer';
import { getSettings, updateSettings, useSettings } from '../store/settings';
import type { Viewport } from './hooks';
import {
  COOK_BANNER, DOUBLE_BANNER, HINT_TEXT, READY_BANNER, READY_SECONDS, RESULTS_DELAY_SECONDS, TIMES_UP_BANNER, feedbackFor, fmtTime, phaseBanner,
  potentialParts, wordBanner, wordPopup, type BannerModel,
} from './hudModel';
import { Icon } from './Icon';
import type { SceneLayout } from './Kitchen';
import { OrderTicket } from './OrderTicket';
import { CroutonCount } from './KitchenUi';
import { PixelArt } from './PixelArt';
import { rectOf } from './TitleScreen';
import { recordRun, type RunVideo } from './run-video';

interface HudSnap {
  score: number;
  seconds: number;
  combo: number;
  comboFrac: number;
  word: string;
  status: WordStatus;
  tier: number;
  potential: number;
  goldLetters: number;
  order: string;
  double: number; // seconds of Double Points left
  nextCombo: number;
  selecting: boolean;
  phase: number;
  served: number;
}

class HudStore {
  private snap: HudSnap = {
    score: 0, seconds: 90, combo: 0, comboFrac: 0, word: '', status: 'none', tier: -1, potential: 0, goldLetters: 0, order: '', double: 0, nextCombo: 1,
    selecting: false, phase: 0, served: 0,
  };
  private ls = new Set<() => void>();
  constructor(private dict: Dictionary) {}
  subscribe = (fn: () => void) => {
    this.ls.add(fn);
    return () => {
      this.ls.delete(fn);
    };
  };
  get = () => this.snap;
  update(s: GameSession) {
    const status = s.selecting ? s.wordStatus() : 'none';
    const next: HudSnap = {
      score: s.score,
      seconds: Math.ceil(s.timeLeft),
      combo: s.comboLevel,
      comboFrac: Math.round((s.comboTimer / s.comboWindow) * 30) / 30,
      word: s.currentWord,
      status,
      tier: status === 'valid' ? this.dict.tier(s.currentWord) : -1,
      potential: s.potentialBase(),
      goldLetters: s.goldSelected,
      order: s.order,
      double: Math.ceil(s.doubleTimer),
      nextCombo: s.nextComboLevel(),
      selecting: s.selecting,
      phase: s.phase,
      served: s.found.length,
    };
    const cur = this.snap as unknown as Record<string, unknown>;
    if (Object.entries(next).every(([k, v]) => cur[k] === v)) return;
    this.snap = next;
    for (const fn of this.ls) fn();
  }
}

interface Popup { id: number; x: number; y: number; text: string; sub?: string; kind: 'good' | 'gold' }
/** Croutons just earned, on their way from the word to the counter. */
interface Earned { id: number; gain: number; total: number; x: number; y: number; dx: number; dy: number }
interface Banner extends BannerModel { id: number }
interface Feedback { id: number; text: string; kind: 'bad' | 'good' | 'gold' | 'info' }

interface Props {
  vp: Viewport;
  mode: 'daily' | 'practice';
  dateKey: string;
  dict: Dictionary;
  seed?: number;
  ranked: boolean;
  /** Record a replay so an extra bowl can earn verified lifetime points. */
  earning?: boolean;
  /** This bowl's result pays croutons, so show them as they are earned. */
  pays?: boolean;
  /** Kitchen upgrades for this bowl, from the server's ticket. */
  upgrades?: Upgrades;
  onStarted: (empty: RunSummary) => void;
  onFinish: (summary: RunSummary, events?: ReplayEvent[], video?: RunVideo) => void;
  onQuit: (summary: RunSummary, started: boolean) => void;
  /** A ranked bowl stopped counting, this many seconds in. */
  onLeave?: (reason: LeaveReason, second: number) => void;
  onLayout: (l: SceneLayout) => void;
  /** Live 1v1 opponent. The clock can't be paused in a match. */
  versus?: { name: string; score: number; left: boolean };
  onScore?: (score: number, words: number) => void;
}

const SIDE_PANEL = 250;
// Room above the bowl for the touch preview: big enough to read the letters under a finger.
const TOUCH_HEADER = 124;
const TOUCH_BOTTOM_BLOCK = 176;
const TOUCH_PREVIEW_SOURCE = 44; // art pixels across, including nearby letters
const TOUCH_PREVIEW_SIZE = TOUCH_PREVIEW_SOURCE * 3; // canvas pixels: a whole multiple keeps the pixel art even
const TOUCH_PREVIEW_MAX = 168; // CSS px on screen
const isPortraitTouch = (vp: Viewport) => vp.coarsePointer && vp.w < 560 && vp.w < vp.h;
export const isLandscapePhone = (vp: Viewport) => vp.w > vp.h && vp.h < 560 && vp.w >= 560;
/** The gameplay bowl's size for this viewport; every screen shares its pixel scale. */
export function gameBowlFit(vp: Viewport) {
  return isLandscapePhone(vp) ? fitSideBowl(vp.w, vp.h, vp.dpr) : fitGameBowl(vp.w, vp.h, vp.dpr, GAME_BOTTOM_BLOCK);
}
/** Landscape fit: bowl as tall as the screen allows, leaving room for the side HUD and corner buttons. */
function fitSideBowl(vw: number, vh: number, dpr: number) {
  let avail = Math.min(vh - 16, vw - SIDE_PANEL - 40, 760);
  let s = bowlScale(avail, dpr);
  for (let i = 0; i < 40; i++) {
    const cx = (vw - (s.css + SIDE_PANEL + 20)) / 2 + s.css / 2, cy = vh / 2;
    if (Math.hypot(cx - 56, cy - 64) >= s.css * 0.5 + 4) break;
    avail *= 0.97;
    s = bowlScale(avail, dpr);
  }
  return s;
}

/** Height of everything under the bowl: gap, HUD bar, word line and padding. */
export const GAME_BOTTOM_BLOCK = 200;
let uid = 1;

function drawTouchPreview(canvas: HTMLCanvasElement, engine: SoupEngine) {
  const point = engine.touchPoint;
  if (canvas.hidden !== (point === null)) canvas.hidden = point === null;
  if (!point) return;
  const ctx = canvas.getContext('2d')!;
  const size = TOUCH_PREVIEW_SIZE;
  const source = TOUCH_PREVIEW_SOURCE;
  const x = Math.round(point.x + BOWL_CX) - source / 2;
  const y = Math.round(point.y + BOWL_CY) - source / 2;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(engine.renderer.buffer, x, y, source, source, 0, 0, size, size);
  ctx.fillStyle = PAL.gold;
  ctx.fillRect(size / 2 - 2, 0, 4, 8);
  ctx.fillRect(size / 2 - 2, size - 8, 4, 8);
  ctx.fillRect(0, size / 2 - 2, 8, 4);
  ctx.fillRect(size - 8, size / 2 - 2, 8, 4);
}

export function GameScreen(p: Props) {
  const settings = useSettings();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const touchPreviewRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<SoupEngine | null>(null);
  const rankInterrupted = useRef(false);
  const leftAt = useRef<number | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const hud = useMemo(() => new HudStore(p.dict), [p.dict]);
  const snap = useSyncExternalStore(hud.subscribe, hud.get);
  const [stage, setStage] = useState<'ready' | 'playing' | 'over'>('ready');
  const [paused, setPaused] = useState(false);
  const [forfeit, setForfeit] = useState(false);
  const [pauseWarning, setPauseWarning] = useState(false);
  const [popups, setPopups] = useState<Popup[]>([]);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [earned, setEarned] = useState<Earned[]>([]);
  const [jar, setJar] = useState(0); // croutons earned this game that have landed in the counter
  const jarRef = useRef<HTMLDivElement>(null);
  const [jolt, setJolt] = useState(0); // bumps on every heat level-up
  const props = useRef(p);
  props.current = p;

  // Phones on their side: the bowl takes the full height and the HUD moves beside it.
  const landscape = isLandscapePhone(p.vp);
  const portraitTouch = isPortraitTouch(p.vp);
  const view = portraitTouch ? PORTRAIT_BOWL_VIEW : FULL_BOWL_VIEW;
  const bottomBlock = portraitTouch ? TOUCH_BOTTOM_BLOCK : GAME_BOTTOM_BLOCK;
  // Fill the screen with the broth and a strip of rim, with room for the touch preview and HUD.
  const touchWidth = Math.max(1, Math.min(p.vp.w - 8, (p.vp.h - TOUCH_HEADER - bottomBlock) / (1 + HUD_GAP_RATIO)));
  const { device, css } = portraitTouch ? { device: touchWidth * p.vp.dpr / view.size, css: touchWidth } : gameBowlFit(p.vp);
  // Spare height goes mostly above the bowl (over the wall), so play sits low on the counter.
  const slack = landscape ? 0 : Math.max(0, p.vp.h - css * (1 + HUD_GAP_RATIO) - bottomBlock);
  const top = Math.max(portraitTouch ? TOUCH_HEADER : 10, 10 + Math.round(slack * 0.9));
  // The preview fills the space above the bowl, between the corner buttons.
  const previewCss = Math.round(Math.min(TOUCH_PREVIEW_MAX, top - 8, p.vp.w - 136));
  const panelW = landscape ? SIDE_PANEL : Math.min(Math.max(css * 0.9, 420), p.vp.w - 16, 600);

  // The order ticket hangs by the bowl's top left where there's room, otherwise under the pause button, clear of the touch preview.
  const beside = (p.vp.w - css) / 2 - 150;
  const ticketStyle = landscape || beside < 0 ? undefined : { left: beside / 1.4, top: (top + 56) / 1.4, zoom: 1.4 };

  // The first interruption is what voids the bowl. Quitting or closing straight from it (the clock hasn't moved) replaces it.
  const leave = (reason: LeaveReason) => {
    const elapsed = engineRef.current?.session.elapsed;
    if (!props.current.ranked || elapsed === undefined || (leftAt.current !== null && leftAt.current !== elapsed)) return;
    leftAt.current = elapsed;
    props.current.onLeave?.(reason, Math.min(90, Math.floor(elapsed)));
  };
  const say = (text: string, kind: Feedback['kind']) => setFeedback({ id: uid++, text, kind });
  const shout = (b: BannerModel) => setBanner({ id: uid++, ...b });

  useEffect(() => {
    const session = new GameSession({ mode: p.mode, seed: p.seed ?? dailySeed(p.dateKey), dict: p.dict, upgrades: p.upgrades, orders: p.mode !== 'daily' });
    const eng = new SoupEngine(canvasRef.current!, session, getSettings, p.ranked || !!p.earning);
    if (isPortraitTouch(props.current.vp)) eng.setView(PORTRAIT_BOWL_VIEW);
    engineRef.current = eng;
    let recording: ReturnType<typeof recordRun>;
    let video: RunVideo | undefined;
    eng.onFrame = (s) => {
      hud.update(s);
      if (s.status === 'playing') recording?.frame(s.paused);
      if (touchPreviewRef.current) drawTouchPreview(touchPreviewRef.current, eng);
    };
    const timers: number[] = [];

    const onEvent = (e: SessionEvent) => {
      soundForEvent(audio, e);
      const fb = feedbackFor(e);
      if (fb) say(fb.text, fb.kind);
      switch (e.type) {
        case 'word': {
          props.current.onScore?.(session.score, session.found.length);
          if (e.comboUp) setJolt((j) => j + 1);
          const cx = e.removed.reduce((s, b) => s + b.rx, 0) / e.removed.length;
          const cy = e.removed.reduce((s, b) => s + b.ry, 0) / e.removed.length;
          const pos = eng.toCanvasCss(cx, cy);
          setPopups((list) => [...list.slice(-5), { id: uid++, x: pos.x, y: pos.y, ...wordPopup(e.found, e.score) }]);
          const total = croutonsSoFar(session.score);
          const gain = total - croutonsSoFar(session.score - e.found.points);
          const to = jarRef.current?.getBoundingClientRect();
          if (gain > 0 && to) {
            // Pops up just above the word, kept clear of the screen edges, then drops into the counter.
            const bowl = canvasRef.current!.getBoundingClientRect();
            const x = Math.max(70, Math.min(window.innerWidth - 70, bowl.left + pos.x));
            const y = Math.max(60, bowl.top + pos.y - 52);
            setEarned((list) => [...list, { id: uid++, gain, total, x, y, dx: to.left + 8 - x, dy: to.top + to.height / 2 - y }]);
          } else if (gain > 0) setJar(total);
          const b = wordBanner(e.found, e.comboUp, e.comboLevel);
          if (b) shout(b);
          break;
        }
        case 'double':
          shout(DOUBLE_BANNER);
          break;
        case 'phase':
          shout(phaseBanner(e.index));
          break;
        case 'end':
          video = recording?.stop();
          setStage('over');
          setForfeit(false);
          setPauseWarning(false);
          shout(TIMES_UP_BANNER);
          timers.push(window.setTimeout(() => {
            const trace = eng.ranked && !rankInterrupted.current && !eng.ranked.overflow ? eng.ranked.events : undefined;
            props.current.onFinish(session.summary(), trace, video);
          }, RESULTS_DELAY_SECONDS * 1000));
          break;
      }
    };
    const off = session.on(onEvent);
    eng.start();
    audio.startAmbient();
    audio.setIntensity(0);
    audio.countdown(false);
    shout(READY_BANNER);
    timers.push(window.setTimeout(() => {
      session.start();
      recording = recordRun(eng.renderer.buffer);
      props.current.onStarted(session.summary());
      audio.countdown(true);
      audio.startMusic();
      setStage('playing');
      shout(COOK_BANNER);
    }, READY_SECONDS * 1000));

    const onVis = () => {
      if (props.current.versus) return; // a 1v1 clock keeps running
      if (document.hidden && session.status === 'playing') {
        if (eng.ranked) eng.ranked.cancel();
        if (eng.ranked && props.current.ranked) {
          rankInterrupted.current = true;
          setInterrupted(true);
          leave('hidden');
        }
        session.setPaused(true);
        recording?.frame(true);
        setPauseWarning(false);
        setPaused(true);
      }
    };
    const onClose = () => leave('closed');
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onClose);

    return () => {
      timers.forEach(clearTimeout);
      off();
      if (!video) recording?.stop(true);
      eng.stop();
      engineRef.current = null;
      audio.setIntensity(0); // the song itself carries on, into the results and the menu
      audio.stopAmbient();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onClose);
    };
  }, [p.mode, p.dateKey, p.dict, p.seed, p.ranked, p.earning, p.upgrades, hud]);

  // Heat level-up: the bowl gives a little jolt (restart the CSS animation without remounting the canvas).
  useEffect(() => {
    const el = wrapRef.current;
    if (!jolt || !el || getSettings().reducedMotion) return;
    el.classList.remove('jolt');
    void el.offsetWidth;
    el.classList.add('jolt');
  }, [jolt]);

  // Gameplay is drag-only. The keyboard can only pause and resume.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (p.versus) setForfeit((f) => !f && stage === 'playing');
      else if (paused) resume();
      else if (pauseWarning) setPauseWarning(false);
      else askPause();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useLayoutEffect(() => {
    engineRef.current?.setView(view);
    const c = canvasRef.current!.getBoundingClientRect();
    p.onLayout({
      bowl: { cx: c.left + c.width * (BOWL_CX - view.x) / view.size,
        cy: c.top + c.height * (BOWL_CY - view.y) / view.size, r: c.width * RIM_OUTER_RADIUS / view.size },
      scale: device,
      keepOut: [...rootRef.current!.querySelectorAll('[data-keep]')].map(rectOf),
    });
  });

  const pause = () => {
    const engine = engineRef.current;
    const s = engine?.session;
    if (!s || s.status !== 'playing') return;
    // A pause ends any drag in progress; the replay records that. Only the daily ranked run is voided.
    if (engine.ranked) engine.ranked.cancel();
    if (engine.ranked && p.ranked) {
      rankInterrupted.current = true;
      setInterrupted(true);
      leave('paused');
    }
    s.setPaused(true);
    setPauseWarning(false);
    setPaused(true);
  };
  /** Pausing costs a leaderboard bowl its place, so ask first. The clock keeps running and the bowl is covered. */
  const askPause = () => {
    if (p.ranked && !rankInterrupted.current) setPauseWarning(stage === 'playing');
    else pause();
  };
  const resume = () => {
    engineRef.current?.session.setPaused(false);
    setPaused(false);
  };
  const quit = () => {
    const s = engineRef.current?.session;
    if (!s) return;
    const started = s.status !== 'ready';
    leave('quit');
    s.abandon();
    p.onQuit(s.summary(), started);
  };

  const versusText = p.versus && (p.versus.left
    ? `${p.versus.name} left · You win`
    : `VS ${p.versus.name} · ${p.versus.score.toLocaleString()}`);
  const upgraded = !!p.upgrades && Object.values(p.upgrades).some((level) => level > 0);
  const unrankedStatus = upgraded ? 'Kitchen upgrades on' : p.earning ? null : 'Just for fun';
  const bowlStatus = versusText || (p.ranked && !interrupted ? 'Leaderboard bowl' : unrankedStatus);
  const paying = p.pays && !interrupted;
  const heat = snap.combo;
  const flames = Math.min(5, heat); // a Hot Pepper takes the number past five flames
  const showWord = snap.selecting && snap.word;
  const potentialText = potentialParts(snap.selecting, snap.potential, snap.status, snap.tier, snap.nextCombo, snap.goldLetters);
  const timeColor = snap.phase === 2 ? 'var(--broth-hi)' : snap.phase === 1 ? 'var(--pasta)' : 'var(--text)';
  const cooling = heat > 0 && snap.comboFrac < 0.34;

  return (
    <div className={`screen game ${landscape ? 'landscape' : ''}`} ref={rootRef}
      style={landscape ? undefined : { justifyContent: 'flex-start', paddingTop: top }}>
      <div className="corner left" data-keep>
        {p.versus ? (
          <button className="btn btn-icon" aria-label="Leave match" onClick={() => setForfeit(true)} disabled={stage !== 'playing'}>
            <Icon name="pause" />
          </button>
        ) : (
          <button className="btn btn-icon" aria-label="Pause" onClick={askPause} disabled={stage !== 'playing'}>
            <Icon name="pause" />
          </button>
        )}
      </div>
      <div className="corner right" data-keep>
        <button className="btn btn-icon" aria-label={settings.muted ? 'Unmute' : 'Mute'} onClick={() => updateSettings({ muted: !settings.muted })}>
          <Icon name={settings.muted ? 'mute' : 'sound'} />
        </button>
      </div>
      {bowlStatus && (
        <div className={`bowl-status ${p.versus ? 'versus' : ''}`} data-keep aria-live={p.versus ? 'polite' : undefined}>
          {bowlStatus}
        </div>
      )}

      {p.mode !== 'daily' && <OrderTicket order={snap.order} double={snap.double} shown={stage === 'playing' && !paused} style={ticketStyle} />}

      <div ref={wrapRef} className={`bowl-wrap ${settings.scanlines ? 'scan' : ''}`} style={{ width: css, height: css }}>
        <canvas
          ref={canvasRef}
          className="pixel"
          width={Math.round(view.size * device)}
          height={Math.round(view.size * device)}
          style={{ width: css, height: css }}
          aria-label="Soup bowl. Press a letter and drag across others to spell words."
        />
        {portraitTouch && <canvas ref={touchPreviewRef} className="pixel touch-preview"
          width={TOUCH_PREVIEW_SIZE} height={TOUCH_PREVIEW_SIZE} style={{ width: previewCss, height: previewCss }} aria-hidden="true" hidden />}
        <div className="popups">
          {popups.map((pp) => (
            <div key={pp.id} className={`pop ${pp.kind}`} style={{ left: pp.x, top: pp.y }} onAnimationEnd={() => setPopups((l) => l.filter((x) => x.id !== pp.id))}>
              {pp.text}
              {pp.sub && <small>{pp.sub}</small>}
            </div>
          ))}
        </div>
        {banner && (
          <div key={banner.id} className={`banner ${banner.big ? 'big' : ''} ${banner.stay ? 'stay' : ''} ${banner.top ? 'top' : ''}`} onAnimationEnd={() => !banner.stay && setBanner(null)}>
            {banner.text}
            {banner.sub && <small>{banner.sub}</small>}
          </div>
        )}
        {forfeit && stage === 'playing' && (
          <div className="cover">
            <div className="panel">
              <h2>LEAVE MATCH?</h2>
              <p>The clock keeps running. Leaving forfeits the match.</p>
              <button className="btn btn-primary" onClick={() => setForfeit(false)} autoFocus>
                <Icon name="play" /> Keep playing
              </button>
              <button className="btn" onClick={quit}>
                Forfeit
              </button>
            </div>
          </div>
        )}
        {pauseWarning && stage === 'playing' && (
          <div className="cover">
            <div className="panel" role="alertdialog" aria-labelledby="pause-title" aria-describedby="pause-text">
              <h2 id="pause-title">PAUSE?</h2>
              <p id="pause-text">The timer is still going! If you pause, this score won’t go on the leaderboard.</p>
              <button className="btn btn-primary" onClick={() => setPauseWarning(false)} autoFocus>
                <Icon name="play" /> Keep playing
              </button>
              <button className="btn" onClick={pause}>
                Pause anyway
              </button>
            </div>
          </div>
        )}
        {paused && (
          <div className="cover">
            <div className="panel">
              <h2>PAUSED</h2>
              {p.ranked && interrupted && <p>The game stopped, so this score won’t go on the leaderboard or earn points. You can still finish for fun!</p>}
              <button className="btn btn-primary" onClick={resume} autoFocus>
                <Icon name="play" /> Resume
              </button>
              <button className="btn" onClick={quit}>
                {p.mode === 'daily' ? 'End game' : 'Quit to menu'}
              </button>
            </div>
          </div>
        )}
      </div>

      {paying && earned.map((c) => (
        <div key={c.id} className="crouton-earned" aria-hidden="true" style={{ left: c.x, top: c.y, '--dx': `${c.dx}px`, '--dy': `${c.dy}px` } as CSSProperties}
          onAnimationEnd={() => {
            audio.crunch(c.total);
            setJar((n) => Math.max(n, c.total));
            setEarned((list) => list.filter((o) => o.id !== c.id));
          }}>
          <PixelArt name="crouton" scale={3} /> +{c.gain}
        </div>
      ))}

      <div className={`panel hudbar heat${flames} ${snap.double ? 'doubled' : ''}`} style={{ width: panelW, marginTop: landscape ? 0 : Math.round(css * HUD_GAP_RATIO) }} data-keep>
        <div className="cell">
          <div className="label">Score</div>
          <div className="val">{snap.score.toLocaleString()}</div>
          {paying && (
            <div className="hud-croutons" ref={jarRef} role="img" aria-label={`${jar} croutons earned`}>
              <span key={jar} className={jar ? 'bump' : ''}><CroutonCount size="sm">{jar.toLocaleString()}</CroutonCount></span>
              <span className="crouton-progress"><b style={{ width: `${(snap.score % CROUTON_POINTS) / CROUTON_POINTS * 100}%` }} /></span>
            </div>
          )}
        </div>
        <div className={`cell time ${snap.seconds <= 10 && stage === 'playing' ? 'low' : ''}`}>
          <div className="label">Time</div>
          <div className="val" style={{ color: timeColor }} role="timer" aria-label={`${snap.seconds} seconds left`}>
            {fmtTime(snap.seconds)}
          </div>
        </div>
        <div className="cell heatbox" aria-label={`Heat multiplier ${comboMultiplier(heat).toFixed(1)}`}>
          <div className="label">
            <Icon name="flame" size={2} /> Heat
          </div>
          <div key={heat} className={`heat-mult l${flames} ${heat > 0 && !settings.reducedMotion ? 'bump' : ''}`}>
            ×{comboMultiplier(heat).toFixed(1)}
          </div>
          <div className="heat">
            {[1, 2, 3, 4, 5].map((i) => (
              <i key={i} className={`${i <= flames ? `on l${i}` : ''} ${i === flames && cooling ? 'warn' : ''}`} />
            ))}
          </div>
          <div className="drain">
            <b style={{ width: `${snap.comboFrac * 100}%` }} />
          </div>
        </div>
      </div>

      <div className="below" style={{ width: panelW }} data-keep>
        {/* While dragging: the word and its points. Otherwise: the last result, right under the HUD. */}
        {showWord ? (
          <>
            <div className={`word ${snap.status === 'valid' ? 'valid' : snap.status === 'duplicate' ? 'dup' : ''}`} aria-live="polite">
              {snap.word}
            </div>
            <div className="potential">
              {potentialText && (
                <>
                  <b>{potentialText[0]}</b>
                  {potentialText.slice(1).map((t) => ` · ${t}`)}
                </>
              )}
            </div>
          </>
        ) : feedback ? (
          <div className={`feedback big ${feedback.kind}`} key={feedback.id} role="status">
            {feedback.text}
          </div>
        ) : stage === 'playing' && snap.served === 0 ? (
          <div className="label hint">{HINT_TEXT}</div>
        ) : null}
      </div>
    </div>
  );
}
