import { useEffect, useRef } from 'react';
import { onlineEnabled } from '../online/client';
import { useMe } from '../online/me';
import { bestTime } from '../store/progress';
import { Icon } from './Icon';
import { Spinner } from './Loader';
import { SplitTimer } from './SplitTimer';

/** Play leads here: pick how to play. Each choice says what it is, so there is nothing to look up first. */
export function ModeDialog({ starting, onPick, onClose }: {
  starting: 'ranked' | 'speedrun' | null; onPick: (kind: 'ranked' | 'speedrun') => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const me = useMe();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  const best = me?.bestTime ?? bestTime();
  return (
    <dialog ref={ref} className="panel popup mode-dialog" aria-labelledby="mode-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <h2 id="mode-title">PICK A GAME</h2>
      <div className="mode-cards">
        <button className="btn mode-card" autoFocus disabled={!!starting} onClick={() => onPick('ranked')}>
          <span className="mode-art">{starting === 'ranked' ? <Spinner size={42} /> : <Icon name="trophy" size={6} color="var(--gold)" />}</span>
          <b>Ranked</b>
          <span>How many points can you rack up in 90 seconds?</span>
          {onlineEnabled && <small>Today: {(me?.today ?? 0).toLocaleString()} points</small>}
        </button>
        <button className="btn mode-card" disabled={!!starting} onClick={() => onPick('speedrun')}>
          <span className="mode-art">{starting === 'speedrun' ? <Spinner size={42} /> : <SplitTimer ms={best ?? 0} size={34} />}</span>
          <b>Speedrun</b>
          <span>Empty the whole bowl as fast as possible.</span>
          {!!best && <small>Your best time</small>}
        </button>
      </div>
      <button className="btn" onClick={onClose}>Back</button>
    </dialog>
  );
}
