import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  authClient, currentSession, ensureGuest, getAdmin, getAround, getBoard, getProfile, googleSignInAvailable, moderate, onlineEnabled, setUsername,
  type AdminReport, type Around, type Board, type Period, type PlayerProfile,
} from '../online/client';
import { captchaToken } from '../online/captcha';
import { clearAuthError, shouldRetryGoogleSignIn, startGoogleSignIn, type AuthReturn } from '../online/auth-flow';
import { chefRank } from '../game/chef';
import { fmtRun } from '../game/speedrun';
import { noStoredSession, rememberMe, useMe } from '../online/me';
import { ChefProgress } from './PointsPanel';
import { Icon } from './Icon';
import { Loader } from './Loader';

const boards = [
  { name: 'Ranked', icon: 'trophy', empty: 'No scores yet. Be the first!', join: 'Finish a ranked game to get on this board.', periods: [
    ['daily', 'Today', 'Every ranked and 1v1 game you finish adds up. Resets at midnight ET.'],
    ['points', 'All time', 'All the points you’ve ever earned.'],
  ] },
  { name: 'Speedrun', icon: 'play', empty: 'No runs yet. Set the first time!', join: 'Finish a speedrun to get on this board.', periods: [
    ['speed', 'Today', 'The fastest empty bowls today. Resets at midnight ET.'],
    ['speed-all', 'All time', 'The fastest empty bowls ever recorded.'],
  ] },
] satisfies { name: string; icon: 'trophy' | 'play'; empty: string; join: string; periods: [Period, string, string][] }[];
const PAGE = 20;
const message = (error: unknown) => error instanceof Error ? error.message : 'Online play is temporarily unavailable.';
const format = (value: number) => value.toLocaleString();
const displayName = (name: string) => name.startsWith('guest_') ? `Guest ${name.slice(-7).toUpperCase()}` : name;

export default function OnlineDialog({ screen, period, authReturn, focusName = false, onClose }: {
  screen: 'leaderboard' | 'account'; period: Period; authReturn: AuthReturn | null; focusName?: boolean; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return (
    <dialog ref={ref} className="panel online-dialog" aria-labelledby="online-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      {onlineEnabled && screen === 'leaderboard' ? <Leaderboard first={period} onClose={onClose} /> : <>
        <Head title={screen === 'leaderboard' ? 'Leaderboard' : 'Your account'} onClose={onClose} />
        {onlineEnabled ? <Account authReturn={authReturn} focusName={focusName} /> : <p>Online play is unavailable. You can still play on this device.</p>}
      </>}
    </dialog>
  );
}

/** Stays at the top while the dialog scrolls. */
function Head({ title, onClose, children }: { title: string; onClose: () => void; children?: ReactNode }) {
  return <header className="online-head">
    <h2 id="online-title">{title}</h2>
    <button type="button" className="btn close-btn" onClick={onClose}>Close</button>
    {children}
  </header>;
}

