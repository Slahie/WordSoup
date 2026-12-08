import { useEffect, useRef, useState } from 'react';
import { audio } from '../audio/audio';
import { onlineEnabled } from '../online/client';
import { CODE_LENGTH, Match, findRandomMatch, multiplayerIdentity, newCode, normalizeCode, validCode, type Player } from '../online/match';
import { copyText } from './share';
import { Loader, Spinner } from './Loader';

type Stage =
  | { name: 'menu' }
  | { name: 'connecting'; text: string }
  | { name: 'searching' }
  | { name: 'lobby'; match: Match; opponent: Player | null };

const message = (error: unknown) => error instanceof Error && error.message ? error.message : 'Multiplayer is temporarily unavailable.';

/** Lobby for 1v1 matches. Hands the match to the app once the first round starts. */
export default function MultiplayerDialog({ onClose, onStart, seedProvider }: {
  onClose: () => void;
  onStart: (match: Match, seed: number, sig?: string) => void;
  seedProvider: Match['seedProvider'];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [stage, setStage] = useState<Stage>({ name: 'menu' });
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const [me, setMe] = useState<Player | null>(null);
  const search = useRef<AbortController | null>(null);
  const live = useRef<Match | null>(null);
  const handedOff = useRef(false);
  const startRef = useRef(onStart);
  startRef.current = onStart;

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      search.current?.abort();
      if (!handedOff.current) live.current?.leave();
    };
  }, []);

  useEffect(() => {
    if (!onlineEnabled) return;
    multiplayerIdentity().then(setMe).catch(() => {});
  }, []);

  // While in a lobby, follow the opponent and hand off on the first start.
  const lobby = stage.name === 'lobby' ? stage.match : null;
  useEffect(() => {
    if (!lobby) return;
    const off = lobby.on((e) => {
      if (e.type === 'opponent') {
        if (e.player) audio.select(2);
        setStage({ name: 'lobby', match: lobby, opponent: e.player });
        if (!e.player && lobby.role === 'guest') {
          lobby.leave();
          live.current = null;
          setStatus('The host closed the lobby.');
          setStage({ name: 'menu' });
        }
      } else if (e.type === 'closed') {
        live.current = null;
        setStatus(e.reason);
        setStage({ name: 'menu' });
      } else if (e.type === 'start') {
        handedOff.current = true;
        off();
        startRef.current(lobby, e.seed, e.sig);
      }
    });
    return off;
  }, [lobby]);

  // Random matches start on their own a moment after both players arrive.
  const autoStart = stage.name === 'lobby' && stage.match.random && stage.match.role === 'host' && !!stage.opponent;
  useEffect(() => {
    if (!autoStart || !lobby) return;
    const id = window.setTimeout(() => { void lobby.start(); }, 2200);
    return () => clearTimeout(id);
  }, [autoStart, lobby]);

  const enter = (match: Match) => {
    match.seedProvider = seedProvider;
    live.current = match;
    setStage({ name: 'lobby', match, opponent: match.opponent });
  };

  const fail = (error: unknown) => {
    if ((error as DOMException)?.name === 'AbortError') return;
    setStatus(message(error));
    setStage({ name: 'menu' });
  };

  const host = async () => {
    audio.unlock();
    setStatus('');
    setStage({ name: 'connecting', text: 'Opening a lobby…' });
    try { enter(await Match.open(newCode(), 'host')); } catch (error) { fail(error); }
  };

  const join = async () => {
    const c = normalizeCode(code);
    if (!validCode(c)) { setStatus(`Enter the ${CODE_LENGTH}-character lobby code.`); return; }
    audio.unlock();
    setStatus('');
    setStage({ name: 'connecting', text: `Joining lobby ${c}…` });
    try { enter(await Match.open(c, 'guest')); } catch (error) { fail(error); }
  };

  const random = async () => {
    audio.unlock();
    setStatus('');
    const controller = new AbortController();
    search.current = controller;
    setStage({ name: 'searching' });
    try {
      const match = await findRandomMatch(controller.signal);
      if (controller.signal.aborted) { match.leave(); return; }
      enter(match);
    } catch (error) { fail(error); }
    finally { if (search.current === controller) search.current = null; }
  };

  const back = () => {
    search.current?.abort();
    search.current = null;
    live.current?.leave();
    live.current = null;
    setStage({ name: 'menu' });
  };

  return (
    <dialog ref={ref} className="panel online-dialog versus-dialog" aria-labelledby="versus-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="online-head">
        <h2 id="versus-title">Multiplayer 1v1</h2>
        <button type="button" className="btn close-btn" onClick={onClose}>Close</button>
      </header>

      {!onlineEnabled ? <p>Multiplayer needs an internet connection.</p> : <>
        {stage.name === 'menu' && <>
          <p>Race a friend or a stranger on the same bowl for 90 seconds. The higher score wins, and your points count.</p>
          {me && <p className="versus-me">Playing as <b>{me.name}</b></p>}
          <div className="versus-actions">
            <button className="btn btn-primary" onClick={() => { void random(); }}>Find a random match</button>
            <button className="btn" onClick={() => { void host(); }}>Host a lobby</button>
          </div>
          <form className="online-form versus-join" onSubmit={(event) => { event.preventDefault(); void join(); }}>
            <label htmlFor="lobby-code">Join a friend’s lobby</label>
            <div className="online-actions">
              <input id="lobby-code" value={code} onChange={(event) => setCode(normalizeCode(event.target.value))}
                placeholder="CODE" autoComplete="off" autoCapitalize="characters" spellCheck={false}
                maxLength={CODE_LENGTH} inputMode="text" aria-describedby="lobby-code-help" />
              <button className="btn">Join</button>
            </div>
            <small id="lobby-code-help">Ask the host for their {CODE_LENGTH}-character code.</small>
          </form>
        </>}

        {stage.name === 'connecting' && <Loader label={stage.text} />}

        {stage.name === 'searching' && <>
          <Loader label="Looking for an opponent…" />
          <p>Keep this window open. You’ll be matched with the next player who searches.</p>
          <button className="btn" onClick={back}>Cancel</button>
        </>}

        {stage.name === 'lobby' && <Lobby match={stage.match} opponent={stage.opponent} onBack={back} />}

        {status && <p role="status" className="versus-status">{status}</p>}
      </>}
    </dialog>
  );
}

