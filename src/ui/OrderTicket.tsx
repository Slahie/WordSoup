import type { CSSProperties } from 'react';
import { DOUBLE_SECONDS } from '../game/orders';

/**
 * Beside the bowl: the word to spell, which turns into the Double Points badge while that lasts.
 * The slot keeps its place and size while empty, so the kitchen behind it never shifts mid-game.
 */
export function OrderTicket({ order, double, shown, style }: { order: string; double: number; shown: boolean; style?: CSSProperties }) {
  const doubled = shown && double > 0, ticket = shown && !doubled && order;
  return (
    <div className={`order-slot ${doubled && double <= 5 ? 'ending' : ''}`} style={style} data-keep>
      <span className="sr-only" role="status">{doubled ? 'Double points' : ticket ? `Spell ${order} for double points` : ''}</span>
      {doubled && (
        <div aria-hidden="true">
          <div className="double-badge">2X</div>
          <div className="double-label">Double points</div>
          <div className="double-bar"><b style={{ width: `${double / DOUBLE_SECONDS * 100}%` }} /></div>
        </div>
      )}
      {ticket && (
        <div className="order-ticket" key={order} aria-hidden="true">
          <small>Spell</small>
          <b>{order}</b>
          <small>for 2X points</small>
        </div>
      )}
    </div>
  );
}

/** Results section: a ticket for each order word served. */
export function OrdersFulfilled({ words }: { words: readonly string[] }) {
  return (
    <div className="panel orders-fulfilled">
      <div className="label">Orders fulfilled</div>
      <div className="count">{words.length}</div>
      {words.length > 0
        ? <ul>{words.map((word) => <li key={word} className="order-ticket"><b>{word}</b></li>)}</ul>
        : <p>Serve the word on the ticket to double your points!</p>}
    </div>
  );
}
