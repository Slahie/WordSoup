import { useCallback, useEffect, useRef, useState } from 'react';
import { chefRank } from '../game/chef';
import type { ReplayEvent } from '../game/ranked';
import { ApiError, preserveResult, sendPending, type BowlResult, type BowlTicket } from '../online/client';
import { noteResult } from '../online/me';
import { Loader } from './Loader';
import { PlacementLadder, usePlacement, type Placement } from './PlacementLadder';

type Claim =
  | { state: 'none' }
  | { state: 'verifying' }
  | { state: 'done'; result: BowlResult }
  | { state: 'error'; message: string; retry: boolean };

/** Has the server check and count a finished bowl, then finds the player's new place on today's board. */
export function useBowlClaim(ticket: BowlTicket | Promise<BowlTicket | null> | null | undefined, events?: ReplayEvent[], speedrun = false) {
  const [claim, setClaim] = useState<Claim>({ state: ticket && events ? 'verifying' : 'none' });
  const busy = useRef(false);
  const run = useCallback(async () => {
    if (!ticket || !events || busy.current) return;
    busy.current = true;
    setClaim({ state: 'verifying' });
    try {
      const t = await ticket;
      if (!t?.id) { setClaim({ state: 'none' }); return; }
      preserveResult(t, events);
      const result = await sendPending(t.id);
      noteResult(result);
      setClaim({ state: 'done', result });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      setClaim({
        state: 'error',
        message: code === 'replay' ? 'This game couldn’t be verified, so it doesn’t count.'
          : error instanceof ApiError ? error.message : 'Connection interrupted. Your game is saved for retry.',
        retry: !['replay', 'closed', 'ticket', 'pending'].includes(code),
      });
    } finally { busy.current = false; }
  }, [ticket, events]);
  useEffect(() => { void run(); }, [run]);
  // Back online after a dropped connection: try again without a tap.
  const retryable = claim.state === 'error' && claim.retry;
  useEffect(() => {
    if (!retryable) return;
    const again = () => { void run(); };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [retryable, run]);
  const placement = usePlacement(speedrun ? 'speed' : 'daily', claim.state === 'done');
  return { claim, retry: run, placement, settled: claim.state !== 'verifying' && (claim.state !== 'done' || placement.done) };
}

export function ChefProgress({ points }: { points: number }) {
  const rank = chefRank(points);
  return (
    <div className="chef-progress">
      <div className="chef-progress-head">
        <span className="chef-title">{rank.title}</span>
        <span>{points.toLocaleString()} pts</span>
      </div>
      <div className="chef-bar" role="progressbar" aria-label={rank.next ? `Progress to ${rank.next.title}` : 'Top rank reached'}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(rank.progress * 100)}>
        <b style={{ width: `${rank.progress * 100}%` }} />
      </div>
      <small>{rank.next ? `${(rank.next.min - points).toLocaleString()} to ${rank.next.title}` : 'Top of the kitchen'}</small>
    </div>
  );
}

/** What a finished bowl added, and today's leaderboard around the player. Speedruns are ranked by time, so they add no points. */
export function PointsPanel({ claim, retry, placement, speedrun = false, idle, onLeaderboard }: {
  claim: Claim; retry: () => Promise<void>; placement: Placement; speedrun?: boolean;
  /** Said instead when there is nothing to count. */
  idle?: string;
  onLeaderboard?: () => void;
}) {
  if (claim.state === 'none' && !idle) return null;
  const result = claim.state === 'done' ? claim.result : null;
  return (
    <div className={`panel rank ${result?.newBest ? 'rank-earned' : ''}`} aria-live="polite">
      <div className="label">{speedrun ? 'Fastest today' : 'Today’s ranking'}</div>
      {claim.state === 'none' && <p>{idle}</p>}
      {claim.state === 'verifying' && <Loader label={speedrun ? 'Checking your run…' : 'Checking your score…'} />}
      {result && !speedrun && (
        <div className="award">
          <div className="award-gain">+{result.points.toLocaleString()}<small>points</small></div>
          {result.multiplier > 1 && <p className="award-streak">×{result.multiplier.toFixed(1)} streak bonus</p>}
        </div>
      )}
      {result && <PlacementLadder label={speedrun ? 'Today’s fastest runs around you' : 'Today’s leaderboard around you'} view={placement.view} times={speedrun} />}
      {result && !speedrun && (
        <dl className="totals">
          <div><dt>Today</dt><dd>{result.today.toLocaleString()}</dd></div>
          <div><dt>Lifetime</dt><dd>{result.lifetime.toLocaleString()}</dd></div>
        </dl>
      )}
      {claim.state === 'error' && <>
        <p>{claim.message}</p>
        {claim.retry && <button className="btn" onClick={() => { void retry(); }}>Try again</button>}
      </>}
      {onLeaderboard && <button className="btn" onClick={onLeaderboard}>Leaderboard</button>}
    </div>
  );
}