function Leaderboard({ first, onClose }: { first: Period; onClose: () => void }) {
  const me = useMe();
  const [period, setPeriod] = useState<Period>(first);
  const [page, setPage] = useState(0);
  const [board, setBoard] = useState<Board | null>(null);
  const [failure, setFailure] = useState('');
  const [retry, setRetry] = useState(0);
  /** The player's own place on each board: null when not on it, absent until known. */
  const [places, setPlaces] = useState<Partial<Record<Period, Around | null>>>({});
  const asked = useRef(new Set<Period>());
  const mine = useRef<HTMLTableRowElement>(null);
  const seek = useRef(false); // scroll to the player's row once its page is in
  useEffect(() => {
    let active = true;
    setBoard(null);
    setFailure('');
    getBoard(period, page).then((value) => { if (active) setBoard(value); })
      .catch((error) => { if (active) setFailure(message(error)); });
    return () => { active = false; };
  }, [period, page, retry]);
  useEffect(() => {
    if (asked.current.has(period)) return;
    asked.current.add(period);
    (async () => {
      const session = noStoredSession() ? null : await currentSession();
      const place = session ? await getAround(session, period) : null;
      setPlaces((all) => ({ ...all, [period]: place }));
    })().catch(() => { asked.current.delete(period); });
  }, [period]);
  useEffect(() => {
    if (!board || !seek.current) return;
    seek.current = false;
    mine.current?.scrollIntoView({ block: 'center' });
  }, [board]);

  const mode = boards.find((b) => b.periods.some(([id]) => id === period))!;
  const span = mode.periods.findIndex(([id]) => id === period);
  const [, label, note] = mode.periods[span];
  const times = mode.name === 'Speedrun';
  const value = (n: number) => times ? fmtRun(n) : format(n);
  const open = (id: Period) => { setPeriod(id); setPage(0); };
  const place = places[period];
  const onPage = !!me && !!board?.rows.some((row) => row.username === me.username);
  const myPage = place ? Math.floor(((place.rows.find((row) => row.me)?.pos ?? place.place) - 1) / PAGE) : 0;

  return <>
    <Head title="Leaderboard" onClose={onClose}>
      <div className="board-modes" role="group" aria-label="Game mode">
        {/* Switching mode keeps Today or All time. */}
        {boards.map((b) => <button key={b.name} aria-pressed={b === mode} onClick={() => open(b.periods[span][0])}><Icon name={b.icon} size={2} /> {b.name}</button>)}
      </div>
      <div className="board-periods" role="group" aria-label="Leaderboard period">
        {mode.periods.map(([id, text]) => <button key={id} aria-pressed={period === id} onClick={() => open(id)}>{text}</button>)}
      </div>
    </Head>
    <div className="board-about">
      <h3>{times ? 'Fastest speedruns' : 'Most points'} · {label}</h3>
      <p>{note}</p>
    </div>
    <div className={`board-place ${place ? 'on' : ''}`} aria-live="polite">
      {place ? <>
        <b>#{format(place.place)}</b>
        <span>You<small>of {format(place.players)} {place.players === 1 ? 'player' : 'players'}</small></span>
        {board && !onPage && myPage !== page && myPage < 25 && <button className="btn" onClick={() => { seek.current = true; setPage(myPage); }}>Find me</button>}
        <strong className={times ? 'run-time' : ''}>{value(place.value)}</strong>
      </> : place === null ? mode.join : ''}
    </div>
    <div className="board-list">
      {failure ? <div className="board-none" role="status"><p>{failure}</p><button className="btn" onClick={() => setRetry(retry + 1)}>Try again</button></div>
        : !board ? <Loader label="Loading scores…" />
        : board.rows.length === 0 ? <p className="board-none">{mode.empty}</p>
        : <table>
          <thead><tr><th scope="col">Place</th><th scope="col">Player</th><th scope="col">{times ? 'Time' : 'Points'}</th></tr></thead>
          <tbody>{board.rows.map((row) => {
            const you = me?.username === row.username;
            return <tr key={row.username} ref={you ? mine : undefined} className={`${you ? 'board-me' : ''} ${row.rank <= 3 ? 'board-top' : ''}`}>
              <td><span className={`medal m${row.rank}`}>{row.rank}</span></td>
              <td>{displayName(row.username)}{you && <>{' '}<b className="you">You</b></>}</td>
              <td className={times ? 'run-time' : undefined}>{value(row.value)}</td>
            </tr>;
          })}</tbody>
        </table>}
    </div>
    {board && (page > 0 || board.more) && <nav className="board-pages" aria-label="Leaderboard pages">
      <button className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page + 1}</span>
      <button className="btn" disabled={!board.more || page === 24} onClick={() => setPage(page + 1)}>Next</button>
    </nav>}
    <p className="board-help"><a href="/ranking/">How rankings work</a></p>
  </>;
}

