import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { audio } from '../audio/audio';
import type { Dictionary } from '../game/dictionary';
import { dailySeed } from '../game/daily';
import { HUD_GAP_RATIO, SoupEngine, fitGameBowl, rarityName } from '../game/engine';
import {
  BOWL_CX, BOWL_CY, BUFFER_SIZE, COMBO_MESSAGES, COMBO_WINDOW_SECONDS, PHASES, RIM_OUTER_RADIUS, comboMultiplier,
} from '../game/rules';
import { GameSession, type RunSummary, type SessionEvent, type WordStatus } from '../game/session';
import { getSettings, updateSettings, useSettings } from '../store/settings';
import type { Viewport } from './hooks';
import { Icon } from './Icon';
import type { SceneLayout } from './Kitchen';
import { rectOf } from './TitleScreen';

interface HudSnap {
  score: number;
  seconds: number;
  combo: number;
  comboFrac: number;
  word: string;
  status: WordStatus;
  tier: number;
  potential: number;
  nextCombo: number;
  selecting: boolean;
  phase: number;
  served: number;
}

class HudStore {
  private snap: HudSnap = {
    score: 0, seconds: 90, combo: 0, comboFrac: 0, word: '', status: 'none', tier: -1, potential: 0, nextCombo: 1,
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
      comboFrac: Math.round((s.comboTimer / COMBO_WINDOW_SECONDS) * 30) / 30,
      word: s.currentWord,
      status,
      tier: status === 'valid' ? this.dict.tier(s.currentWord) : -1,
      potential: s.potentialBase(),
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
interface Banner { id: number; text: string; sub?: string; big?: boolean; stay?: boolean; top?: boolean }
interface Feedback { id: number; text: string; kind: 'bad' | 'good' | 'gold' | 'info' }

interface Props {
  vp: Viewport;
  mode: 'daily' | 'practice';
  dateKey: string;
  dict: Dictionary;
  onStarted: (empty: RunSummary) => void;
  onFinish: (summary: RunSummary) => void;
  onQuit: (summary: RunSummary, started: boolean) => void;
  onLayout: (l: SceneLayout) => void;
}

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
/** Height of everything under the bowl: gap, HUD bar, word line and padding. */
export const GAME_BOTTOM_BLOCK = 200;
let uid = 1;

export function GameScreen(p: Props) {
  const settings = useSettings();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<SoupEngine | null>(null);
  const hud = useMemo(() => new HudStore(p.dict), [p.dict]);
  const snap = useSyncExternalStore(hud.subscribe, hud.get);
  const [stage, setStage] = useState<'ready' | 'playing' | 'over'>('ready');
  const [paused, setPaused] = useState(false);
  const [popups, setPopups] = useState<Popup[]>([]);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [jolt, setJolt] = useState(0); // bumps on every heat level-up
  const props = useRef(p);
  props.current = p;

  const { device, css } = fitGameBowl(p.vp.w, p.vp.h, p.vp.dpr, GAME_BOTTOM_BLOCK);
  const panelW = Math.min(Math.max(css * 0.9, 420), p.vp.w - 16, 600);

  const say = (text: string, kind: Feedback['kind']) => setFeedback({ id: uid++, text, kind });
  const shout = (text: string, sub?: string, big?: boolean, top?: boolean) => setBanner({ id: uid++, text, sub, big, top });

  useEffect(() => {
    const session = new GameSession({ mode: p.mode, seed: dailySeed(p.dateKey), dict: p.dict });
    const eng = new SoupEngine(canvasRef.current!, session, getSettings);
    engineRef.current = eng;
    eng.onFrame = (s) => hud.update(s);
    const timers: number[] = [];

    const onEvent = (e: SessionEvent) => {
      switch (e.type) {
        case 'select':
          audio.select(e.index);
          break;
        case 'deselect':
          audio.deselect();
          break;
        case 'word': {
          const { found, score } = e;
          audio.word(found.word.length);
          if (found.golden) audio.golden();
          else if (found.tier >= 2) audio.rare();
          if (e.comboUp) {
            audio.combo(e.comboLevel);
            setJolt((j) => j + 1);
          }
          const cx = e.removed.reduce((s, b) => s + b.rx, 0) / e.removed.length;
          const cy = e.removed.reduce((s, b) => s + b.ry, 0) / e.removed.length;
          const pos = eng.toCanvasCss(cx, cy);
          const tags = [
            found.tier > 0 ? rarityName(found.tier) : '',
            score.comboMult > 1 ? `HEAT ×${score.comboMult.toFixed(1)}` : '',
          ].filter(Boolean).join(' ');
          setPopups((list) => [...list.slice(-5), { id: uid++, x: pos.x, y: pos.y, text: `+${found.points}`, sub: tags || undefined, kind: found.golden || found.tier >= 2 ? 'gold' : 'good' }]);
          if (found.golden) shout('GOLDEN WORD!', `+1000 · ${found.word.toUpperCase()}`, true);
          else if (e.comboUp && COMBO_MESSAGES[e.comboLevel]) shout(COMBO_MESSAGES[e.comboLevel], `HEAT ×${comboMultiplier(e.comboLevel).toFixed(1)}`, false, true);
          say(found.golden ? 'GOLDEN WORD!' : `${found.word.toUpperCase()} +${found.points}`, found.golden || found.tier >= 2 ? 'gold' : 'good');
          break;
        }
        case 'reject':
          if (e.reason === 'short') {
            audio.short();
            say('TOO SHORT', 'info');
          } else {
            audio.reject();
            const msg = e.reason === 'invalid' ? 'NOT IN THE COOKBOOK' : 'ALREADY SERVED';
            say(e.comboLost ? `${msg} · HEAT LOST` : msg, 'bad');
          }
          break;
        case 'combo-expired':
          say('THE HEAT COOLED OFF', 'info');
          break;
        case 'phase':
          audio.phase(e.index);
          audio.setIntensity(e.index);
          shout(`${PHASES[e.index].name}!`, e.index === 2 ? 'Hold on to your spoon' : 'The soup is heating up', false, true);
          break;
        case 'end':
          audio.timeUp();
          audio.stopMusic();
          setStage('over');
          setBanner({ id: uid++, text: "TIME'S UP!", big: true, stay: true });
          timers.push(window.setTimeout(() => props.current.onFinish(session.summary()), 1900));
          break;
      }
    };
    const off = session.on(onEvent);
    eng.start();
    audio.startAmbient();
    audio.setIntensity(0);
    audio.countdown(false);
    setBanner({ id: uid++, text: 'READY…', big: true, stay: true });
    timers.push(window.setTimeout(() => {
      session.start();
      props.current.onStarted(session.summary());
      audio.countdown(true);
      audio.startMusic();
      setStage('playing');
      setBanner({ id: uid++, text: 'COOK!', big: true });
    }, 1300));

    const onVis = () => {
      if (document.hidden && session.status === 'playing') {
        session.setPaused(true);
        setPaused(true);
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      timers.forEach(clearTimeout);
      off();
      eng.stop();
      engineRef.current = null;
      audio.stopMusic();
      audio.stopAmbient();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [p.mode, p.dateKey, p.dict, hud]);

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
      if (paused) resume();
      else pause();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useLayoutEffect(() => {
    const c = canvasRef.current!.getBoundingClientRect();
    p.onLayout({
      bowl: { cx: c.left + (c.width * BOWL_CX) / BUFFER_SIZE, cy: c.top + (c.height * BOWL_CY) / BUFFER_SIZE, r: (c.width * RIM_OUTER_RADIUS) / BUFFER_SIZE },
      scale: device,
      keepOut: [...rootRef.current!.querySelectorAll('[data-keep]')].map(rectOf),
    });
  });

  const pause = () => {
    const s = engineRef.current?.session;
    if (!s || s.status !== 'playing') return;
    s.setPaused(true);
    setPaused(true);
  };
  const resume = () => {
    engineRef.current?.session.setPaused(false);
    setPaused(false);
  };
  const quit = () => {
    const s = engineRef.current?.session;
    if (!s) return;
    const started = s.status !== 'ready';
    s.abandon();
    p.onQuit(s.summary(), started);
  };

  const heat = snap.combo;
  const showWord = snap.selecting && snap.word;
  const potentialText = (() => {
    if (!snap.selecting || snap.potential <= 0) return null;
    const parts = [`+${snap.potential}`];
    if (snap.status === 'valid') {
      if (snap.tier > 0) parts.push(rarityName(snap.tier));
      if (snap.nextCombo > 1) parts.push(`HEAT ×${comboMultiplier(snap.nextCombo).toFixed(1)}`);
    }
    return parts;
  })();
  const timeColor = snap.phase === 2 ? 'var(--broth-hi)' : snap.phase === 1 ? 'var(--pasta)' : 'var(--text)';
  const cooling = heat > 0 && snap.comboFrac < 0.34;

  return (
    <div className="screen game" ref={rootRef}>
      <div className="corner left" data-keep>
        <button className="btn btn-icon" aria-label="Pause" onClick={pause} disabled={stage !== 'playing'}>
          <Icon name="pause" />
        </button>
      </div>
      <div className="corner right" data-keep>
        <button className="btn btn-icon" aria-label={settings.muted ? 'Unmute' : 'Mute'} onClick={() => updateSettings({ muted: !settings.muted })}>
          <Icon name={settings.muted ? 'mute' : 'sound'} />
        </button>
      </div>

      <div ref={wrapRef} className={`bowl-wrap ${settings.scanlines ? 'scan' : ''}`} style={{ width: css, height: css }}>
        <canvas
          ref={canvasRef}
          className="pixel"
          width={Math.round(BUFFER_SIZE * device)}
          height={Math.round(BUFFER_SIZE * device)}
          style={{ width: css, height: css }}
          aria-label="Soup bowl. Press a letter and drag across others to spell words."
        />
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
        {paused && (
          <div className="cover">
            <div className="panel">
              <h2>PAUSED</h2>
              <button className="btn btn-primary" onClick={resume} autoFocus>
                <Icon name="play" /> Resume
              </button>
              <button className="btn" onClick={quit}>
                {p.mode === 'daily' ? 'End game (score counts)' : 'Quit to menu'}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className={`panel hudbar heat${heat}`} style={{ width: panelW, marginTop: Math.round(css * HUD_GAP_RATIO) }} data-keep>
        <div className="cell">
          <div className="label">Score</div>
          <div className="val">{snap.score.toLocaleString()}</div>
        </div>
        <div className={`cell time ${snap.seconds <= 10 && stage === 'playing' ? 'low' : ''}`}>
          <div className="label">Time</div>
          <div className="val" style={{ color: timeColor }} role="timer" aria-label={`${snap.seconds} seconds left`}>
            {fmtTime(snap.seconds)}
          </div>
        </div>
        <div className="cell heatbox" aria-label={`Heat multiplier ${comboMultiplier(heat).toFixed(1)}, level ${heat} of 5`}>
          <div className="label">
            <Icon name="flame" size={2} /> Heat
          </div>
          <div key={heat} className={`heat-mult l${heat} ${heat > 0 && !settings.reducedMotion ? 'bump' : ''}`}>
            ×{comboMultiplier(heat).toFixed(1)}
          </div>
          <div className="heat">
            {[1, 2, 3, 4, 5].map((i) => (
              <i key={i} className={`${i <= heat ? `on l${i}` : ''} ${i === heat && cooling ? 'warn' : ''}`} />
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
          <div className="label hint">Press a letter and drag across others</div>
        ) : null}
      </div>
    </div>
  );
}
