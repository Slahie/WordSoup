import { useEffect, useState } from 'react';
import { currentSession, getAround, type Around } from '../online/client';

const displayName = (name: string) => (name.startsWith('guest_') ? `Guest ${name.slice(-7).toUpperCase()}` : name);

export interface Placement { view: Around | null; done: boolean }

/** Loads the leaderboard around the player once `on` (their result has been counted). */
export function usePlacement(period: 'daily' | 'points', on: boolean): Placement {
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
export function PlacementLadder({ period, view, known }: {
  period: 'daily' | 'points';
  view: Around | null;
  /** Placing already returned by the server, for when the neighbourhood can't be loaded. */
  known?: { place: number; players: number };
}) {
  const [shown, setShown] = useState(false);

  // Slide the marker in from the bottom of the field once mounted.
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const place = view?.place ?? known?.place;
  const players = view?.players ?? known?.players;
  if (!place || !players) return null;
  const at = players > 1 ? (place - 1) / (players - 1) : 0;
  const top = Math.max(1, Math.ceil((place * 100) / players));

  const rows = view?.rows ?? [];
  return (
    <div className="ladder">
      <div className="ladder-head">
        <span className="ladder-place">#{place.toLocaleString()}</span>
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
        <ol className="ladder-rows" aria-label={period === 'daily' ? 'Today’s leaderboard around you' : 'Lifetime leaderboard around you'}>
          {rows.map((row, i) => (
            <li key={row.pos} className={`${row.me ? 'me' : ''} ${i > 0 && row.pos > rows[i - 1].pos + 1 ? 'gap' : ''}`}>
              <span className={`ladder-rank ${row.rank <= 3 ? `m${row.rank}` : ''}`}>{row.rank}</span>
              <span className="ladder-name">
                {row.me ? 'You' : displayName(row.username)}
              </span>
              <span className="ladder-value">{row.value.toLocaleString()}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