function Account({ authReturn, focusName }: { authReturn: AuthReturn | null; focusName: boolean }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [pending, setPending] = useState<'email' | 'email_change' | null>(null);
  const [name, setName] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [profileTried, setProfileTried] = useState(false);
  const [admin, setAdmin] = useState(false);
  const [existing, setExisting] = useState(false);
  const [googleAvailable, setGoogleAvailable] = useState<boolean | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focused = useRef(false);
  // Everything is gathered before the page shows, so nothing moves under the player's finger.
  const loading = !ready || (session ? !profile && !profileTried : false) || (googleAvailable === null && (!session || session.user.is_anonymous));
  // The results screen's "Pick a username" shortcut lands on the name field once the profile is in.
  useEffect(() => {
    if (!focusName || !profile || loading || focused.current || !nameInput.current) return;
    focused.current = true;
    nameInput.current.scrollIntoView({ block: 'center' });
    nameInput.current.focus();
  }, [focusName, profile, loading]);

  useEffect(() => {
    let active = true;
    currentSession().then(async (value) => {
      if (!active) return;
      setSession(value);
      if (!authReturn) return;
      if (authReturn.failed) clearAuthError();
      if (shouldRetryGoogleSignIn(authReturn, value)) {
        setStatus('Signing in with Google…');
        await startGoogleSignIn();
        return;
      }
      setStatus(!authReturn.failed && value && !value.user.is_anonymous
        ? 'Signed in to Word Soup.'
        : 'Sign-in did not finish. Request a new email or try signing in again in this browser.');
    })
      .catch((error: unknown) => { if (active) setStatus(message(error)); })
      .finally(() => { if (active) setReady(true); });
    googleSignInAvailable().catch(() => false).then((available) => { if (active) setGoogleAvailable(available); });
    return () => { active = false; };
  }, [authReturn]);

  useEffect(() => {
    if (!session) { setProfile(null); return; }
    let active = true;
    getProfile(session, offset).then((value) => {
      if (active) {
        setProfile(value);
        rememberMe(value);
        setName(value.username.startsWith('guest_') ? '' : value.username);
      }
    }).catch((error) => { if (active) setStatus(message(error)); })
      .finally(() => { if (active) setProfileTried(true); });
    return () => { active = false; };
  }, [session, offset, reload]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setStatus('');
    try { await action(); }
    catch (error) { setStatus(message(error)); }
    finally { setBusy(false); }
  }

  const redirectTo = new URL('/', location.origin).href;
  async function emailAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      const { auth } = await authClient();
      if (pending) {
        const result = await auth.verifyOtp({ type: pending, email, token: otp.trim() });
        if (result.error) throw result.error;
        const verified = result.data.session ?? await currentSession();
        if (!verified || verified.user.is_anonymous) throw new Error('Sign-in did not finish. Try requesting a new code.');
        setSession(verified);
        setPending(null);
        setOtp('');
        setReload((value) => value + 1);
        setStatus('Email verified. You’re signed in to Word Soup.');
        return;
      }
      const link = !!session?.user.is_anonymous && !existing;
      const result = link
        ? await auth.updateUser({ email }, { emailRedirectTo: redirectTo })
        : await auth.signInWithOtp({ email, options: {
          emailRedirectTo: redirectTo, captchaToken: await captchaToken(), shouldCreateUser: !existing,
        } });
      if (result.error) throw result.error;
      setPending(link ? 'email_change' : 'email');
      setStatus('Enter the code from your email. If the email has a sign-in link, open it in this browser.');
    });
  }

  function google() {
    const guestId = session?.user.is_anonymous && !existing ? session.user.id : undefined;
    void run(() => startGoogleSignIn(guestId));
  }

  if (admin && profile?.admin && session) return <Admin session={session} close={() => setAdmin(false)} />;
  if (loading) return <Loader label={status || 'Loading account…'} />;
  const guest = !session || session.user.is_anonymous;
  const points = profile?.points ?? 0;
  return <>
    {status && <p role="status" className="dialog-status">{status}</p>}
    {session && profile && <>
      <section className="profile-card">
        <div className="avatar" aria-hidden="true">{displayName(profile.username).slice(0, 1).toUpperCase()}</div>
        <div className="profile-id">
          <h3>{displayName(profile.username)}</h3>
          <div className="profile-badges">
            <span className="badge chef">{chefRank(points).title}</span>
            <span className={`badge ${guest ? 'warn' : 'ok'}`}>{guest ? 'Guest' : 'Saved account'}</span>
            {(profile.streak ?? 0) > 0 && <span className="badge streak">{profile.streak}-day streak</span>}
          </div>
        </div>
      </section>
      <ChefProgress points={points} />
      {(profile.multiplier ?? 1) > 1 && <p className="board-note">Your streak multiplies points ×{(profile.multiplier ?? 1).toFixed(1)}.</p>}
      <dl className="online-metrics">
        <div><dt>Points today</dt><dd>{format(profile.today ?? 0)}</dd></div>
        <div><dt>Best game</dt><dd>{format(profile.best)}</dd></div>
        <div><dt>Best speedrun</dt><dd>{profile.bestTime ? fmtRun(profile.bestTime) : '–'}</dd></div>
        <div><dt>Games played</dt><dd>{format(profile.games)}</dd></div>
        <div><dt>Words served</dt><dd>{format(profile.words)}</dd></div>
      </dl>
      <form className="online-form name-form" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await setUsername(session, name);
          setReload((value) => value + 1);
          setStatus('Username updated.');
        });
      }}>
        <label htmlFor="player-name">Public username</label>
        <div className="field-row">
          <input id="player-name" ref={nameInput} value={name} onChange={(event) => setName(event.target.value)} minLength={3} maxLength={20}
            pattern="[A-Za-z0-9_]{3,20}" autoComplete="nickname" placeholder="pick_a_name" required />
          <button className="btn" disabled={busy}>Save username</button>
        </div>
        <small>3–20 letters, numbers or underscores. Shown on leaderboards.</small>
      </form>
      {profile.history.length > 0 && <>
        <h3>Your days</h3>
        <table><thead><tr><th scope="col">Day</th><th scope="col">Games</th><th scope="col">Points</th></tr></thead>
          <tbody>{profile.history.slice(0, 20).map((row) => <tr key={row.day}>
            <td>{row.day}</td><td>{format(row.games)}</td><td>{format(row.points)}</td>
          </tr>)}</tbody>
        </table>
        <div className="online-actions">
          {offset > 0 && <button className="btn" onClick={() => setOffset(offset - 20)}>Newer</button>}
          {profile.history.length > 20 && offset < 1000 && <button className="btn" onClick={() => setOffset(offset + 20)}>Older</button>}
        </div>
      </>}
      {profile.admin && <button className="btn" onClick={() => setAdmin(true)}>Administration</button>}
    </>}
    {guest && <section className="signin-card">
      <div className="signin-hero">
        <Icon name="star" size={3} />
        <h3>{existing ? 'Sign in to your account' : session ? 'Save your progress' : 'Join the kitchen'}</h3>
        <p>{existing ? 'This browser will switch to that account and show its progress.'
          : session ? 'Connect a new sign-in to keep your guest progress. A Google login already linked to Word Soup opens that account.'
            : 'Sign in to save your points, streak and rank, or jump straight in as a guest.'}</p>
      </div>
      <button className="btn btn-google" disabled={busy || googleAvailable !== true} onClick={google}>
        <Icon name="google" size={3} /> {session && !existing ? 'Connect Google' : 'Continue with Google'}
      </button>
      {googleAvailable === false && <p className="board-note">Google sign-in is currently unavailable.</p>}
      <div className="or-divider"><span>or with email</span></div>
      <form className="online-form signin-form" onSubmit={(event) => { void emailAction(event); }}>
        <label htmlFor="account-email">Email address</label>
        <input id="account-email" type="email" autoComplete="email" required readOnly={Boolean(pending)}
          placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} />
        {pending && <>
          <label htmlFor="email-code">Email code</label>
          <input id="email-code" className="code-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]+" value={otp}
            onChange={(event) => setOtp(event.target.value)} placeholder="••••••" required />
        </>}
        <button className="btn btn-primary btn-wide" disabled={busy}>{pending ? 'Verify code' : 'Send sign-in email'}</button>
        {pending && <button type="button" className="link-btn" disabled={busy} onClick={() => {
          setPending(null);
          setOtp('');
          setStatus('');
        }}>Change email</button>}
      </form>
      <div className="signin-foot">
        {session && <button className="link-btn" disabled={busy || Boolean(pending)} onClick={() => setExisting(!existing)}>
          {existing ? 'Keep this guest' : 'Use an existing account'}
        </button>}
        {!session && <button className="btn btn-wide" disabled={busy} onClick={() => void run(async () => setSession(await ensureGuest()))}>Continue as guest</button>}
      </div>
    </section>}
    {session && !session.user.is_anonymous && <button className="btn signout" disabled={busy} onClick={() => void run(async () => {
      const { error } = await (await authClient()).auth.signOut({ scope: 'local' });
      if (error) throw error;
      setSession(null);
      setOffset(0);
    })}>Sign out</button>}
  </>;
}

