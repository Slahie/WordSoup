import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { audio } from '../audio/audio';
import { NO_UPGRADES, UPGRADES, priceOf, type UpgradeId, type Upgrades } from '../game/upgrades';
import { ApiError, buyUpgrade, onlineEnabled, type KitchenState } from '../online/client';
import { noteKitchen, refreshMe, useMe } from '../online/me';
import { useSettings } from '../store/settings';
import { Icon } from './Icon';
import { Loader, Spinner } from './Loader';
import { PixelArt, type ArtName } from './PixelArt';

// Croutons, the kitchen shop and the moments that reward them. The pacing follows what makes
// reward screens satisfying (a beat of anticipation, rewards revealed one at a time, each landing
// with a sound and a bump, a big number to finish) but stays short and can be tapped through.

/**
 * A crouton with a count beside it, the digits exactly as tall as the bread.
 * lg is the kitchen's balance, md the jar on the results screen, sm a price or the count during a game.
 */
export function CroutonCount({ size, children }: { size: 'lg' | 'md' | 'sm'; children: ReactNode }) {
  return (
    <span className={`crouton-count ${size}`}>
      <PixelArt name={size === 'lg' ? 'crouton' : 'croutonSmall'} scale={size === 'md' ? 3 : 2} />
      <b>{children}</b>
    </span>
  );
}

/** A number that rolls to its new value, ticking as it goes. */
export function RollingNumber({ value, quiet = false }: { value: number; quiet?: boolean }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const reduced = useSettings().reducedMotion;
  useEffect(() => {
    const start = from.current;
    if (start === value || reduced) { from.current = value; setShown(value); return; }
    const t0 = performance.now(), dur = Math.min(700, 120 + Math.abs(value - start) * 40);
    let raf = 0, last = start;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / dur);
      const v = Math.round(start + (value - start) * (1 - Math.pow(1 - k, 3)));
      if (v !== last && !quiet) audio.tick();
      last = v;
      setShown(v);
      from.current = v;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced, quiet]);
  return <>{shown.toLocaleString()}</>;
}

export function canAffordUpgrade(kitchen: KitchenState | undefined): boolean {
  if (!kitchen) return false;
  return UPGRADES.some((u) => priceOf(u.id, kitchen.levels[u.id]) <= kitchen.croutons);
}

const MAX_FLYING = 10;

/**
 * Results-screen reward: the bowl wobbles, croutons pop out one by one and drop into the jar
 * (each with a crunch and a bump of the counter), then the total lands. Tap to skip.
 */
export function CroutonReward({ croutons, balance, fresh, onKitchen }: {
  croutons: number; balance: number; fresh: boolean; onKitchen: () => void;
}) {
  const reduced = useSettings().reducedMotion;
  const me = useMe();
  const flying = Math.min(croutons, MAX_FLYING);
  // 'wait' holds the show until the panel is on screen, so nobody misses it below the fold.
  const [stage, setStage] = useState<'wait' | 'shake' | 'pour' | 'done'>(fresh && !reduced ? 'wait' : 'done');
  const [landed, setLanded] = useState(fresh && !reduced ? 0 : flying);
  const [path, setPath] = useState<{ dx: number; dy: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const fromRef = useRef<HTMLDivElement>(null);
  const jarRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const a = fromRef.current?.getBoundingClientRect(), b = jarRef.current?.getBoundingClientRect();
    if (a && b) setPath({ dx: b.left + b.width / 2 - (a.left + a.width / 2), dy: b.top + b.height / 2 - (a.top + a.height / 2) });
  }, []);
  useEffect(() => {
    if (stage !== 'wait' || !rootRef.current) return;
    const seen = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setStage('shake'); }, { threshold: 0.6 });
    seen.observe(rootRef.current);
    return () => seen.disconnect();
  }, [stage]);
  useEffect(() => {
    if (stage !== 'shake') return;
    const id = window.setTimeout(() => setStage('pour'), 520);
    return () => clearTimeout(id);
  }, [stage]);
  useEffect(() => {
    if (stage === 'pour' && landed >= flying) {
      const id = window.setTimeout(() => { setStage('done'); audio.reveal(); }, 120);
      return () => clearTimeout(id);
    }
  }, [stage, landed, flying]);

  const done = stage === 'done';
  const counted = done ? balance : balance - croutons + Math.round((croutons * landed) / flying);
  const ready = canAffordUpgrade(me?.kitchen ?? { croutons: balance, earned: balance, levels: { ...NO_UPGRADES } });
  const skip = () => { if (!done) { setLanded(flying); setStage('done'); } };

  return (
    <div className={`panel crouton-reward stage-${stage}`} ref={rootRef} onClick={skip} aria-live="polite">
      <div className="label">Croutons earned</div>
      <div className="crouton-stage">
        <div className="crouton-source" ref={fromRef} aria-hidden="true"><PixelArt name="bowl" scale={3} /></div>
        {stage === 'pour' && path && Array.from({ length: flying }, (_, i) => (
          <span key={i} className="crouton-fly" aria-hidden="true"
            style={{ '--dx': `${path.dx}px`, '--dy': `${path.dy}px`, '--sx': `${(i % 2 ? 1 : -1) * (14 + (i * 23) % 40)}px`,
              animationDelay: `${i * 0.11}s` } as CSSProperties}
            onAnimationEnd={() => { audio.crunch(i); setLanded((n) => n + 1); }}>
            <PixelArt name="croutonSmall" scale={3} />
          </span>
        ))}
        {done && <div className="crouton-gain">+{croutons.toLocaleString()}</div>}
        <span className={`crouton-jar ${landed && !done ? 'bump' : ''}`} key={landed} ref={jarRef}>
          <CroutonCount size="md">{counted.toLocaleString()}</CroutonCount>
        </span>
      </div>
      <button className={`btn ${ready ? 'btn-primary upgrade-ready' : ''}`} onClick={(e) => { e.stopPropagation(); skip(); audio.click(); onKitchen(); }}>
        {ready && <span className="ready-badge" aria-hidden="true"><Icon name="up" size={2} /></span>}
        {ready ? 'Upgrade my kitchen' : 'My kitchen'}
      </button>
    </div>
  );
}

