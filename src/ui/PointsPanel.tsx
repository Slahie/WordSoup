import { useCallback, useEffect, useRef, useState } from 'react';
import { chefRank } from '../game/chef';
import type { ReplayEvent } from '../game/ranked';
import { ApiError, finishBonus, type Award, type BonusTicket } from '../online/client';
import { noteLifetime } from '../online/me';
import { Loader } from './Loader';
import { PlacementLadder, usePlacement, type Placement } from './PlacementLadder';

type Claim =
  | { state: 'none' }
  | { state: 'verifying' }
  | { state: 'done'; award: Award }
  | { state: 'cap' }
  | { state: 'error'; message: string; retry: boolean };

/** Verifies an extra bowl's replay, then returns the lifetime points it earned and the player's new placing. */
export function useBonusClaim(ticket: BonusTicket | Promise<BonusTicket | null> | null | undefined, events?: ReplayEvent[]) {
  const [claim, setClaim] = useState<Claim>({ state: ticket && events ? 'verifying' : 'none' });
  const busy = useRef(false);
  const run = useCallback(async () => {
    if (!ticket || !events || busy.current) return;
    busy.current = true;
    setClaim({ state: 'verifying' });
    try {
      const t = await ticket;
      if (!t) { setClaim({ state: 'none' }); return; }
      if (!t.id) { setClaim({ state: 'cap' }); return; }
      const award = await finishBonus(t, events);
      noteLifetime(award.lifetime, award.balance);
      setClaim({ state: 'done', award });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      setClaim({
        state: 'error',
        message: code === 'replay' ? 'This bowl’s replay couldn’t be verified, so it earns no points.'
          : error instanceof ApiError ? error.message : 'Connection interrupted.',
        retry: !['replay', 'closed', 'ticket', 'pending'].includes(code),
      });
    } finally { busy.current = false; }
  }, [ticket, events]);
  useEffect(() => { void run(); }, [run]);
  const placement = usePlacement('points', claim.state === 'done');
  return { claim, retry: run, placement, settled: claim.state !== 'verifying' && (claim.state !== 'done' || placement.done) };
}

/** "+1,234" and the streak bonus in it. `unit` names the points where the panel's title doesn't. */
export function AwardLine({ award, unit }: { award: Pick<Award, 'points' | 'multiplier'>; unit?: string }) {
  return (
    <div className="award">
      <div className="award-gain">+{award.points.toLocaleString()}{unit && <small>{unit}</small>}</div>
      {award.multiplier > 1 && <p className="award-streak">×{award.multiplier.toFixed(1)} streak bonus</p>}
    </div>
  );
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

export function PointsPanel({ claim, retry, placement }: Pick<ReturnType<typeof useBonusClaim>, 'claim' | 'retry'> & { placement: Placement }) {
  if (claim.state === 'none') return null;
  return (
    <div className="panel points-panel" aria-live="polite">
      <div className="label">Lifetime points</div>
      {claim.state === 'verifying' && <Loader label="Checking your score…" />}
      {claim.state === 'done' && <>
        <AwardLine award={claim.award} />
        <PlacementLadder period="points" view={placement.view} />
      </>}
      {claim.state === 'cap' && <p>Daily points limit reached. Points from extra bowls return tomorrow.</p>}
      {claim.state === 'error' && <>
        <p>{claim.message}</p>
        {claim.retry && <button className="btn" onClick={() => { void retry(); }}>Try again</button>}
      </>}
    </div>
  );
}
