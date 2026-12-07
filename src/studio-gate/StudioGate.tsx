import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Dictionary } from '../game/dictionary';
import './gate.css';

// Entry point for Soup Studio. Only compiled into dev/studio builds. The
// shortcut merely asks the server; studio code is served only after the server
// has accepted the developer key from this computer (see vite/studioAuth.ts).

const Studio = lazy(() => import('../studio/ui/Studio'));

type Mode = 'closed' | 'checking' | 'prompt' | 'open';

interface Props {
  dict: Dictionary | null;
  onOpenChange: (open: boolean) => void;
}

class LoadBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export default function StudioGate({ dict, onOpenChange }: Props) {
  const [mode, setMode] = useState<Mode>('closed');
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => onOpenChange(mode === 'open'), [mode, onOpenChange]);

  const request = useCallback(async () => {
    setMode('checking');
    setError('');
    try {
      const r = await fetch('/__studio/status', { cache: 'no-store' });
      const s = (await r.json()) as { local: boolean; unlocked: boolean };
      if (s.unlocked) setMode('open');
      else if (!s.local) {
        setError('Soup Studio only opens on the developer computer (http://localhost).');
        setMode('prompt');
      } else setMode('prompt');
    } catch {
      setMode('closed'); // no studio server here (e.g. a public build): stay silent
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.code !== 'KeyK') return;
      e.preventDefault();
      e.stopPropagation();
      if (mode === 'closed') void request();
      else if (mode === 'prompt') setMode('closed');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [mode, request]);

  // Browsers that reserve Ctrl+Shift+K (e.g. Edge duplicates the tab) can use #studio instead.
  useEffect(() => {
    const check = () => {
      if (location.hash === '#studio') {
        history.replaceState(null, '', location.pathname + location.search);
        void request();
      }
    };
    check();
    window.addEventListener('hashchange', check);
    return () => window.removeEventListener('hashchange', check);
  }, [request]);

  useEffect(() => {
    if (mode === 'prompt') inputRef.current?.focus();
  }, [mode]);

  const unlock = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/__studio/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
      const body = (await r.json().catch(() => ({}))) as { error?: string };
      if (r.ok) {
        setKey('');
        setMode('open');
      } else setError(body.error ?? 'Could not unlock.');
    } catch {
      setError('The studio server is not reachable.');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'open') {
    return (
      <LoadBoundary onError={() => (setError('Your studio session expired. Enter the code again.'), setMode('prompt'))}>
        <Suspense fallback={<div className="studio-loading panel">Opening Soup Studio…</div>}>
          <Studio dict={dict} onClose={() => setMode('closed')} />
        </Suspense>
      </LoadBoundary>
    );
  }
  if (mode !== 'prompt') return null;
  return (
    <div className="modal studio-gate" role="dialog" aria-modal="true" aria-label="Soup Studio developer access" onPointerDown={(e) => e.target === e.currentTarget && setMode('closed')}>
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          void unlock();
        }}
      >
        <h2 className="studio-gate-title">SOUP STUDIO</h2>
        <p className="center-note">Enter the developer code shown in the terminal.</p>
        <label className="setting">
          <span>Developer code</span>
          <input ref={inputRef} className="studio-input" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setMode('closed')} />
        </label>
        {error && <p className="studio-error" role="alert">{error}</p>}
        <div className="studio-row">
          <button type="button" className="btn" onClick={() => setMode('closed')}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary studio-unlock" disabled={busy || !key}>
            {busy ? 'Checking…' : 'Unlock'}
          </button>
        </div>
      </form>
    </div>
  );
}