const leaveLabels = {
  quit: 'Quit', paused: 'Paused', hidden: 'Switched away', closed: 'Closed the page', check: 'Score check failed', unknown: 'Unknown',
};
/** Seconds into the bowl, by the start of each range. */
const leaveTimes: Record<number, string> = { 0: '0–9 s', 10: '10–29 s', 30: '30–59 s', 60: '60–90 s' };

function Admin({ session, close }: { session: Session; close: () => void }) {
  const [report, setReport] = useState<AdminReport | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    let active = true;
    getAdmin(session).then((value) => { if (active) setReport(value); })
      .catch((error) => { if (active) setStatus(message(error)); });
    return () => { active = false; };
  }, [session]);
  const action = async (id: string, operation: string) => {
    if (operation === 'remove_result' && !window.confirm('Remove this verified result from the rankings?')) return;
    setBusy(id);
    setStatus('');
    try {
      await moderate(session, id, operation);
      setReport(await getAdmin(session));
      setStatus('Moderation action saved.');
    } catch (error) { setStatus(message(error)); }
    finally { setBusy(''); }
  };
  return <>
    <button className="btn" onClick={close}>Back to account</button>
    {status && <p role="status">{status}</p>}
    {!report ? (status ? <p>Report unavailable.</p> : <Loader label="Loading administration…" />) : <>
      <h3>Online activity</h3>
      <p>Active players finished a verified bowl. Your own accounts are left out.</p>
      <dl className="online-metrics">{[
        ['Daily active', format(report.dau)], ['Monthly active', format(report.mau)], ['New today', format(report.newPlayers)],
        ['Returning today', format(report.returning)], ['Total bowls', report.totalBowls == null ? '—' : format(report.totalBowls)],
        ['Ranked started today', format(report.started)], ['Ranked verified today', format(report.completed)],
        ['Speedruns started today', format(report.speedStarted ?? 0)], ['Speedruns verified today', format(report.speedCompleted ?? 0)],
        ['Average ranked duration', report.averageDuration == null ? '—' : `${report.averageDuration} s`],
        ['30-day account conversion', report.conversion == null ? '—' : `${report.conversion}%`],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <MetricGroup label="Retention" values={report.retention ?? {}} suffix="%" />
      <MetricGroup label="Traffic sources" values={report.sources} />
      <MetricGroup label="Score distribution (500-point buckets)" values={report.scores} />
      <MetricGroup label="Unfinished ranked bowls (7 days)" values={Object.fromEntries((report.unfinished ?? []).map((row) =>
        [leaveLabels[row.reason] + (row.from == null ? '' : `, ${leaveTimes[row.from]}`), row.total]))} />
      <MetricGroup label="Application errors" values={report.errors} />
      <h3>Flagged results</h3>
      {report.flags.length === 0 && <p>No flagged results.</p>}
      {report.flags.map((flag) => <section className="moderation-row" key={flag.id}>
        <h4>{displayName(flag.username)} · {flag.day}</h4>
        <p>{flag.flag} · {flag.status}{flag.time ? ` · ${fmtRun(flag.time)}` : flag.score != null && ` · ${format(flag.score)} points`}</p>
        <div className="online-actions">
          <button className="btn" disabled={Boolean(busy)} onClick={() => void action(flag.id, 'clear_flag')}>Clear flag</button>
          <button className="btn" disabled={Boolean(busy)} onClick={() => void action(flag.id, 'reset_name')}>Reset username</button>
          {flag.status === 'verified' && <button className="btn" disabled={Boolean(busy)} onClick={() => void action(flag.id, 'remove_result')}>Remove result</button>}
        </div>
      </section>)}
    </>}
  </>;
}

function MetricGroup({ label, values, suffix = '' }: { label: string; values: Record<string, number>; suffix?: string }) {
  return <section><h3>{label}</h3>
    <dl className="online-metrics">{Object.entries(values).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{format(value)}{suffix}</dd></div>)}</dl>
    {Object.keys(values).length === 0 && <p>No data yet.</p>}
  </section>;
}
