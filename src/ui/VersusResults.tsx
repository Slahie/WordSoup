import { useEffect, useLayoutEffect, useRef } from 'react';
import { audio } from '../audio/audio';
import type { RunSummary } from '../game/session';
import type { VersusResult } from '../online/match';
import type { BonusTicket } from '../online/client';
import type { ReplayEvent } from '../game/ranked';
import { Loader, Spinner, useReveal } from './Loader';
import { PointsPanel, useBonusClaim } from './PointsPanel';
import type { SceneLayout } from './Kitchen';
import { rectOf } from './TitleScreen';
import { RunShare } from './RunShare';
import type { RunVideo } from './run-video';

export interface OpponentState {
  name: string;
  score: number;
  words: number;
  final: VersusResult | null;
  left: boolean;
  wantsRematch: boolean;
}

interface Props {
  round: number;
  summary: RunSummary;
  opponent: OpponentState;
  rematchSent: boolean;
  events?: ReplayEvent[];
  video?: RunVideo;
  ticket: Promise<BonusTicket | null>;
  scale: number;
  onRematch: () => void;
  onMenu: () => void;
  onLayout: (l: SceneLayout) => void;
}

export function VersusResults(p: Props) {
  const colRef = useRef<HTMLDivElement>(null);
  const s = p.summary;
  const them = p.opponent;
  const theirFinal = them.final;
  const points = useBonusClaim(p.ticket, p.events);
  const open = useReveal(points.settled, true);

  // An opponent who leaves before finishing forfeits; otherwise compare final scores.
  const outcome: 'win' | 'lose' | 'draw' | 'waiting' =
    theirFinal ? (s.score > theirFinal.score ? 'win' : s.score < theirFinal.score ? 'lose' : 'draw')
      : them.left ? 'win' : 'waiting';

  useLayoutEffect(() => {
    p.onLayout({ bowl: null, scale: p.scale, keepOut: colRef.current ? [rectOf(colRef.current)] : [] });
  });

  useEffect(() => {
    if (open && outcome === 'win') audio.reveal();
  }, [open, outcome]);

  const headline = {
    win: them.left && !theirFinal ? `${them.name} left. You win!` : 'YOU WIN!',
    lose: 'YOU LOSE',
    draw: 'DRAW!',
    waiting: `Waiting for ${them.name}…`,
  }[outcome];

  const row = (label: string, mine: string, theirs: string) => (
    <tr><th scope="row">{label}</th><td>{mine}</td><td>{theirs}</td></tr>
  );
  const dash = '—';
  const theirs = (f: (r: VersusResult) => string, live?: string) => (theirFinal ? f(theirFinal) : live ?? dash);

  if (!open) {
    return <div className="screen results results-loading"><div className="panel" ref={colRef}><Loader label="Tasting the soups…" /></div></div>;
  }
  return (
    <div className="screen results">
      <div className="col reveal" ref={colRef}>
        <h1>1V1 MATCH{p.round > 1 ? ` · ROUND ${p.round}` : ''}<br />
          <span style={{ color: 'var(--broth-hi)', fontSize: 9 }}>NOT RANKED</span>
        </h1>

        <div className={`panel versus-outcome ${outcome}`} aria-live="polite">
          <div className="big">{outcome === 'waiting' && <Spinner size={21} />} {headline}</div>
          {outcome === 'waiting' && <p>They’re still cooking. Live score: {them.score.toLocaleString()}</p>}
        </div>

        <div className="panel">
          <table className="versus-table">
            <thead><tr><th scope="col"><span className="sr-only">Stat</span></th><th scope="col">You</th><th scope="col">{them.name}</th></tr></thead>
            <tbody>
              {row('Score', s.score.toLocaleString(), theirs((r) => r.score.toLocaleString(), them.score.toLocaleString()))}
              {row('Words', String(s.words.length), theirs((r) => String(r.words), String(them.words)))}
              {row('Longest', s.longest ? s.longest.toUpperCase() : dash, theirs((r) => (r.longest ? r.longest.toUpperCase() : dash)))}
              {row('Heat', `×${s.maxCombo.toFixed(1)}`, theirs((r) => `×${r.maxCombo.toFixed(1)}`))}
              {row('Golden word', s.goldenFound ? 'FOUND' : 'MISSED', theirs((r) => (r.goldenFound ? 'FOUND' : 'MISSED')))}
            </tbody>
          </table>
          {s.golden && <p className="center-note">Golden word: {s.golden}</p>}
        </div>

        <PointsPanel {...points} />

        <div className="buttons">
          <RunShare video={p.video} />
          {!them.left && (
            <button className="btn btn-primary" disabled={p.rematchSent || outcome === 'waiting'} onClick={() => { audio.click(); p.onRematch(); }}>
              {p.rematchSent ? `Waiting for ${them.name}…` : them.wantsRematch ? 'Accept rematch' : 'Rematch'}
            </button>
          )}
          <button className="btn" onClick={p.onMenu}>Menu</button>
        </div>
        {them.wantsRematch && !p.rematchSent && <p className="center-note">{them.name} wants a rematch!</p>}
      </div>
    </div>
  );
}
