import { useEffect, useRef } from 'react';
import { Icon } from './Icon';

const seenKey = 'wordsoup:first-bowl';

export function firstBowlSeen(): boolean {
  try { return localStorage.getItem(seenKey) !== null; } catch { return true; }
}

/** Shown once per browser, before the first daily bowl is opened: what it is, and what would lose the score. */
export function FirstBowlDialog({ onPlay, onClose }: { onPlay: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return (
    <dialog ref={ref} className="panel popup" aria-labelledby="first-bowl-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <h2 id="first-bowl-title">RANKED BOWL</h2>
      <p>Drag across letters to spell words. You have 90 seconds!</p>
      <p>Everyone gets the same ranked bowl today. You get <b>one try</b> for the leaderboard.</p>
      <p>Stay until the timer ends. If you pause or leave, it turns into a casual game and won’t go on the leaderboard.</p>
      <button className="btn btn-primary" autoFocus onClick={() => {
        try { localStorage.setItem(seenKey, '1'); } catch { /* storage is blocked */ }
        onPlay();
      }}>
        <Icon name="play" /> Let’s cook
      </button>
      <button className="btn" onClick={onClose}>Not now</button>
    </dialog>
  );
}