function Lobby({ match, opponent, onBack }: { match: Match; opponent: Player | null; onBack: () => void }) {
  const [copied, setCopied] = useState(false);
  if (match.random) {
    return <>
      <p role="status" className="versus-wait">{!opponent && <Spinner />} {opponent ? `Matched with ${opponent.name}!` : 'Connecting to your opponent…'}</p>
      <p>{opponent ? 'Get ready. The bowl is about to start.' : 'Hang tight.'}</p>
      <button className="btn" onClick={onBack}>Leave</button>
    </>;
  }
  if (match.role === 'guest') {
    return <>
      <p role="status" className="versus-wait">Joined {opponent ? `${opponent.name}’s` : 'the'} lobby {match.code}</p>
      <p><Spinner /> Waiting for the host to start the match…</p>
      <button className="btn" onClick={onBack}>Leave lobby</button>
    </>;
  }
  return <>
    <p>Share this code with a friend:</p>
    <div className="versus-code" aria-label={`Lobby code ${match.code.split('').join(' ')}`}>{match.code}</div>
    <div className="online-actions">
      <button className="btn" onClick={async () => setCopied(await copyText(match.code))}>{copied ? 'Copied!' : 'Copy code'}</button>
    </div>
    <p role="status" className="versus-wait">{!opponent && <Spinner />} {opponent ? `${opponent.name} joined!` : 'Waiting for a player to join…'}</p>
    <div className="online-actions">
      <button className="btn btn-primary" disabled={!opponent} onClick={() => { audio.click(); void match.start(); }}>Start match</button>
      <button className="btn" onClick={onBack}>Close lobby</button>
    </div>
  </>;
}
