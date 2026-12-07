import { useEffect, useState } from 'react';

// The one loading symbol: a ring of eight pixels that turns a notch at a time. index.html holds a copy for the first load.
const DOTS = [[3, 0], [5, 1], [6, 3], [5, 5], [3, 6], [1, 5], [0, 3], [1, 1]];

/** `size` is the drawn width in CSS pixels; by default it matches a line of button text. */
export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <svg className="spinner" width={size} height={size} viewBox="0 0 7 7" aria-hidden="true">
      {DOTS.map(([x, y], i) => <rect key={i} x={x} y={y} width={1} height={1} opacity={(i + 1) / DOTS.length} />)}
    </svg>
  );
}

/** Fills the space where something is on its way. */
export function Loader({ label }: { label: string }) {
  return (
    <div className="loader" role="status">
      <Spinner size={56} />
      <p>{label}</p>
    </div>
  );
}

/** Stands in for a dialog whose code is still downloading. */
export function DialogLoader() {
  return <div className="dialog-loader"><div className="panel"><Loader label="Loading…" /></div></div>;
}

const MIN_WAIT = 1200;
const MAX_WAIT = 8000;

/**
 * Holds a results screen behind a loader until everything on it is ready, so it appears in one piece.
 * Waits at least a beat, so the reveal never flickers, and gives up on a slow connection.
 */
export function useReveal(ready: boolean, hold: boolean): boolean {
  const [waited, setWaited] = useState(hold ? 0 : MAX_WAIT);
  const [open, setOpen] = useState(!hold);
  useEffect(() => {
    if (!hold) return;
    const timers = [MIN_WAIT, MAX_WAIT].map((ms) => window.setTimeout(() => setWaited(ms), ms));
    return () => timers.forEach(clearTimeout);
  }, [hold]);
  useEffect(() => {
    if (waited >= MAX_WAIT || (ready && waited >= MIN_WAIT)) setOpen(true);
  }, [ready, waited]);
  return open;
}
