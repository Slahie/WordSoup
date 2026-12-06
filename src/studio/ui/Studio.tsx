import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Dictionary } from '../../game/dictionary';
import { Farm } from '../farm';
import { sessionRunner } from '../shorts/runner';
import { FacecamPanel } from './FacecamPanel';
import { FarmPanel } from './FarmPanel';
import { GalleryPanel } from './GalleryPanel';
import { SessionsPanel } from './SessionsPanel';
import { SettingsPanel } from './SettingsPanel';
import './studio.css';

// Soup Studio: the private developer content tool. Everything here is a
// full-screen developer overlay; the recording itself is composited on a
// separate canvas, so none of these controls can ever appear in footage.

type Tab = 'sessions' | 'farm' | 'gallery' | 'facecam' | 'settings';

let farmSingleton: Farm | null = null;
function farmFor(dict: Dictionary): Farm {
  if (!farmSingleton) farmSingleton = new Farm(dict);
  return farmSingleton;
}

const idle = { subscribe: () => () => {}, get: () => null };

export default function Studio({ dict, onClose }: { dict: Dictionary | null; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('sessions');
  const [facecamItem, setFacecamItem] = useState<string | null>(null);
  const farm = useMemo(() => (dict ? farmFor(dict) : null), [dict]);
  const snap = useSyncExternalStore(farm?.subscribe ?? idle.subscribe, farm?.get ?? idle.get);
  const runner = useMemo(() => (dict && farm ? sessionRunner(dict, farm) : null), [dict, farm]);
  const session = useSyncExternalStore(runner?.subscribe ?? idle.subscribe, runner?.get ?? idle.get);
  const canvas = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 1920;
    c.height = 1080;
    c.className = 'studio-canvas pixel';
    c.setAttribute('aria-label', 'Recording frame preview');
    return c;
  }, []);
  const farming = snap?.status === 'running' || snap?.status === 'paused' || snap?.status === 'stopping';
  const recording = session?.status === 'running';
  const running = farming || recording;

  // The daily schedule runs while the Studio is open.
  useEffect(() => {
    if (!runner) return;
    runner.startScheduler();
    return () => runner.stopScheduler();
  }, [runner]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running, onClose]);

  const lock = async () => {
    await fetch('/__studio/lock', { method: 'POST' }).catch(() => {});
    onClose();
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: 'sessions', label: recording ? 'Sessions · REC' : 'Sessions' },
    { id: 'farm', label: 'Farm' },
    { id: 'gallery', label: 'Gallery' },
    { id: 'facecam', label: 'Facecam' },
    { id: 'settings', label: 'Settings' },
  ];

  return (
    <div className="studio" role="dialog" aria-modal="true" aria-label="Soup Studio">
      <header className="studio-head">
        <div className="studio-brand">
          <h1 className="studio-logo">SOUP STUDIO</h1>
          <span>Slahie Studios</span>
        </div>
        <nav className="tabs studio-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} className="btn" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
        <div className="studio-status" aria-live="polite">
          <i className={`dot ${recording ? 'running' : snap?.status ?? 'idle'}`} />
          {recording && session ? `RECORDING SESSION · ${session.phase}` : snap ? `${snap.status.toUpperCase()} · ${snap.phase}` : 'Loading dictionary…'}
        </div>
        <button className="btn" onClick={() => void lock()} disabled={running} title={running ? 'Stop farming and recording first' : 'Lock the studio (ends this developer session)'}>
          Lock
        </button>
        <button className="btn" onClick={onClose} disabled={running} title={running ? 'Stop farming and recording first' : 'Close (Esc)'}>
          Close
        </button>
      </header>
      <main className={`studio-body tab-${tab}`}>
        {!dict || !farm || !snap || !runner || !session ? (
          <div className="panel studio-empty">Loading the dictionary…</div>
        ) : tab === 'sessions' ? (
          <SessionsPanel runner={runner} snap={session} />
        ) : tab === 'farm' ? (
          <FarmPanel farm={farm} snap={snap} canvas={canvas} sessionRunning={recording} />
        ) : tab === 'gallery' ? (
          <GalleryPanel
            onFacecam={(id) => {
              setFacecamItem(id);
              setTab('facecam');
            }}
          />
        ) : tab === 'facecam' ? (
          <FacecamPanel itemId={facecamItem} onPick={setFacecamItem} />
        ) : (
          <SettingsPanel disabled={running} />
        )}
      </main>
    </div>
  );
}

/** Hosts the persistent recording canvas (it keeps rendering while you browse other tabs). */
export function Stage({ canvas, vertical = false, children }: { canvas: HTMLCanvasElement; vertical?: boolean; children?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.prepend(canvas);
    return () => {
      if (canvas.parentElement === el) el.removeChild(canvas);
    };
  }, [canvas]);
  return (
    <div className={`studio-stage${vertical ? ' vertical' : ''}`} ref={ref}>
      {children}
    </div>
  );
}
