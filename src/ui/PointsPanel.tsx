import { useCallback, useEffect, useRef, useState } from 'react';
import { chefRank } from '../game/chef';
import type { ReplayEvent } from '../game/ranked';
import { ApiError, finishBonus, type Award, type BonusTicket } from '../online/client';
import { noteLifetime } from '../online/me';
import { PlacementLadder } from './PlacementLadder';

type Claim =
  | { state: 'none' }
  | { state: 'verifying' }
  | { state: 'done'; award: Award }
  | { state: 'cap' }
  | { state: 'error'; message: string; retry: boolean };

/** Verifies an extra bowl's replay and returns the lifetime points it earned. */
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
      noteLifetime(award.lifetime);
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
  return { claim, retry: run };
}

/** "+1,234 points" with streak bonus, lifetime total and chef rank progress. */
export function AwardLine({ award }: { award: Award }) {
  const rank = chefRank(award.lifetime);
  const before = chefRank(award.lifetime - award.points);
  const rankedUp = rank.level > before.level;
  return (
    <div className="award">
      <div className="award-gain">+{award.points.toLocaleString()} <small>lifetime points</small></div>
      {award.multiplier > 1 && (
        <p className="award-streak">×{award.multiplier.toFixed(1)} streak bonus · {award.streak}-day streak</p>
      )}
      {rankedUp && <p className="award-rankup">Promoted to {rank.title}!</p>}
      <ChefProgress points={award.lifetime} />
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

export function PointsPanel({ claim, retry }: ReturnType<typeof useBonusClaim>) {
  if (claim.state === 'none') return null;
  return (
    <div className="panel points-panel" aria-live="polite">
      <div className="label">Lifetime points</div>
      {claim.state === 'verifying' && <p>Checking your bowl…</p>}
      {claim.state === 'done' && <>
        <AwardLine award={claim.award} />
        <PlacementLadder period="points" />
      </>}
      {claim.state === 'cap' && <p>Daily points limit reached. Points from extra bowls return tomorrow.</p>}
      {claim.state === 'error' && <>
        <p>{claim.message}</p>
        {claim.retry && <button className="btn" onClick={() => { void retry(); }}>Try again</button>}
      </>}
    </div>
  );
}