const ART_FOR: Record<UpgradeId, ArtName> = { golden: 'goldenLetter', simmer: 'flame', stove: 'stove', salt: 'salt', pepper: 'pepper' };

/** The upgrade shop. */
export function KitchenDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const me = useMe();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<UpgradeId | null>(null);
  const [status, setStatus] = useState('');
  const [leveled, setLeveled] = useState<{ id: UpgradeId; n: number } | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    void refreshMe(true).finally(() => setLoaded(true));
    return () => { dialog?.close(); };
  }, []);

  const kitchen = me?.kitchen;
  const levels: Upgrades = kitchen?.levels ?? { ...NO_UPGRADES };
  const croutons = kitchen?.croutons ?? 0;

  async function buy(id: UpgradeId) {
    setBusy(id);
    setStatus('');
    try {
      const next = await buyUpgrade(id);
      noteKitchen(next);
      setLeveled((prev) => ({ id, n: (prev?.n ?? 0) + 1 }));
      audio.levelUp();
    } catch (error) {
      setStatus(error instanceof ApiError ? error.message : 'Upgrades are unavailable right now. Try again soon.');
    } finally { setBusy(null); }
  }

  return (
    <dialog ref={ref} className="panel online-dialog kitchen-dialog" aria-labelledby="kitchen-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="online-head">
        <h2 id="kitchen-title">My Kitchen</h2>
        <button type="button" className="btn close-btn" onClick={onClose}>Close</button>
      </header>
      {onlineEnabled && !loaded && !kitchen ? <Loader label="Opening the kitchen…" /> : <>
      <div className="kitchen-balance" aria-live="polite">
        <CroutonCount size="lg"><RollingNumber value={croutons} quiet /></CroutonCount>
        <span>{croutons === 1 ? 'crouton' : 'croutons'}</span>
      </div>
      <p className="kitchen-intro">
        {!onlineEnabled ? 'Upgrades need an internet connection.'
          : kitchen ? 'Upgrades help in every game after your Daily Bowl.'
          : 'Play a game to earn croutons.'}
      </p>
      {status && <p className="dialog-status" role="status">{status}</p>}
      <ul className="upgrade-list">
        {UPGRADES.map((u) => {
          const level = levels[u.id];
          const price = priceOf(u.id, level);
          const short = price - croutons;
          const pop = leveled?.id === u.id;
          return (
            <li key={pop ? `${u.id}-${leveled.n}` : u.id} className={`upgrade-card ${pop ? 'leveled' : ''}`}>
              {pop && <span className="level-rays" aria-hidden="true" />}
              {pop && Array.from({ length: 8 }, (_, i) => (
                <span key={i} className="sparkle" aria-hidden="true" style={{ '--a': `${i * 45}deg` } as CSSProperties} />
              ))}
              <div className="upgrade-icon" aria-hidden="true"><PixelArt name={ART_FOR[u.id]} scale={3} /></div>
              <div className="upgrade-body">
                <h3>{u.name} <span className="level-tag">Level {level.toLocaleString()}</span></h3>
                <p>{u.blurb}</p>
                <p className="upgrade-step">
                  {u.effect(level)} <Icon name="play" size={1.5} /><span className="sr-only">next level:</span> <b>{u.effect(level + 1)}</b>
                </p>
              </div>
              <button className={`btn ${short <= 0 && kitchen ? 'btn-primary' : ''} buy-btn`} disabled={!kitchen || short > 0 || busy !== null}
                onClick={() => { void buy(u.id); }}>
                <span className="buy-line">{busy === u.id ? <><Spinner /> Cooking…</> : <>Upgrade <CroutonCount size="sm">{price.toLocaleString()}</CroutonCount></>}</span>
                {kitchen && short > 0 && <small>Need {short.toLocaleString()} more</small>}
                {/* Fills as croutons come in, so the next level is always in sight. */}
                {kitchen && short > 0 && <span className="buy-progress" aria-hidden="true"><i style={{ width: `${croutons / price * 100}%` }} /></span>}
              </button>
            </li>
          );
        })}
      </ul>
      </>}
    </dialog>
  );
}
