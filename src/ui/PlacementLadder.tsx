import { useEffect, useState } from 'react';
import { fmtRun } from '../game/speedrun';
import { currentSession, getAround, type Around, type Period } from '../online/client';

export const displayName = (name: string) => (name.startsWith('guest_') ? `Guest ${name.slice(-7).toUpperCase()}` : name);

export interface Placement { view: Around | null; done: boolean }

/** Loads the leaderboard around the player once `on` (their result has been counted). */
export function usePlacement(period: Period, on: boolean): Placement {
  const [state, setState] = useState<Placement>({ view: null, done: false });
  useEffect(() => {
    if (!on) return;
    let active = true;
    (async () => {
      const session = await currentSession();
      return session ? getAround(session, period) : null;
    })().catch(() => null).then((view) => { if (active) setState({ view, done: true }); });
    return () => { active = false; };
  }, [period, on]);
  return state;
}

/**
 * Where you placed, at a glance: a track from #1 to last place with your marker on it,
 * and a mini leaderboard of the top three and the players just around you.
 */
export function PlacementLadder({ label, view, times = false }: {
  /** Names the board for screen readers. */
  label: string;
  view: Around | null;
  /** The board's values are run times. */
  times?: boolean;
}) {
  const [shown, setShown] = useState(false);

  // Slide the marker in from the bottom of the field once mounted.
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  if (!view) return null;
  const { place, players, rows } = view;
  const at = players > 1 ? (place - 1) / (players - 1) : 0;
  const top = Math.max(1, Math.ceil((place * 100) / players));

  return (
    <div className="ladder">
      <div className="ladder-head">
        <span className="ladder-place">#{place.toLocaleString()}</span>
        <span className="sr-only">of {players.toLocaleString()}</span>
        {players >= 5 && <span className="ladder-top">Top {top}%</span>}
      </div>

      <div className="ladder-track" aria-hidden="true">
        <span className="ladder-end">#1</span>
        <div className="ladder-rail">
          <i className="ladder-fill" style={{ width: `${(shown ? 1 - at : 0) * 100}%` }} />
          <b className="ladder-you" style={{ left: `${(shown ? at : 1) * 100}%` }}>YOU</b>
        </div>
        <span className="ladder-end">#{players.toLocaleString()}</span>
      </div>

      {rows.length > 0 && (
        <ol className="ladder-rows" aria-label={label}>
          {rows.map((row, i) => (
            <li key={row.pos} className={`${row.me ? 'me' : ''} ${i > 0 && row.pos > rows[i - 1].pos + 1 ? 'gap' : ''}`}>
              <span className={`ladder-rank ${row.rank <= 3 ? `m${row.rank}` : ''}`}>{row.rank}</span>
              <span className="ladder-name">
                {row.me ? 'You' : displayName(row.username)}
              </span>
              <span className="ladder-value">{times ? fmtRun(row.value) : row.value.toLocaleString()}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
